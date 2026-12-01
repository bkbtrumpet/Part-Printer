/* Part Finder — main app. Everything stays on this device. */
(function () {
  'use strict';
  const P = window.PartParse;
  const $ = (id) => document.getElementById(id);
  const SKIP_RE = /^\s*(not a part|skip\b|-)/i;
  const SKIP_LABEL = 'Not a part (skip)';

  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

  /* ---------------- Storage (IndexedDB) ---------------- */
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open('part-finder', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('songs', { keyPath: 'id' });
        d.createObjectStore('files', { keyPath: 'id' });
        d.createObjectStore('thumbs', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then((r) => { out = r; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Storage write was cancelled. The device may be out of space.'));
    });
  }
  const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const getAll = (store) => tx(store, 'readonly', (s) => reqP(s.getAll()));
  const getOne = (store, id) => tx(store, 'readonly', (s) => reqP(s.get(id)));
  const putOne = (store, val) => tx(store, 'readwrite', (s) => { s.put(val); });
  const delOne = (store, id) => tx(store, 'readwrite', (s) => { s.delete(id); });

  let songs = [];
  async function loadSongs() {
    songs = await getAll('songs');
    songs.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }));
  }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /* Parts are derived from the labels on the pages where each part starts. */
  function partsOf(song) {
    const parts = [];
    let cur = null;
    song.labels.forEach((label, i) => {
      const l = (label || '').trim();
      if (l) {
        if (SKIP_RE.test(l)) { cur = null; return; }
        cur = { label: l, pages: [i] };
        parts.push(cur);
      } else if (cur) {
        cur.pages.push(i);
      }
    });
    return parts;
  }
  function pageRange(pages) {
    const a = pages[0] + 1, b = pages[pages.length - 1] + 1;
    return a === b ? 'p. ' + a : 'pp. ' + a + '–' + b;
  }

  /* ---------------- PDF helpers ---------------- */
  const pdfCache = new Map();
  async function openPdf(songId) {
    if (pdfCache.has(songId)) return pdfCache.get(songId);
    const rec = await getOne('files', songId);
    if (!rec) throw new Error('The PDF for this song is missing from this device.');
    const data = new Uint8Array(await rec.blob.arrayBuffer());
    const doc = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
    pdfCache.set(songId, doc);
    if (pdfCache.size > 4) { const k = pdfCache.keys().next().value; pdfCache.get(k).destroy(); pdfCache.delete(k); }
    return doc;
  }
  function canvasToBlob(canvas, type, q) {
    return new Promise((res) => canvas.toBlob(res, type, q));
  }
  async function renderPage(page, width, fraction) {
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: width / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height * (fraction || 1));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return { canvas, landscape: base.width > base.height };
  }

  /* ---------------- OCR engine (offline) ---------------- */
  let ocrWorkerP = null;
  function simdSupported() {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (e) { return false; }
  }
  async function fetchBlobUrl(path, type) {
    const r = await fetch(path);
    if (!r.ok) throw new Error('Could not load ' + path);
    const b = await r.blob();
    return URL.createObjectURL(new Blob([b], { type }));
  }
  // Put the language data where Tesseract looks for it, so OCR never needs the network.
  async function primeLanguageData() {
    const open = indexedDB.open('keyval-store');
    open.onupgradeneeded = () => open.result.createObjectStore('keyval');
    const kv = await reqP(open);
    if (!kv.objectStoreNames.contains('keyval')) { kv.close(); return; }
    const has = await new Promise((res) => {
      const r = kv.transaction('keyval', 'readonly').objectStore('keyval').get('./eng.traineddata');
      r.onsuccess = () => res(r.result !== undefined); r.onerror = () => res(false);
    });
    if (!has) {
      const resp = await fetch('vendor/eng.traineddata.gz');
      if (!resp.ok) throw new Error('Could not load the text-reading data.');
      const data = new Uint8Array(await resp.arrayBuffer());
      await new Promise((res, rej) => {
        const t = kv.transaction('keyval', 'readwrite');
        t.objectStore('keyval').put(data, './eng.traineddata');
        t.oncomplete = res; t.onerror = () => rej(t.error);
      });
    }
    kv.close();
  }
  function getOcr() {
    if (ocrWorkerP) return ocrWorkerP;
    ocrWorkerP = (async () => {
      await primeLanguageData();
      const workerUrl = await fetchBlobUrl('vendor/worker.min.js', 'text/javascript');
      const coreFile = simdSupported() ? 'vendor/tesseract-core-simd-lstm.wasm.js' : 'vendor/tesseract-core-lstm.wasm.js';
      const coreUrl = await fetchBlobUrl(coreFile, 'text/javascript');
      const worker = await Tesseract.createWorker('eng', 1, {
        workerPath: workerUrl,
        workerBlobURL: false,
        corePath: coreUrl + '#tesseract-core.js',
        langPath: new URL('vendor/', location.href).href,
        cacheMethod: 'readOnly',
      });
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      return worker;
    })();
    ocrWorkerP.catch(() => { ocrWorkerP = null; });
    return ocrWorkerP;
  }

  /* ---------------- Adding music ---------------- */
  const queue = [];
  let working = false;

  function titleFromFile(name) {
    return name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/\b(parts?|scan(ned)?|final|copy)\b/gi, '').replace(/\s+/g, ' ').trim() || name;
  }

  async function addFiles(files) {
    for (const f of files) {
      if (!/pdf$/i.test(f.type) && !/\.pdf$/i.test(f.name)) { notify(f.name + ' isn’t a PDF, so it was skipped.'); continue; }
      queue.push(f);
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    runQueue();
  }

  async function runQueue() {
    if (working) return;
    working = true;
    try {
      while (queue.length) {
        const f = queue.shift();
        try { await processFile(f); } catch (e) { console.error(e); notify('Couldn’t read ' + f.name + ': ' + (e.message || e)); }
      }
    } finally {
      working = false;
      showProgress(null);
      await refresh();
    }
  }

  async function processFile(file) {
    const id = newId();
    const title = titleFromFile(file.name);
    const left = queue.length;
    const tag = left ? ` (${left} more waiting)` : '';
    showProgress(`Opening “${title}”${tag}…`, 0);
    const buf = await file.arrayBuffer();
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)), isEvalSupported: false }).promise;
    const n = doc.numPages;
    showProgress(`Starting the scanner for “${title}”…`, 0);
    let ocr = null;
    try { ocr = await getOcr(); } catch (e) { console.error(e); notify('The page scanner couldn’t start, so parts will need to be labeled by hand. (' + (e.message || e) + ')'); }

    const thumbs = [];
    const texts = [];
    for (let i = 1; i <= n; i++) {
      showProgress(`Reading “${title}”: page ${i} of ${n}${tag}`, (i - 1) / n);
      const page = await doc.getPage(i);
      const t = await renderPage(page, 300);
      thumbs.push(await canvasToBlob(t.canvas, 'image/jpeg', 0.72));
      let text = '';
      if (ocr) {
        const strip = await renderPage(page, 1800, 0.24);
        try { text = (await ocr.recognize(strip.canvas)).data.text || ''; } catch (e) { console.warn(e); }
        strip.canvas.width = strip.canvas.height = 0;
      }
      texts.push(text);
      t.canvas.width = t.canvas.height = 0;
      page.cleanup();
    }
    doc.destroy();

    // Guess where each part starts.
    const labels = [];
    const auto = [];
    let current = '';
    texts.forEach((txt) => {
      const found = P.detectFromOcr(txt, title);
      if (found && P.isNewPart(found, current)) {
        current = P.labelFor(found);
        labels.push(current); auto.push(true);
      } else {
        labels.push(''); auto.push(false);
      }
    });
    if (!labels[0]) { labels[0] = SKIP_LABEL; auto[0] = true; }

    const song = { id, title, fileName: file.name, pages: n, labels, auto, ocr: texts, reviewed: false, added: Date.now(), updated: Date.now() };
    await putOne('files', { id, blob: new Blob([buf], { type: 'application/pdf' }) });
    await putOne('thumbs', { id, list: thumbs });
    await putOne('songs', song);
    showProgress(`Saved “${title}”.`, 1);
    await loadSongs();
    renderLibrary();
  }

  /* ---------------- Progress, notices, busy ---------------- */
  function showProgress(text, frac) {
    const box = $('progress');
    if (text === null) { box.hidden = true; return; }
    box.hidden = false;
    $('progress-text').textContent = text;
    $('progress-bar').style.width = Math.round((frac || 0) * 100) + '%';
  }
  function notify(text) {
    const n = document.createElement('div');
    n.className = 'notice';
    n.setAttribute('role', 'status');
    n.textContent = text;
    const close = document.createElement('button');
    close.className = 'btn small'; close.type = 'button'; close.textContent = 'Dismiss';
    close.style.marginLeft = '10px';
    close.onclick = () => n.remove();
    n.append(close);
    $('notices').append(n);
  }
  function busy(text) {
    if (text === null) { $('busy').hidden = true; return; }
    $('busy-text').textContent = text;
    $('busy').hidden = false;
  }

  /* ---------------- Library and search ---------------- */
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e[k] = v;
      else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach((k) => { if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k))); });
    return e;
  }

  function renderLibrary() {
    const view = $('library-view');
    view.textContent = '';
    if (!$('review-view').hidden) return;
    const q = $('search').value.trim();

    if (!songs.length) {
      view.append(el('div', { class: 'empty' },
        el('h2', null, 'No music yet'),
        el('p', null, 'Add a scanned part set (one PDF with all the parts). The app reads each page’s header to find where every part begins, then you check its work once.'),
        el('button', { class: 'btn primary', type: 'button', onclick: () => $('file-input').click() }, 'Add music')));
      return;
    }

    const unchecked = songs.filter((s) => !s.reviewed);
    if (unchecked.length && !q) {
      const box = el('div', { class: 'notice' },
        el('strong', null, unchecked.length === 1 ? '1 song needs a quick check. ' : unchecked.length + ' songs need a quick check. '),
        'The scanner’s guesses are usually close, but confirm them once so prints are always right. ');
      unchecked.slice(0, 6).forEach((s) => box.append(el('button', { class: 'btn small', type: 'button', style: 'margin:4px 6px 0 0', onclick: () => openReview(s.id) }, 'Check ' + s.title)));
      view.append(box);
    }

    if (!q) { renderSongList(view, songs, 'All music'); return; }

    const { parts: wanted, titleWords } = P.parseQuery(q);
    if (!wanted.length) {
      const scored = songs.map((s) => ({ s, sc: P.titleScore(titleWords, s.title) })).filter((x) => x.sc >= 0.5).sort((a, b) => b.sc - a.sc);
      if (!scored.length) {
        view.append(el('div', { class: 'empty' }, el('p', null, 'Nothing matches “' + q + '”. Check the spelling, or search by part, like “horn 1”.')));
        return;
      }
      renderSongList(view, scored.map((x) => x.s), 'Songs matching “' + q + '”');
      return;
    }

    const matches = [];
    songs.forEach((s) => {
      const sc = P.titleScore(titleWords, s.title);
      if (titleWords.length && sc < 0.5) return;
      partsOf(s).forEach((p) => { if (wanted.some((w) => P.labelMatches(p.label, w))) matches.push({ song: s, part: p, sc }); });
    });
    matches.sort((a, b) => b.sc - a.sc || a.song.title.localeCompare(b.song.title));
    if (titleWords.length && matches.length) {
      const top = matches[0].sc;
      for (let i = matches.length - 1; i >= 0; i--) if (matches[i].sc < top - 0.25) matches.splice(i, 1);
    }

    const want = wanted.map(P.labelFor).join(' + ');
    if (!matches.length) {
      view.append(el('div', { class: 'empty' }, el('p', null,
        titleWords.length ? 'No ' + want + (wanted.length > 1 ? ' parts' : ' part') + ' found in a song matching “' + titleWords.join(' ') + '”.' : 'No song has ' + (wanted.length > 1 ? 'any of these parts' : 'a ' + want + ' part') + ' labeled yet.')));
      return;
    }
    const checks = [];
    const printBtn = el('button', { class: 'btn primary', type: 'button' }, 'Print');
    const dlBtn = el('button', { class: 'btn', type: 'button' }, 'Save as PDF');
    const selected = () => matches.filter((m, i) => checks[i].checked);
    const sync = () => {
      const n = selected().length;
      printBtn.textContent = n > 1 ? 'Print ' + n + ' parts' : 'Print';
      printBtn.disabled = dlBtn.disabled = n === 0;
    };
    printBtn.onclick = () => printParts(selected());
    dlBtn.onclick = () => downloadParts(selected());
    view.append(el('div', { class: 'results-head' },
      el('h2', null, want + (titleWords.length ? '' : ' in every song')),
      el('span', { class: 'count' }, matches.length + (matches.length === 1 ? ' part' : ' parts')),
      el('span', { class: 'spacer' }), dlBtn, printBtn));
    matches.forEach((m, i) => {
      const cb = el('input', { type: 'checkbox', id: 'm' + i, onchange: sync });
      // With a song named, check every requested part in the best-matching song; otherwise check everything.
      cb.checked = !titleWords.length || m.song.id === matches[0].song.id;
      checks.push(cb);
      view.append(el('div', { class: 'match' }, cb,
        el('label', { class: 'match-body', for: 'm' + i },
          el('div', { class: 'match-title' }, m.song.title, m.song.reviewed ? null : el('span', { class: 'badge', style: 'margin-left:8px' }, 'not checked yet')),
          el('div', { class: 'match-part' }, m.part.label + ', ' + pageRange(m.part.pages))),
        el('button', { class: 'btn small', type: 'button', onclick: () => printParts([m]) }, 'Print this')));
    });
    sync();
  }

  function renderSongList(view, list, heading) {
    view.append(el('div', { class: 'results-head' }, el('h2', null, heading), el('span', { class: 'count' }, list.length + (list.length === 1 ? ' song' : ' songs'))));
    list.forEach((s) => {
      const parts = partsOf(s);
      const tabs = el('div', { class: 'tabs' });
      if (!parts.length) tabs.append(el('span', { class: 'song-meta' }, 'No parts labeled yet. Choose Edit parts to label them.'));
      parts.forEach((p) => tabs.append(el('button', { class: 'tab', type: 'button', title: 'Print ' + p.label, onclick: () => printParts([{ song: s, part: p }]) }, p.label, el('span', { class: 'pg' }, pageRange(p.pages)))));
      view.append(el('article', { class: 'song' },
        el('div', { class: 'song-top' },
          el('h3', { class: 'song-title' }, s.title),
          el('span', { class: 'song-meta' }, s.pages + ' pages, ' + parts.length + ' parts'),
          s.reviewed ? null : el('span', { class: 'badge' }, 'not checked yet'),
          el('span', { class: 'tools' },
            el('button', { class: 'btn small', type: 'button', onclick: () => openReview(s.id) }, s.reviewed ? 'Edit parts' : 'Check parts'),
            el('button', { class: 'btn small danger', type: 'button', onclick: () => removeSong(s) }, 'Delete'))),
        tabs));
    });
  }

  async function removeSong(s) {
    if (!confirm('Delete “' + s.title + '” from this device? This can’t be undone unless you have a backup.')) return;
    await delOne('songs', s.id); await delOne('files', s.id); await delOne('thumbs', s.id);
    pdfCache.delete(s.id);
    await refresh();
  }

  /* ---------------- Review (check the scanner's work) ---------------- */
  let reviewing = null;
  const thumbUrls = [];

  async function openReview(id) {
    const song = songs.find((s) => s.id === id);
    if (!song) return;
    const th = await getOne('thumbs', id);
    reviewing = JSON.parse(JSON.stringify(song));
    thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    (th ? th.list : []).forEach((b) => thumbUrls.push(URL.createObjectURL(b)));
    $('library-view').hidden = true;
    $('search-wrap').hidden = true;
    $('review-view').hidden = false;
    renderReview();
    window.scrollTo(0, 0);
  }

  function closeReview() {
    reviewing = null;
    thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    $('review-view').hidden = true;
    $('review-view').textContent = '';
    $('library-view').hidden = false;
    $('search-wrap').hidden = false;
    renderLibrary();
  }

  function renderReview() {
    const s = reviewing;
    const view = $('review-view');
    view.textContent = '';
    const titleIn = el('input', { id: 'rv-title', value: s.title, autocomplete: 'off' });
    titleIn.oninput = () => { s.title = titleIn.value; };
    view.append(el('div', { class: 'review-head' },
      el('div', null, el('label', { for: 'rv-title' }, 'Song title'), titleIn),
      el('div', { class: 'review-actions' },
        el('button', { class: 'btn', type: 'button', onclick: closeReview }, 'Cancel'),
        el('button', { class: 'btn primary', type: 'button', onclick: saveReview }, 'Save parts'))));

    const summary = el('aside', { class: 'summary', 'aria-live': 'polite' });
    const grid = el('div', { class: 'pages' });
    view.append(el('div', { class: 'review-layout' }, summary,
      el('div', null,
        el('p', { class: 'help' }, 'Type a part name on the first page of each part, like “Trumpet 2”. Leave a box empty when the page continues the part before it. Use “Not a part (skip)” for covers, blank pages, and notes. Tap a page to see it larger.'),
        grid)));

    const cards = [];
    s.labels.forEach((label, i) => {
      const input = el('input', { list: 'part-names', value: label || '', 'aria-label': 'Part starting on page ' + (i + 1), autocomplete: 'off', spellcheck: 'false' });
      const img = el('img', { src: thumbUrls[i] || '', alt: 'Page ' + (i + 1), loading: 'lazy' });
      img.onclick = () => zoomPage(i);
      const autoTag = el('span', { class: 'auto' }, s.auto[i] && label ? 'found by scan' : '');
      const firstLine = ((s.ocr && s.ocr[i]) || '').split(/\n+/).map((x) => x.trim()).filter((x) => x.length > 1)[0] || '';
      const read = el('div', { class: 'page-read', title: firstLine }, firstLine ? 'Top reads: ' + firstLine : 'No readable heading');
      const card = el('div', { class: 'page' }, img, el('div', { class: 'page-num' }, el('span', null, 'Page ' + (i + 1)), autoTag), read, input);
      input.oninput = () => { s.labels[i] = input.value; s.auto[i] = false; autoTag.textContent = ''; update(); };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); const next = cards[i + 1]; if (next) next.input.focus(); }
      };
      cards.push({ card, input });
      grid.append(card);
    });

    function update() {
      let cur = '';
      cards.forEach(({ card, input }, i) => {
        const l = (s.labels[i] || '').trim();
        card.classList.toggle('starts', !!l && !SKIP_RE.test(l));
        if (l) cur = SKIP_RE.test(l) ? '' : l;
        card.classList.toggle('skip', (!!l && SKIP_RE.test(l)) || (!l && !cur));
        input.placeholder = l ? '' : (cur ? '↳ ' + cur : 'not a part');
      });
      const parts = partsOf(s);
      summary.textContent = '';
      summary.append(el('h3', null, parts.length + (parts.length === 1 ? ' part' : ' parts')));
      const ol = el('ol');
      parts.forEach((p) => ol.append(el('li', null, el('span', null, p.label), el('span', null, pageRange(p.pages)))));
      if (!parts.length) ol.append(el('li', null, el('span', null, 'None yet')));
      summary.append(ol);
    }
    update();
  }

  async function zoomPage(i) {
    const s = reviewing;
    $('zoom-title').textContent = s.title + ', page ' + (i + 1);
    $('zoom-ocr').textContent = (s.ocr && s.ocr[i] ? s.ocr[i].trim() : '') || '(nothing readable)';
    $('zoom-img').src = thumbUrls[i] || '';
    $('zoom').showModal();
    try {
      const doc = await openPdf(s.id);
      const page = await doc.getPage(i + 1);
      const r = await renderPage(page, 1100);
      const b = await canvasToBlob(r.canvas, 'image/jpeg', 0.85);
      if ($('zoom').open) $('zoom-img').src = URL.createObjectURL(b);
    } catch (e) { console.warn(e); }
  }

  async function saveReview() {
    const s = reviewing;
    s.title = (s.title || '').trim() || 'Untitled';
    s.reviewed = true;
    s.updated = Date.now();
    await putOne('songs', s);
    await loadSongs();
    closeReview();
  }

  /* ---------------- Printing and saving ---------------- */
  async function printParts(list) {
    if (!list.length) return;
    const area = $('print-area');
    area.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
    area.textContent = '';
    const total = list.reduce((n, m) => n + m.part.pages.length, 0);
    let done = 0;
    try {
      for (const m of list) {
        const doc = await openPdf(m.song.id);
        for (const pi of m.part.pages) {
          busy(`Preparing page ${++done} of ${total}…`);
          const page = await doc.getPage(pi + 1);
          const r = await renderPage(page, 1700);
          const blob = await canvasToBlob(r.canvas, 'image/jpeg', 0.9);
          r.canvas.width = r.canvas.height = 0;
          const img = el('img', { src: URL.createObjectURL(blob), alt: '' });
          area.append(el('div', { class: 'print-page' + (r.landscape ? ' landscape' : '') }, img));
        }
      }
      await Promise.all(Array.from(area.querySelectorAll('img')).map((i) => (i.decode ? i.decode().catch(() => {}) : null)));
    } catch (e) {
      busy(null);
      notify('Couldn’t prepare the pages: ' + (e.message || e));
      return;
    }
    busy(null);
    setTimeout(() => window.print(), 50);
  }

  async function downloadParts(list) {
    if (!list.length) return;
    busy('Building the PDF…');
    try {
      const out = await PDFLib.PDFDocument.create();
      for (const m of list) {
        const rec = await getOne('files', m.song.id);
        const src = await PDFLib.PDFDocument.load(await rec.blob.arrayBuffer(), { ignoreEncryption: true });
        const pages = await out.copyPages(src, m.part.pages);
        pages.forEach((p) => out.addPage(p));
      }
      const bytes = await out.save();
      const name = list.length === 1
        ? list[0].song.title + ' - ' + list[0].part.label
        : (new Set(list.map((m) => m.song.id)).size === 1 ? list[0].song.title + ' - ' + list.length + ' parts' : list[0].part.label + ' - ' + list.length + ' songs');
      saveBlob(new Blob([bytes], { type: 'application/pdf' }), safeName(name) + '.pdf');
    } catch (e) {
      notify('Couldn’t build the PDF: ' + (e.message || e));
    }
    busy(null);
  }
  function safeName(s) { return s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'parts'; }
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /* ---------------- Backup and restore ----------------
     File layout: "PARTFINDER1\n", 4-byte header length, JSON header, then the files back to back. */
  const MAGIC = 'PARTFINDER1\n';
  async function exportLibrary() {
    if (!songs.length) { notify('There’s nothing to back up yet.'); return; }
    busy('Packing your library…');
    try {
      const header = { version: 1, made: new Date().toISOString(), songs: [] };
      const blobs = [];
      for (const s of songs) {
        const f = await getOne('files', s.id);
        const t = await getOne('thumbs', s.id);
        const entry = { song: s, pdf: f ? f.blob.size : 0, thumbs: [] };
        if (f) blobs.push(f.blob);
        (t ? t.list : []).forEach((b) => { entry.thumbs.push(b.size); blobs.push(b); });
        header.songs.push(entry);
      }
      const hj = new TextEncoder().encode(JSON.stringify(header));
      const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hj.length, true);
      const stamp = new Date().toISOString().slice(0, 10);
      saveBlob(new Blob([MAGIC, len, hj, ...blobs], { type: 'application/octet-stream' }), 'Part Finder backup ' + stamp + '.partfinder');
    } catch (e) { notify('Backup failed: ' + (e.message || e)); }
    busy(null);
  }
  async function importLibrary(file) {
    busy('Restoring your library…');
    try {
      const head = new TextDecoder().decode(await file.slice(0, MAGIC.length).arrayBuffer());
      if (head !== MAGIC) throw new Error('This file isn’t a Part Finder backup.');
      const len = new DataView(await file.slice(MAGIC.length, MAGIC.length + 4).arrayBuffer()).getUint32(0, true);
      let off = MAGIC.length + 4;
      const header = JSON.parse(new TextDecoder().decode(await file.slice(off, off + len).arrayBuffer()));
      off += len;
      let n = 0;
      for (const entry of header.songs) {
        const pdf = file.slice(off, off + entry.pdf, 'application/pdf'); off += entry.pdf;
        const thumbs = entry.thumbs.map((sz) => { const b = file.slice(off, off + sz, 'image/jpeg'); off += sz; return b; });
        // Copy into fresh blobs so the data survives after the backup file is gone.
        const pdfCopy = new Blob([await pdf.arrayBuffer()], { type: 'application/pdf' });
        const thumbCopies = [];
        for (const t of thumbs) thumbCopies.push(new Blob([await t.arrayBuffer()], { type: 'image/jpeg' }));
        await putOne('files', { id: entry.song.id, blob: pdfCopy });
        await putOne('thumbs', { id: entry.song.id, list: thumbCopies });
        await putOne('songs', entry.song);
        pdfCache.delete(entry.song.id);
        busy(`Restoring your library… ${++n} of ${header.songs.length}`);
      }
      busy(null);
      notify('Restored ' + n + (n === 1 ? ' song.' : ' songs.'));
    } catch (e) {
      busy(null);
      notify('Restore failed: ' + (e.message || e));
    }
    await refresh();
  }

  /* ---------------- Status footer ---------------- */
  async function updateStorage() {
    if (!navigator.storage || !navigator.storage.estimate) return;
    try {
      const est = await navigator.storage.estimate();
      const mb = (x) => (x / 1048576).toFixed(0);
      $('storage-status').textContent = 'Using ' + mb(est.usage || 0) + ' MB of storage on this device' + (est.quota ? ' (about ' + (est.quota / 1073741824).toFixed(1) + ' GB available)' : '') + '.';
    } catch (e) { /* ignore */ }
  }
  async function updateOfflineStatus() {
    const s = $('offline-status');
    if (location.protocol === 'file:') {
      s.textContent = 'Opened as a file. Put this folder on a web host (see README) so it can install and work offline.';
      return;
    }
    if (!('serviceWorker' in navigator)) { s.textContent = 'This browser can’t save the app for offline use.'; return; }
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      const ok = await caches.has('part-finder-v2');
      s.textContent = ok ? 'Ready to work offline.' : 'Saving the app for offline use…';
      if (!ok) setTimeout(updateOfflineStatus, 3000);
    } catch (e) { s.textContent = 'Offline mode isn’t available here: ' + (e.message || e); }
  }

  async function refresh() {
    await loadSongs();
    renderLibrary();
    updateStorage();
  }

  /* ---------------- Wire up ---------------- */
  const dl = $('part-names');
  P.SUGGESTIONS.concat([SKIP_LABEL]).forEach((n) => dl.append(el('option', { value: n })));

  $('add-btn').onclick = () => { if (reviewing) closeReview(); $('file-input').click(); };
  $('file-input').onchange = (e) => { const f = Array.from(e.target.files || []); e.target.value = ''; if (f.length) addFiles(f); };
  $('export-btn').onclick = exportLibrary;
  $('import-btn').onclick = () => $('backup-input').click();
  $('backup-input').onchange = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) importLibrary(f); };
  let st;
  $('search').oninput = () => { clearTimeout(st); st = setTimeout(renderLibrary, 120); };
  $('search').onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(st); renderLibrary(); } };
  $('zoom-close').onclick = () => $('zoom').close();
  $('zoom').addEventListener('click', (e) => { if (e.target === $('zoom')) $('zoom').close(); });
  $('zoom').addEventListener('close', () => { const src = $('zoom-img').src; if (src.startsWith('blob:') && !thumbUrls.includes(src)) URL.revokeObjectURL(src); });

  // Drag and drop PDFs anywhere.
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = Array.from((e.dataTransfer && e.dataTransfer.files) || []).filter((x) => /\.pdf$/i.test(x.name));
    if (f.length) { if (reviewing) closeReview(); addFiles(f); }
  });

  refresh();
  updateOfflineStatus();
  // Expose a few hooks for testing.
  window.__partFinder = { partsOf, openReview, getOcr };
})();
