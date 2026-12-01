# Part Finder

Find and print one instrument's part from a scanned part set. Runs in the browser, works offline after setup, and keeps your music on your device. Nothing is uploaded anywhere.

## One-time setup: put the app online (free, about 10 minutes)

The app has to be loaded from a web address once so each device can install it. GitHub Pages hosts it for free.

1. Make a free account at github.com.
2. Click **+** (top right), then **New repository**. Name it `part-finder`, set it to **Public**, and click **Create repository**.
3. On the new repository page, click **uploading an existing file**. Drag in **everything inside** this folder (index.html, app.js, parts.js, sw.js, manifest.webmanifest, README.md, and the `icons` and `vendor` folders). Click **Commit changes**.
4. Go to **Settings → Pages**. Under "Branch," choose **main** and **/ (root)**, then **Save**.
5. After a minute or two, your app is at `https://YOUR-USERNAME.github.io/part-finder/`.

The app's code is public, but your scores are not. Scores stay inside the browser on each device and are never sent to GitHub.

## Install it on each device

Open the address while online, then wait until the bottom of the page says **"Ready to work offline."**

- **Chrome on Windows 11 or MacBook:** click the install icon at the right end of the address bar (a monitor with a down arrow), or use the ⋮ menu → **Cast, save, and share → Install page as app**.
- **iPad:** open the address in **Safari**, tap **Share → Add to Home Screen**. Always open Part Finder from the home-screen icon. On iPad, the home-screen app keeps its own library, separate from a Safari tab.

After that, it opens and works without internet.

## Using it

1. **Add music:** choose one or more PDFs, or drag them onto the window. Each page's heading is read to guess where each part starts. Expect a few seconds per page, and longer on an iPad.
2. **Check parts (once per song):** the app shows every page with its guess. Fix any wrong label, leave a box empty when a page continues the part before it, and mark covers or blank pages "Not a part (skip)." Then click **Save parts**.
3. **Find and print:** type something like `trumpet 2 sleigh ride`. Leave the song out (`horn 1`) to get that part from every song, which is handy for a new student's folder. Print opens your normal print dialog. **Save as PDF** gives you the original-quality pages instead.

## Things to know

- **Back up your library now and then** with **Back up library**. Browsers can clear stored data, especially if a device runs low on space. A backup can also be restored on another device to copy your library over, since each device keeps its own.
- **Scan quality matters.** Straight, clean scans get read correctly most often. Crooked, faint, or sideways pages may need labeling by hand. That takes a few seconds per part.
- **Tip:** if your copier's scan settings have a **"searchable PDF"** or **"OCR"** option, turn it on for new scans. It makes the headings easier to read.
- The app prints parts that exist as their own pages. It can't pull a single line out of a full conductor score.
- **Updating the app:** if you change any file, also change `part-finder-v1` in `sw.js` (and in `app.js`) to `v2` so devices pick up the new version.
