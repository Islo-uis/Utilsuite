# Utility Suite

**59 free tools that run entirely in your browser:** images, PDFs, video, text, color, calculators and invoices.
No uploads, no sign-up, no server. Your files never leave your device.

**Use it:** https://islo-uis.github.io/Utilsuite/

---

## Run it locally

It's a static site with no build step. It uses ES modules, so serve it over HTTP instead of opening `index.html` directly:

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080. (`npm start` does the same thing.)

Most tools load their library from jsDelivr the first time you use them, so you need an internet connection for that first load.

## Tests

```bash
npm test
```

This syntax-checks every shipped JavaScript file, then runs unit tests (`tests/`) for the shared logic: file-type matching, CSV/JSON conversion, color math and date handling. No dependencies to install; Node 18+ is enough. CI runs the same command before every deploy.

## Deploying

Pushing to `main` runs `.github/workflows/deploy.yml`: tests first, then the site files (`index.html`, `analytics.html`, `assets/`) are published to GitHub Pages. Pull requests run the tests only.

## Project layout

```
index.html                 App shell (header, footer, router mount point)
assets/css/style.css       All styles, light and dark theme
assets/js/app.js           Categories, hash router (#/category/tool), theme toggle
assets/js/utils.js         Shared helpers: drop zones, downloads, copy, toasts
assets/js/analytics.js     Optional GoatCounter events (see below)
assets/js/tools/*.js       One file per category; each exports { id: { name, render } }
assets/vendor/ffmpeg/      Self-hosted @ffmpeg/ffmpeg wrapper (must be same-origin)
serverless/                Optional Cloudflare Worker for the private analytics dashboard
tests/                     Node unit tests
```

To add a tool, write a `render(root, toolId)` function in the right `assets/js/tools/*.js` file and add it to that file's exported registry. It shows up as a tab automatically.

## Tools

### 🖼️ Images
- **Background Remover**: AI removal in the browser (`@imgly/background-removal`), outputs a transparent PNG.
- **Compressor**: JPEG/WebP/PNG with a quality slider and optional max width. It never hands back a bigger file than you started with.
- **Resizer**: exact size or fit inside a box, keeping the original format.
- **Converter**: PNG ↔ JPEG ↔ WebP (also reads GIF, BMP, SVG).
- **SVG → Image**: rasterize at any resolution.
- **Social Media Resizer**: crop to 13 platform presets or custom sizes (Cropper.js).
- **QR Generator**: custom colors and size.
- **Instagram Grid Splitter**: cut one image into a 3×1, 3×2 or 3×3 grid.

All batch tools let you download each result on its own or everything as a ZIP.

### 📄 PDF & documents
- **Creator**: images, TXT, HTML and DOCX → one PDF. Long documents flow across pages.
- **Merge**, **Split**, **Reorder Pages**, **Rotate Pages**
- **Compress**: re-renders pages at lower resolution. Best for scanned or image-heavy PDFs; it tells you when there's nothing to gain.
- **PDF → Image** (PNG/JPEG, ZIP) and **PDF → Word** (text only; layout isn't kept)
- **Compare**: page-by-page visual difference.
- **Redact**: draw boxes (mouse or touch). Pages are flattened on export, so the hidden content is really gone.
- **Password Protect** (AES) and **Unlock** (needs the current password).
- **Sign**: draw or upload a signature, then drag and resize it on any page.

### 🎥 Video (FFmpeg compiled to WebAssembly)
MP4 → WebM (VP8/Vorbis) · WebM → MP4 (H.264/AAC) · Compress (H.264, three quality levels) · Video → GIF · Video → MP3 · Trim · Resize · Change FPS · Extract Frames (no FFmpeg needed).

The first run downloads about 30 MB. Encoding is single-threaded, so long or HD clips are slow. Short clips work best.

### 🔗 URL & web
URL Encode/Decode · Base64 (UTF-8 and URL-safe) · HTML Entities (all named and numeric) · UTM Builder · Favicon Generator (emoji or letters, colors, shapes) · Meta Tag Generator · Password Generator (`crypto.getRandomValues`, unbiased, includes every selected character type).

### 📝 Text
Word Count · Case Converter · Line Cleaner · Find & Replace (plain or regex) · Text → PDF · JSON Formatter · JSON ↔ CSV (RFC 4180, detects `,` `;` or tab) · Markdown ↔ HTML (marked + Turndown, sanitized with DOMPurify).

### 🎨 Color
Color Picker (from an image) · Color Converter (HEX/RGB/HSL) · Palette Generator · Contrast Checker (WCAG AA/AAA).

### 💰 Calculators
Percentage · Discount · VAT/Tax · Loan (with amortization) · Salary/Hourly · Unit Converter · Age · Date Difference · Time Zone.

### 💼 Business
**Invoice Generator**: logo, signature, line items with per-item tax, discounts, shipping, 13 currencies, live preview, PDF export, saved history and revenue reports. Everything is stored in your browser's `localStorage`.

## Privacy

- All processing happens on your device. Open DevTools → Network to check: your files are never sent anywhere.
- Libraries are fetched from jsDelivr only when you open the tool that needs them.
- **Analytics (optional):** if `index.html` includes the GoatCounter script tag, the site counts page views and anonymous tool events (opened, started, completed, downloaded). No cookies, no file contents, no personal data. It's skipped on `localhost` and when the browser sends Do Not Track. Delete the `<script data-goatcounter …>` tag to turn it off completely.

### Private analytics dashboard (optional)

`analytics.html` shows your GoatCounter stats behind a GitHub login, via the Worker in `serverless/analytics-proxy.js`. To use it:

1. Create a GitHub OAuth app with callback `https://<your-worker>/callback`.
2. Deploy the Worker and set the variables listed at the top of `serverless/analytics-proxy.js` (`ALLOWED_ORIGIN` must be your site's exact origin).
3. Set `PROXY_URL` in `analytics.html` to your Worker URL.

## What's deliberately not included

Some tools can't work honestly on a static site, so they're left out rather than faked: YouTube downloading, URL shortening, website screenshots, layout-preserving PDF → Word, and live currency rates.

## License

MIT. See [LICENSE](LICENSE).
