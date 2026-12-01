/* Part Finder — instrument name parsing.
   One parser is used for three jobs: reading OCR'd page headers,
   understanding the labels you type, and understanding search requests. */
(function (root) {
  'use strict';

  // [display name, family, variant, patterns]. A pattern is space-separated tokens.
  // Patterns starting with "~" are abbreviations, trusted only on short lines.
  const INSTRUMENTS = [
    ['Piccolo', 'piccolo', null, ['piccolo', '~picc']],
    ['Flute', 'flute', null, ['flute', 'flutes', '~fl', '~flt']],
    ['Oboe', 'oboe', null, ['oboe', 'oboes', '~ob']],
    ['English Horn', 'englishhorn', null, ['english horn', 'cor anglais', '~eng hn']],
    ['Bassoon', 'bassoon', null, ['bassoon', 'bassoons', '~bsn']],
    ['Contrabassoon', 'contrabassoon', null, ['contrabassoon', 'contra bassoon']],
    ['E♭ Clarinet', 'ebclarinet', null, ['eb clarinet', 'e flat clarinet', 'eb soprano clarinet']],
    ['Alto Clarinet', 'altoclarinet', null, ['alto clarinet']],
    ['Bass Clarinet', 'bassclarinet', null, ['bass clarinet', 'bass clarinets', 'bass clar', '~b cl']],
    ['Contrabass Clarinet', 'contraclarinet', null, ['contrabass clarinet', 'contra bass clarinet', 'contra alto clarinet', 'contralto clarinet', 'contra clarinet']],
    ['Clarinet', 'clarinet', null, ['clarinet', 'clarinets', 'clar', '~cl']],
    ['Soprano Sax', 'sopranosax', null, ['soprano sax', 'soprano saxophone']],
    ['Alto Sax', 'altosax', null, ['alto sax', 'alto saxophone', 'alto saxophones', 'alto saxes', 'alto']],
    ['Tenor Sax', 'tenorsax', null, ['tenor sax', 'tenor saxophone', 'tenor saxophones', 'tenor']],
    ['Bari Sax', 'barisax', null, ['baritone sax', 'baritone saxophone', 'bari sax', 'bari saxophone', 'bari']],
    ['Trumpet', 'trumpet', null, ['trumpet', 'trumpets', '~tpt', '~trp', '~tpts']],
    ['Cornet', 'trumpet', 'cornet', ['cornet', 'cornets']],
    ['Flugelhorn', 'flugelhorn', null, ['flugelhorn', 'flugel horn', 'fluegelhorn', 'flugelhorns']],
    ['Horn', 'horn', null, ['french horn', 'f horn', 'horn in f', 'horn', 'horns', '~hn', '~hns']],
    ['Bass Trombone', 'basstrombone', null, ['bass trombone', '~b tbn', '~bass tbn']],
    ['Trombone', 'trombone', null, ['trombone', 'trombones', '~tbn', '~trb', '~tbns']],
    ['Baritone T.C.', 'euphonium', 'tc', ['baritone t c', 'baritone tc', 'baritone treble clef', 'baritone treble']],
    ['Baritone B.C.', 'euphonium', 'bc', ['baritone b c', 'baritone bc', 'baritone bass clef']],
    ['Euphonium T.C.', 'euphonium', 'tc', ['euphonium t c', 'euphonium tc', 'euphonium treble clef', 'euphonium treble']],
    ['Euphonium B.C.', 'euphonium', 'bc', ['euphonium b c', 'euphonium bc', 'euphonium bass clef']],
    ['Euphonium', 'euphonium', null, ['euphonium', 'euphoniums', 'euph', 'baritone', 'baritones']],
    ['Tuba', 'tuba', null, ['tuba', 'tubas', 'sousaphone']],
    ['Electric Bass', 'bass', 'electric', ['electric bass', 'bass guitar', 'elec bass']],
    ['String Bass', 'bass', 'string', ['string bass', 'double bass', 'upright bass', 'contrabass']],
    ['Bass', 'bass', null, ['bass']],
    ['Timpani', 'timpani', null, ['timpani', 'tympani', '~timp']],
    ['Mallet Percussion', 'mallets', null, ['mallet percussion', 'mallets', 'bells', 'orchestra bells', 'glockenspiel', 'xylophone', 'marimba', 'vibraphone', 'vibes', 'chimes']],
    ['Drum Set', 'drumset', null, ['drum set', 'drumset', 'drum kit', 'drums', 'trap set']],
    ['Snare Drum', 'snare', null, ['snare drum', 'snare']],
    ['Bass Drum', 'bassdrum', null, ['bass drum']],
    ['Auxiliary Percussion', 'auxperc', null, ['auxiliary percussion', 'aux percussion', 'aux perc', 'auxiliary']],
    ['Percussion', 'percussion', null, ['percussion', '~perc']],
    ['Piano', 'piano', null, ['piano', '~pno']],
    ['Keyboard', 'keyboard', null, ['keyboard', 'keyboards', 'synthesizer', 'synth']],
    ['Guitar', 'guitar', null, ['guitar', 'electric guitar', '~gtr']],
    ['Harp', 'harp', null, ['harp']],
    ['Violin', 'violin', null, ['violin', 'violins', '~vln']],
    ['Viola', 'viola', null, ['viola', 'violas', '~vla']],
    ['Cello', 'cello', null, ['cello', 'cellos', 'violoncello']],
    ['Score', 'score', null, ['full score', 'conductor score', 'conductor', 'score']],
  ];

  // Flatten to a pattern table, longest first so "bass clarinet" wins over "bass".
  const PATTERNS = [];
  INSTRUMENTS.forEach(([name, fam, variant, pats]) => {
    pats.forEach((p) => {
      const abbr = p.startsWith('~');
      const toks = (abbr ? p.slice(1) : p).split(' ');
      PATTERNS.push({ name, fam, variant, toks, abbr });
    });
  });
  PATTERNS.sort((a, b) => b.toks.length - a.toks.length);

  // Words that sit between an instrument and its number: "Trumpet in B♭ 1", "1st B♭ Trumpet".
  const FILLER = new Set(['in', 'b', 'bb', 'eb', 'e', 'f', 'c', 'flat', 'part', 'pt', 'no', 'and', 'to']);

  const NUMBER_WORDS = {
    '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6,
    '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, '6th': 6,
    'lst': 1, 'ist': 1, // common OCR misreads of "1st"
    'first': 1, 'second': 2, 'third': 3, 'fourth': 4, 'fifth': 5,
    'i': 1, 'ii': 2, 'iii': 3, 'iv': 4, 'v': 5, 'l': 1, 'll': 2, 'lll': 3,
  };

  function tokenize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/♭/g, 'b')
      .replace(/[’']/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean);
  }

  function numberOf(tok) {
    return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, tok) ? NUMBER_WORDS[tok] : null;
  }

  /* Find the first instrument in a piece of text.
     Returns { name, fam, variant, nums:[...], start, end, used:Set(index) } or null.
     opts.ocr = true: abbreviations only count on short lines. */
  function findInstrument(text, opts) {
    return findAt(tokenize(text), 0, new Set(), opts || {});
  }

  /* Every instrument in a request, in order: "flute and trombone 2" -> Flute, Trombone 2. */
  function findAllInstruments(text, opts) {
    const toks = tokenize(text);
    const taken = new Set();
    const out = [];
    let from = 0;
    for (;;) {
      const f = findAt(toks, from, taken, opts || {});
      if (!f) break;
      f.used.forEach((k) => taken.add(k));
      out.push(f);
      from = f.end + 1;
    }
    return out;
  }

  function findAt(toks, from, taken, opts) {
    const shortLine = toks.length <= 6;
    for (let i = from; i < toks.length; i++) {
      if (taken.has(i)) continue;
      for (const p of PATTERNS) {
        if (p.abbr && opts.ocr && !shortLine) continue;
        if (i + p.toks.length > toks.length) continue;
        let ok = true;
        for (let k = 0; k < p.toks.length; k++) {
          if (toks[i + k] !== p.toks[k]) { ok = false; break; }
        }
        if (!ok) continue;
        const start = i;
        const end = i + p.toks.length - 1;
        const used = new Set();
        for (let k = start; k <= end; k++) used.add(k);
        const nums = new Set();
        // Walk right past filler, collecting numbers.
        for (let j = end + 1; j < toks.length && !taken.has(j); j++) {
          const n = numberOf(toks[j]);
          if (n !== null) { nums.add(n); used.add(j); continue; }
          if (FILLER.has(toks[j])) { used.add(j); continue; }
          break;
        }
        // Walk left the same way.
        for (let j = start - 1; j >= 0 && !taken.has(j); j--) {
          const n = numberOf(toks[j]);
          if (n !== null) { nums.add(n); used.add(j); continue; }
          if (FILLER.has(toks[j])) { used.add(j); continue; }
          break;
        }
        return {
          name: p.name, fam: p.fam, variant: p.variant,
          nums: Array.from(nums).sort((a, b) => a - b),
          tokens: toks, used, end,
        };
      }
    }
    return null;
  }

  function labelFor(found) {
    if (!found) return '';
    if (!found.nums.length) return found.name;
    return found.name + ' ' + found.nums.join(' & ');
  }

  /* Does a part label satisfy a requested part?
     "Flute" (no number) satisfies "flute 2"; "Flute 1 & 2" satisfies "flute 2". */
  function labelMatches(label, want) {
    const got = findInstrument(label);
    if (!got || !want) return false;
    if (got.fam !== want.fam) return false;
    if (want.variant && got.variant && want.variant !== got.variant) return false;
    if (want.nums.length && got.nums.length) {
      return want.nums.some((n) => got.nums.includes(n));
    }
    return true;
  }

  /* Split a search like "2nd trumpet sleigh ride" into the part and the title words. */
  function parseQuery(q) {
    const found = findAllInstruments(q);
    const toks = tokenize(q);
    const used = new Set();
    found.forEach((f) => f.used.forEach((k) => used.add(k)));
    const titleWords = toks.filter((t, i) => !used.has(i) && !STOP.has(t));
    return { parts: found, part: found[0] || null, titleWords };
  }

  /* Header detection on one page of OCR text. Ignores lines that are just the song title. */
  function detectFromOcr(text, songTitle) {
    const titleToks = tokenize(songTitle).join(' ');
    const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const lt = tokenize(line).join(' ');
      if (!lt) continue;
      if (titleToks && (lt === titleToks || similarity(lt, titleToks) > 0.75)) continue;
      const found = findInstrument(line, { ocr: true });
      if (found) return found;
    }
    return null;
  }

  // Character-bigram similarity (0..1), for fuzzy title matching.
  function bigrams(s) {
    const out = new Map();
    const t = ' ' + s + ' ';
    for (let i = 0; i < t.length - 1; i++) {
      const g = t.slice(i, i + 2);
      out.set(g, (out.get(g) || 0) + 1);
    }
    return out;
  }
  function similarity(a, b) {
    if (!a || !b) return 0;
    const A = bigrams(a), B = bigrams(b);
    let inter = 0, total = 0;
    A.forEach((v, k) => { total += v; if (B.has(k)) inter += Math.min(v, B.get(k)); });
    B.forEach((v) => { total += v; });
    return (2 * inter) / total;
  }

  /* How well do the search's title words match a song title? 0 = not at all. */
  const STOP = new Set(['print', 'the', 'a', 'an', 'of', 'for', 'part', 'parts', 'from', 'me', 'please', 'song', 'piece', 'and', 'to', 'in', 'on', 'my']);
  function titleScore(words, title) {
    words = words.filter((w) => !STOP.has(w));
    if (!words.length) return 1;
    const tt = tokenize(title).filter((w) => !STOP.has(w));
    if (!tt.length) return 0;
    const joined = tt.join(' ');
    let score = 0;
    for (const w of words) {
      if (tt.includes(w)) { score += 1; continue; }
      if (tt.some((t) => t.startsWith(w) && w.length >= 2)) { score += 0.8; continue; }
      const best = Math.max(0, ...tt.map((t) => similarity(w, t)));
      if (best >= 0.6) score += best * 0.7;
    }
    const avg = score / words.length;
    const whole = similarity(words.join(' '), joined);
    return Math.max(avg, whole);
  }

  /* Should a newly detected header start a new part, given the part we're in? */
  function isNewPart(found, currentLabel) {
    if (!found) return false;
    if (!currentLabel) return true;
    const cur = findInstrument(currentLabel);
    if (!cur) return true;
    if (cur.fam !== found.fam || (cur.variant || null) !== (found.variant || null)) return true;
    if (found.nums.length && cur.nums.length) {
      return !found.nums.some((n) => cur.nums.includes(n));
    }
    return false;
  }

  const SUGGESTIONS = (function () {
    const out = [];
    const numbered = ['Flute', 'Oboe', 'Bassoon', 'Clarinet', 'Alto Sax', 'Tenor Sax', 'Trumpet', 'Cornet', 'Horn', 'Trombone', 'Percussion', 'Violin'];
    INSTRUMENTS.forEach(([name]) => {
      out.push(name);
      if (numbered.includes(name)) [1, 2, 3].forEach((n) => out.push(name + ' ' + n));
    });
    return Array.from(new Set(out));
  })();

  const api = { tokenize, findInstrument, findAllInstruments, labelFor, labelMatches, parseQuery, detectFromOcr, titleScore, isNewPart, similarity, SUGGESTIONS };
  root.PartParse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
