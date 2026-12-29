import { analytics } from '../analytics.js';
import { icon, toast, download, fmtBytes, makeDropZone, readAsArrayBuffer, readAsText, escapeHTML } from '../utils.js';
import { createPageSwitcher, rasterizePdfPage, rasterizeTextPage } from './pdfPreview.js';

/* ============================================================
   Inline helpers — bypass utils/pdfPreview dependencies so the
   Creator can't be blocked by imports that go missing
   ============================================================ */
function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = (e) => resolve(e.target.result);
    r.onerror = () => reject(new Error('FileReader error'));
    r.onabort = () => reject(new Error('FileReader aborted'));
    r.readAsDataURL(file);
  });
}

function makeThumbnail(dataURL, maxW = 300) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxW / img.naturalWidth);
        const cvs = document.createElement('canvas');
        cvs.width = Math.max(1, Math.floor(img.naturalWidth * scale));
        cvs.height = Math.max(1, Math.floor(img.naturalHeight * scale));
        const ctx = cvs.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cvs.width, cvs.height);
        ctx.drawImage(img, 0, 0, cvs.width, cvs.height);
        resolve(cvs.toDataURL('image/jpeg', 0.7));
      } catch (e) { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = dataURL;
  });
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(label + ' timed out after ' + ms + 'ms')), ms)
    ),
  ]);
}

// mammoth ships a UMD bundle that sets window.mammoth; it can't be import()ed.
let _mammoth = null;
function loadMammoth() {
  if (!_mammoth) {
    _mammoth = new Promise((resolve, reject) => {
      if (window.mammoth) return resolve(window.mammoth);
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';
      s.onload = () => (window.mammoth ? resolve(window.mammoth) : reject(new Error('mammoth failed to load')));
      s.onerror = () => { _mammoth = null; reject(new Error('Could not download the DOCX reader')); };
      document.head.appendChild(s);
    });
  }
  return _mammoth;
}

// Strip scripts and inline event handlers from user HTML before rendering it in the page.
function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,iframe,object,embed,link,meta,base').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((el) => {
    [...el.attributes].forEach((a) => {
      if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    });
  });
  return doc.body.innerHTML;
}

// jsPDF only embeds JPEG/PNG reliably; flatten every image to JPEG on white.
function imageToJpeg(dataURL, maxSide = 3000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve({ src: c.toDataURL('image/jpeg', 0.92), width: c.width, height: c.height });
    };
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = dataURL;
  });
}

const loadPdfLib = () => import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm');
const loadPdfLibEnc = () => import('https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib@2.2.2/+esm');
const loadJsPDF = () => import('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/+esm');
const loadJSZip = () => import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');

let _pdfjs = null;
async function loadPdfjs() {
  if (!_pdfjs) {
    _pdfjs = import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.worker.min.mjs';
      return m;
    });
  }
  return _pdfjs;
}

/* ============================================================
   wireColumnDrop — accept drops anywhere in the input column,
   but don't double-fire when the inner drop-zone already handles it
   ============================================================ */
function wireColumnDrop(column, acceptRegex, onFiles) {
  if (!column) return;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };

  column.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    stop(e);
    column.classList.add('drag-over');
  });
  column.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    stop(e);
    e.dataTransfer.dropEffect = 'copy';
  });
  column.addEventListener('dragleave', (e) => {
    if (e.target === column || !column.contains(e.relatedTarget)) {
      column.classList.remove('drag-over');
    }
  });
  column.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    stop(e);
    column.classList.remove('drag-over');
    // If the drop landed on the inner drop-zone, let that handler own it
    if (e.target.closest && e.target.closest('.drop-zone')) return;
    const files = [...e.dataTransfer.files].filter((f) => acceptRegex.test(f.name) || acceptRegex.test(f.type));
    if (files.length) onFiles(files);
    else toast('Unsupported file type', 'error');
  });
}

/* ============================================================
   PDF Creator
   ============================================================ */
function renderPdfCreator(root, toolId) {
  let pages = [];
  let switcher = null;
  let uid = 0;

  root.innerHTML = `
    <div class="pdf-split">
      <div class="panel pdf-split-input pdf-tool-input">
        <div id="pcDrop"></div>
        <div class="format-note" style="margin-top:14px">
          <b>Supported:</b> JPG · PNG · WEBP · GIF · TXT · HTML · DOCX — each becomes a page.
        </div>
      </div>
      <div class="panel pdf-split-preview pdf-tool-preview">
        <div id="pcWorkspace" class="hidden">
          <div id="pcSwitcher"></div>
          <div class="actions">
            <button type="button" id="pcClear" class="btn btn-outline">Clear all</button>
            <button type="button" id="pcGo" class="btn btn-primary">${icon('file', 16)} Generate PDF</button>
          </div>
        </div>
      </div>
    </div>`;

  root.querySelector('#pcDrop').appendChild(makeDropZone({
    accept: 'image/*,text/plain,.txt,.html,.htm,.docx',
    multiple: true,
    title: 'Drop files to build a PDF',
    hint: 'Images, text, HTML, DOCX, or PDFs',
    onFiles: (files) => {
      files.forEach(addFile);
    },
  }));

  wireColumnDrop(
    root.querySelector('.pdf-tool-input'),
    /\.(jpe?g|png|webp|gif|txt|html?|docx|pdf)$/i,
    (files) => {
      files.forEach(addFile);
    }
  );

  async function addFile(file) {
    const name = file.name.toLowerCase();
    try {
      if (file.type.startsWith('image/')) {
        const src = await withTimeout(readFileAsDataURL(file), 20000, 'readFileAsDataURL');

        const thumb = await withTimeout(makeThumbnail(src), 20000, 'makeThumbnail');

        pages.push({ id: 'p' + (++uid), name: file.name, type: 'image', src, thumbnail: thumb });
      } else if (file.type === 'text/plain' || name.endsWith('.txt')) {
        const text = await readAsText(file);
        pages.push({ id: 'p' + (++uid), name: file.name, type: 'text', text, thumbnail: rasterizeTextPage(text) });
      } else if (file.type === 'text/html' || name.endsWith('.html') || name.endsWith('.htm')) {
        const html = sanitizeHtml(await readAsText(file));
        const pageId = 'p' + (++uid);
        pages.push({ id: pageId, name: file.name, type: 'html', html, thumbnail: null });
        queueMicrotask(async () => {
          try {
            const thumb = await rasterizeHtml(html);
            const p = pages.find((x) => x.id === pageId);
            if (p && thumb) { p.thumbnail = thumb; refresh(); }
          } catch (e) { console.warn('[Creator] html thumb failed', e); }
        });
      } else if (name.endsWith('.docx')) {
        const lib = await loadMammoth();
        const buf = await readAsArrayBuffer(file);
        const result = await lib.convertToHtml({ arrayBuffer: buf });
        const pageId = 'p' + (++uid);
        pages.push({ id: pageId, name: file.name, type: 'html', html: result.value, thumbnail: null });
        queueMicrotask(async () => {
          try {
            const thumb = await rasterizeHtml(result.value);
            const p = pages.find((x) => x.id === pageId);
            if (p && thumb) { p.thumbnail = thumb; refresh(); }
          } catch (e) { console.warn('[Creator] docx thumb failed', e); }
        });
      } else {
        console.warn('[Creator] unsupported type:', file.type, file.name);
        toast('Unsupported: ' + file.name, 'error');
        return;
      }
      refresh();
    } catch (err) {
      console.error('[Creator] addFile FAILED:', err && err.message ? err.message : err);
      toast('Could not read ' + file.name + ': ' + (err && err.message ? err.message : err), 'error');
    }
  }

  async function rasterizeHtml(html) {
    const html2canvas = (await import('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/+esm')).default;
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:-99999px;top:0;width:600px;padding:30px;background:#fff;color:#000;font:12px/1.5 -apple-system,sans-serif';
    el.innerHTML = html;
    document.body.appendChild(el);
    try {
      const canvas = await html2canvas(el, { backgroundColor: '#fff', scale: 0.5 });
      return canvas.toDataURL('image/jpeg', 0.7);
    } finally {
      document.body.removeChild(el);
    }
  }

  function refresh() {
    const ws = root.querySelector('#pcWorkspace');
    const layout = root.querySelector('.pdf-split');
    const wrap = root.querySelector('#pcSwitcher');

    if (!pages.length) {
      ws.classList.add('hidden');
      if (layout) layout.classList.remove('has-content');
      return;
    }
    ws.classList.remove('hidden');
    if (layout) layout.classList.add('has-content');

    if (!switcher) {
      switcher = createPageSwitcher(wrap, {
        pages: pages.map((p) => ({ id: p.id, label: p.name, thumbnail: p.thumbnail })),
        allowDelete: true,
        onDelete: (id) => { pages = pages.filter((p) => p.id !== id); refresh(); },
        onChange: (next) => {
          const order = next.map((x) => x.id);
          pages.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        },
      });
    } else {
      switcher.setPages(pages.map((p) => ({ id: p.id, label: p.name, thumbnail: p.thumbnail })));
    }
  }

  root.querySelector('#pcClear').addEventListener('click', () => {
    if (!pages.length) return;
    if (!confirm('Clear all pages?')) return;
    pages = [];
    switcher = null;
    root.querySelector('#pcSwitcher').innerHTML = '';
    refresh();
  });

  root.querySelector('#pcGo').addEventListener('click', async () => {
    if (!pages.length) return;
    const btn = root.querySelector('#pcGo');
    btn.disabled = true;
    btn.textContent = 'Building…';
    analytics.trackToolStart(toolId);
    try {
      const { jsPDF } = await loadJsPDF();
      const doc = new jsPDF({ unit: 'pt', format: 'a4' });
      const pw = doc.internal.pageSize.getWidth();
      const ph = doc.internal.pageSize.getHeight();
      const margin = 32;

      for (let i = 0; i < pages.length; i++) {
        if (i > 0) doc.addPage();
        const p = pages[i];

        if (p.type === 'image') {
          const img = await imageToJpeg(p.src);
          const availW = pw - margin * 2;
          const availH = ph - margin * 2;
          const r = Math.min(availW / img.width, availH / img.height);
          const w = img.width * r;
          const h = img.height * r;
          doc.addImage(img.src, 'JPEG', (pw - w) / 2, (ph - h) / 2, w, h);
        } else if (p.type === 'text') {
          doc.setFontSize(11);
          const lines = doc.splitTextToSize(p.text, pw - margin * 2);
          let y = margin + 12;
          for (const line of lines) {
            if (y > ph - margin) { doc.addPage(); y = margin + 12; }
            doc.text(line, margin, y);
            y += 15;
          }
        } else if (p.type === 'html') {
          const html2canvas = (await import('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/+esm')).default;
          const container = document.createElement('div');
          container.style.cssText = 'position:fixed;left:-99999px;top:0;width:794px;padding:40px;background:#fff;color:#000;font:14px/1.5 -apple-system,Segoe UI,sans-serif';
          container.innerHTML = p.html;
          document.body.appendChild(container);
          let canvas;
          try {
            canvas = await html2canvas(container, { backgroundColor: '#fff', scale: 1.5 });
          } finally {
            document.body.removeChild(container);
          }
          // Fit to page width and slice long documents across as many pages as needed.
          const availW = pw - margin * 2;
          const availH = ph - margin * 2;
          const scale = availW / canvas.width;
          const sliceH = Math.floor(availH / scale);
          for (let y = 0, first = true; y < canvas.height; y += sliceH, first = false) {
            if (!first) doc.addPage();
            const h = Math.min(sliceH, canvas.height - y);
            const part = document.createElement('canvas');
            part.width = canvas.width;
            part.height = h;
            part.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
            doc.addImage(part.toDataURL('image/jpeg', 0.9), 'JPEG', margin, margin, availW, h * scale);
          }
        }
      }
      download(doc.output('blob'), 'document.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('PDF saved', 'success');
    } catch (err) {
      console.error(err);
      analytics.trackError(toolId, err);
      toast('Could not build PDF: ' + (err && err.message ? err.message : err), 'error', 6000);
    }
    btn.disabled = false;
    btn.innerHTML = icon('file', 16) + ' Generate PDF';
  });
}

/* ============================================================
   PDF Merge
   ============================================================ */
function renderPdfMerge(root, toolId) {
  let entries = [];
  let files = [];
  let switcher = null;
  let uid = 0;
  const PAGE_THUMB_LIMIT = 300;

  root.innerHTML = `
    <div class="pdf-split">
      <div class="panel pdf-split-input pdf-tool-input">
        <div id="pmDrop"></div>
        <div class="format-note" style="margin-top:14px">
          <b>All pages load individually.</b> Reorder or remove any page before merging.
        </div>
      </div>
      <div class="panel pdf-split-preview pdf-tool-preview">
        <div id="pmWorkspace" class="hidden">
          <div id="pmSwitcher"></div>
          <div class="actions">
            <button type="button" id="pmClear" class="btn btn-outline">Clear all</button>
            <button type="button" id="pmGo" class="btn btn-primary">${icon('layers', 16)} Merge into one PDF</button>
          </div>
        </div>
      </div>
    </div>`;

  const handleFiles = async (fs) => {
    const btn = root.querySelector('#pmGo');
    if (btn) btn.disabled = true;
    for (const f of fs) await addPdf(f);
    if (btn) btn.disabled = false;
  };

  root.querySelector('#pmDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf',
    multiple: true,
    title: 'Drop PDFs to merge',
    hint: 'Each page becomes an individual entry',
    onFiles: handleFiles,
  }));

  wireColumnDrop(root.querySelector('.pdf-tool-input'), /\.pdf$/i, handleFiles);

  async function addPdf(file) {
    try {
      const buf = await readAsArrayBuffer(file);
      const pdfjsLib = await loadPdfjs();
      const doc = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
      files.push({ file, arrayBuffer: buf, doc });
      const fileIdx = files.length - 1;
      const totalAfter = entries.length + doc.numPages;
      if (totalAfter > PAGE_THUMB_LIMIT) {
        toast(`Skipping thumbnails for ${file.name} — page limit reached`, 'error', 6000);
        return;
      }
      for (let p = 1; p <= doc.numPages; p++) {
        let thumb = null;
        try { thumb = await rasterizePdfPage(doc, p, 0.28); } catch {}
        entries.push({
          id: 'm' + (++uid),
          fileIndex: fileIdx,
          pageIndexInFile: p - 1,
          name: `${file.name} · p.${p}`,
          thumbnail: thumb,
        });
      }
      refresh();
    } catch (err) {
      console.error(err);
      toast('Could not read ' + file.name, 'error');
    }
  }

  function refresh() {
    const ws = root.querySelector('#pmWorkspace');
    const layout = root.querySelector('.pdf-split');
    const wrap = root.querySelector('#pmSwitcher');

    if (!entries.length) {
      ws.classList.add('hidden');
      if (layout) layout.classList.remove('has-content');
      return;
    }
    ws.classList.remove('hidden');
    if (layout) layout.classList.add('has-content');

    if (!switcher) {
      switcher = createPageSwitcher(wrap, {
        pages: entries.map((e) => ({ id: e.id, label: e.name, thumbnail: e.thumbnail })),
        allowDelete: true,
        onDelete: (id) => { entries = entries.filter((e) => e.id !== id); refresh(); },
        onChange: (next) => {
          const order = next.map((x) => x.id);
          entries.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        },
      });
    } else {
      switcher.setPages(entries.map((e) => ({ id: e.id, label: e.name, thumbnail: e.thumbnail })));
    }
  }

  root.querySelector('#pmClear').addEventListener('click', () => {
    if (!entries.length) return;
    if (!confirm('Clear all pages?')) return;
    entries = [];
    files = [];
    switcher = null;
    root.querySelector('#pmSwitcher').innerHTML = '';
    refresh();
  });

  root.querySelector('#pmGo').addEventListener('click', async () => {
    if (!entries.length) return;
    const btn = root.querySelector('#pmGo');
    btn.disabled = true;
    btn.textContent = 'Merging…';
    analytics.trackToolStart(toolId);
    try {
      const { PDFDocument } = await loadPdfLib();
      const out = await PDFDocument.create();
      const byFile = new Map();
      for (const e of entries) {
        if (!byFile.has(e.fileIndex)) byFile.set(e.fileIndex, []);
        byFile.get(e.fileIndex).push(e.pageIndexInFile);
      }
      const sources = new Map();
      for (const [fileIdx] of byFile) {
        const src = await PDFDocument.load(files[fileIdx].arrayBuffer, { ignoreEncryption: true });
        sources.set(fileIdx, src);
      }
      for (const e of entries) {
        const [copied] = await out.copyPages(sources.get(e.fileIndex), [e.pageIndexInFile]);
        out.addPage(copied);
      }
      const bytes = await out.save();
      download(new Blob([bytes], { type: 'application/pdf' }), 'merged.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast(`Merged ${entries.length} pages`, 'success');
    } catch (err) {
      console.error(err);
      analytics.trackError(toolId, err);
      toast('Merge failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('layers', 16) + ' Merge into one PDF';
  });
}

/* ============================================================
   PDF Split
   ============================================================ */
function renderPdfSplit(root, toolId) {
  let pdfFile = null;
  let pdfDoc = null;
  let pages = [];
  let selectedIds = new Set();
  let switcher = null;

  root.innerHTML = `
    <div class="pdf-split">
      <div class="panel pdf-split-input pdf-tool-input">
        <div id="psDrop"></div>
        <div class="format-note" style="margin-top:14px">
          <b>Click thumbnails to select pages.</b> Selected pages are extracted into a new PDF.
          Leave nothing selected to split every page individually.
        </div>
        <div class="field-group" style="margin-top:14px;flex-direction:column;align-items:stretch;gap:8px">
          <label class="checkbox-row" style="padding:0"><input type="checkbox" id="psEvery"/> Split every page individually</label>
          <div style="display:flex;gap:8px">
            <button type="button" id="psSelectAll" class="btn btn-outline btn-sm" style="flex:1">Select all</button>
            <button type="button" id="psSelectNone" class="btn btn-outline btn-sm" style="flex:1">Clear</button>
          </div>
        </div>
      </div>
      <div class="panel pdf-split-preview pdf-tool-preview">
        <div id="psWorkspace" class="hidden">
          <div id="psSwitcher"></div>
          <div class="actions">
            <button type="button" id="psReset" class="btn btn-outline">Reset</button>
            <button type="button" id="psGo" class="btn btn-primary">${icon('scissors', 16)} Split</button>
          </div>
          <div id="psResults" class="split-results"></div>
        </div>
      </div>
    </div>`;

  root.querySelector('#psDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf',
    multiple: false,
    title: 'Drop a PDF to split',
    hint: 'Preview every page and pick which to extract',
    onFiles: ([f]) => load(f),
  }));

  wireColumnDrop(root.querySelector('.pdf-tool-input'), /\.pdf$/i, (files) => files[0] && load(files[0]));

  async function load(file) {
    pdfFile = file;
    const pdfjsLib = await loadPdfjs();
    pdfDoc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(file) }).promise;

    root.querySelector('#psWorkspace').classList.remove('hidden');
    root.querySelector('.pdf-split').classList.add('has-content');
    root.querySelector('#psResults').innerHTML = '';
    selectedIds = new Set();

    pages = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      let thumb = null;
      try { thumb = await rasterizePdfPage(pdfDoc, i, 0.28); } catch {}
      pages.push({ id: 'sp' + i, pageNum: i, thumbnail: thumb });
    }

    switcher = null;
    root.querySelector('#psSwitcher').innerHTML = '';
    switcher = createPageSwitcher(root.querySelector('#psSwitcher'), {
      pages: pages.map((p) => ({ id: p.id, label: 'Page ' + p.pageNum, thumbnail: p.thumbnail })),
      selectable: true,
      selectedIds: [],
      onSelectionChange: (ids) => { selectedIds = new Set(ids); },
    });
    analytics.trackToolStart(toolId);
  }

  root.querySelector('#psSelectAll').addEventListener('click', () => {
    selectedIds = new Set(pages.map((p) => p.id));
    switcher.setSelection([...selectedIds]);
  });
  root.querySelector('#psSelectNone').addEventListener('click', () => {
    selectedIds = new Set();
    switcher.setSelection([]);
  });

  root.querySelector('#psReset').addEventListener('click', () => {
    pdfFile = null;
    pdfDoc = null;
    pages = [];
    selectedIds = new Set();
    switcher = null;
    root.querySelector('#psSwitcher').innerHTML = '';
    root.querySelector('#psWorkspace').classList.add('hidden');
    root.querySelector('.pdf-split').classList.remove('has-content');
    root.querySelector('#psResults').innerHTML = '';
  });

  root.querySelector('#psGo').addEventListener('click', async () => {
    if (!pdfDoc) return;
    // Nothing selected means "split every page", as the note above promises.
    const every = root.querySelector('#psEvery').checked || selectedIds.size === 0;
    const btn = root.querySelector('#psGo');
    btn.disabled = true;
    btn.textContent = 'Splitting…';
    analytics.trackToolStart(toolId);

    try {
      const { PDFDocument } = await loadPdfLib();
      const src = await PDFDocument.load(await readAsArrayBuffer(pdfFile), { ignoreEncryption: true });
      const results = [];

      if (every) {
        for (let i = 0; i < pdfDoc.numPages; i++) {
          const out = await PDFDocument.create();
          const [p] = await out.copyPages(src, [i]);
          out.addPage(p);
          const bytes = await out.save();
          results.push({
            name: `page-${String(i + 1).padStart(3, '0')}.pdf`,
            blob: new Blob([bytes], { type: 'application/pdf' }),
          });
        }
      } else {
        const indices = pages.filter((p) => selectedIds.has(p.id)).map((p) => p.pageNum - 1);
        const out = await PDFDocument.create();
        const copied = await out.copyPages(src, indices);
        copied.forEach((p) => out.addPage(p));
        const bytes = await out.save();
        results.push({
          name: 'extracted.pdf',
          blob: new Blob([bytes], { type: 'application/pdf' }),
        });
      }

      renderResults(results);
      analytics.trackToolComplete(toolId);
      toast('Split into ' + results.length + ' file(s)', 'success');
    } catch (err) {
      console.error(err);
      analytics.trackError(toolId, err);
      toast('Split failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('scissors', 16) + ' Split';
  });

  function renderResults(results) {
    const box = root.querySelector('#psResults');
    box.innerHTML = results.map((r) => `
      <div class="split-item">
        <span class="split-name">${escapeHTML(r.name)}</span>
        <span class="muted">${fmtBytes(r.blob.size)}</span>
        <button class="btn btn-outline btn-sm" data-name="${escapeHTML(r.name)}">${icon('download', 14)} Download</button>
      </div>`).join('')
      + (results.length > 1
        ? `<div style="margin-top:12px"><button id="psZip" class="btn btn-outline">${icon('archive', 14)} Download all as ZIP</button></div>`
        : '');
    box.querySelectorAll('button[data-name]').forEach((b) => b.addEventListener('click', () => {
      const r = results.find((x) => x.name === b.dataset.name);
      if (r) { download(r.blob, r.name); analytics.trackToolDownload(toolId); }
    }));
    const zbtn = box.querySelector('#psZip');
    if (zbtn) zbtn.addEventListener('click', async () => {
      const { default: JSZip } = await loadJSZip();
      const zip = new JSZip();
      results.forEach((r) => zip.file(r.name, r.blob));
      const blob = await zip.generateAsync({ type: 'blob' });
      download(blob, 'split.zip');
      analytics.trackToolDownload(toolId);
    });
  }
}

/* ============================================================
   PDF Reorder Pages
   ============================================================ */
function renderPdfReorder(root, toolId) {
  let pdfFile = null;
  let order = [];

  root.innerHTML = `
    <div class="panel">
      <div id="proDrop"></div>
      <div id="proWorkspace" class="hidden">
        <p class="muted" style="margin:12px 0">Drag pages to reorder.</p>
        <ul id="proList" class="page-list"></ul>
        <div class="actions">
          <button id="proReverse" class="btn btn-outline">Reverse order</button>
          <button id="proSave" class="btn btn-primary">${icon('download', 16)} Save reordered PDF</button>
        </div>
      </div>
    </div>`;

  root.querySelector('#proDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF', hint: 'Drag thumbnails to reorder pages',
    onFiles: async ([f]) => {
      pdfFile = f;
      const pdfjsLib = await loadPdfjs();
      const doc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(f) }).promise;
      const numPages = doc.numPages;
      root.querySelector('#proWorkspace').classList.remove('hidden');
      order = Array.from({ length: numPages }, (_, i) => i);
      const list = root.querySelector('#proList');
      list.innerHTML = '';
      for (let i = 0; i < numPages; i++) {
        const page = await doc.getPage(i + 1);
        const vp = page.getViewport({ scale: 0.4 });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        const li = document.createElement('li');
        li.className = 'page-item';
        li.draggable = true;
        li.dataset.idx = i;
        li.innerHTML = `<img src="${c.toDataURL()}"/><div class="page-name">Page ${i + 1}</div>`;
        list.appendChild(li);
      }
      enableDrag(list);
      analytics.trackToolStart(toolId);
    },
  }));

  function enableDrag(list) {
    let dragIdx = null;
    list.querySelectorAll('.page-item').forEach((li) => {
      li.addEventListener('dragstart', () => dragIdx = +li.dataset.idx);
      li.addEventListener('dragover', (e) => e.preventDefault());
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        const target = +li.dataset.idx;
        if (dragIdx === null || target === dragIdx) return;
        const [m] = order.splice(dragIdx, 1);
        order.splice(target, 0, m);
        const items = [...list.children];
        const moved = items[dragIdx];
        if (target > dragIdx) list.insertBefore(moved, items[target].nextSibling);
        else list.insertBefore(moved, items[target]);
        [...list.children].forEach((el, i) => el.dataset.idx = i);
        dragIdx = null;
      });
    });
  }

  root.querySelector('#proReverse').addEventListener('click', () => {
    order.reverse();
    const list = root.querySelector('#proList');
    const items = [...list.children].reverse();
    list.innerHTML = '';
    items.forEach((el) => list.appendChild(el));
    [...list.children].forEach((el, i) => el.dataset.idx = i);
  });

  root.querySelector('#proSave').addEventListener('click', async () => {
    if (!pdfFile) return;
    try {
      const { PDFDocument } = await loadPdfLib();
      const src = await PDFDocument.load(await readAsArrayBuffer(pdfFile), { ignoreEncryption: true });
      const out = await PDFDocument.create();
      const pages = await out.copyPages(src, order);
      pages.forEach((p) => out.addPage(p));
      download(new Blob([await out.save()], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_reordered.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
    } catch (e) { console.error(e); toast('Failed', 'error'); }
  });
}

/* ============================================================
   PDF Rotate Pages
   ============================================================ */
function renderPdfRotate(root, toolId) {
  let pdfFile = null;
  root.innerHTML = `
    <div class="panel">
      <div id="prtDrop"></div>
      <div id="prtWorkspace" class="hidden">
        <div class="field-group">
          <div class="field"><label>Pages</label><input type="text" id="prtPages" placeholder="all, or e.g. 1,3,5-7" value="all"/></div>
          <div class="field"><label>Rotation</label><select id="prtAngle"><option value="90">90° clockwise</option><option value="180">180°</option><option value="270">90° counter-clockwise</option></select></div>
          <button id="prtGo" class="btn btn-primary">${icon('download', 16)} Rotate &amp; Download</button>
        </div>
      </div>
    </div>`;
  root.querySelector('#prtDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF', hint: 'Rotate all or specific pages',
    onFiles: ([f]) => { pdfFile = f; root.querySelector('#prtWorkspace').classList.remove('hidden'); },
  }));
  root.querySelector('#prtGo').addEventListener('click', async () => {
    if (!pdfFile) return;
    try {
      const { PDFDocument, degrees } = await loadPdfLib();
      const src = await PDFDocument.load(await readAsArrayBuffer(pdfFile), { ignoreEncryption: true });
      const pages = src.getPages();
      const angle = +root.querySelector('#prtAngle').value;
      const pagesStr = root.querySelector('#prtPages').value.trim();
      const targets = pagesStr === 'all' ? pages.map((_, i) => i) : parseRanges(pagesStr, pages.length);
      targets.forEach((i) => {
        const p = pages[i];
        const cur = p.getRotation().angle || 0;
        p.setRotation(degrees((cur + angle) % 360));
      });
      const bytes = await src.save();
      download(new Blob([bytes], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_rotated.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('Rotated', 'success');
    } catch (e) { console.error(e); toast('Failed', 'error'); }
  });
}

function parseRanges(str, max) {
  const out = [];
  str.split(',').forEach((part) => {
    part = part.trim();
    if (!part) return;
    const m = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (m) {
      const a = Math.max(1, +m[1]), b = Math.min(max, +m[2]);
      for (let i = a; i <= b; i++) out.push(i - 1);
    } else if (/^\d+$/.test(part)) {
      const n = +part;
      if (n >= 1 && n <= max) out.push(n - 1);
    }
  });
  return [...new Set(out)].sort((a, b) => a - b);
}

/* ============================================================
   PDF Compress
   ============================================================ */
function renderPdfCompress(root, toolId) {
  let pdfFile = null;
  root.innerHTML = `
    <div class="panel">
      <div class="hint-note">Reduces file size by re-rasterizing page content. Best for image-heavy PDFs; text-only PDFs may not shrink much.</div>
      <div id="pcpDrop"></div>
      <div class="field-group">
        <div class="field"><label>Quality <span id="pcpQVal">70%</span></label><input type="range" id="pcpQ" min="30" max="95" value="70"/></div>
        <div class="field"><label>Resolution</label>
          <select id="pcpDpi">
            <option value="1">Screen (72 DPI)</option>
            <option value="1.5" selected>Medium (108 DPI)</option>
            <option value="2">High (144 DPI)</option>
          </select>
        </div>
        <button id="pcpGo" class="btn btn-primary" disabled>${icon('archive', 16)} Compress</button>
      </div>
      <div id="pcpResult" class="hidden" style="margin-top:20px"></div>
    </div>`;
  root.querySelector('#pcpQ').addEventListener('input', (e) => root.querySelector('#pcpQVal').textContent = e.target.value + '%');
  root.querySelector('#pcpDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF to compress', hint: 'Reduces image quality to shrink file size',
    onFiles: ([f]) => { pdfFile = f; root.querySelector('#pcpGo').disabled = false; },
  }));
  root.querySelector('#pcpGo').addEventListener('click', async () => {
    if (!pdfFile) return;
    const btn = root.querySelector('#pcpGo');
    btn.disabled = true;
    btn.textContent = 'Compressing…';
    analytics.trackToolStart(toolId);
    try {
      const pdfjsLib = await loadPdfjs();
      const pdfjsDoc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(pdfFile) }).promise;
      const { PDFDocument } = await loadPdfLib();
      const out = await PDFDocument.create();
      const q = +root.querySelector('#pcpQ').value / 100;
      const dpiScale = +root.querySelector('#pcpDpi').value;
      for (let i = 1; i <= pdfjsDoc.numPages; i++) {
        const page = await pdfjsDoc.getPage(i);
        const vp = page.getViewport({ scale: dpiScale });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        const img = await out.embedJpg(c.toDataURL('image/jpeg', q));
        // Page size stays in original points; resolution only affects the embedded image.
        const base = page.getViewport({ scale: 1 });
        const p = out.addPage([base.width, base.height]);
        p.drawImage(img, { x: 0, y: 0, width: base.width, height: base.height });
      }
      const bytes = await out.save();
      const origSize = pdfFile.size;
      const newSize = bytes.byteLength;
      const saved = Math.round((1 - newSize / origSize) * 100);
      root.querySelector('#pcpResult').classList.remove('hidden');
      root.querySelector('#pcpResult').innerHTML = `
        <div class="stat-list">
          <div class="stat-item"><div class="label">Original</div><div class="value">${fmtBytes(origSize)}</div></div>
          <div class="stat-item"><div class="label">Compressed</div><div class="value">${fmtBytes(newSize)}</div></div>
          <div class="stat-item"><div class="label">Saved</div><div class="value" style="color:${saved > 0 ? 'var(--success)' : 'var(--text-3)'}">${saved > 0 ? saved + '%' : '—'}</div></div>
        </div>
        ${saved > 0 ? '' : `<div class="hint-note" style="margin-top:12px">The result is <b>not smaller</b> than your original, so there's nothing to gain here. This usually happens with text-only PDFs. Try a lower quality or resolution, or keep the original.</div>`}
        <div class="actions"><button id="pcpDl" class="btn ${saved > 0 ? 'btn-primary' : 'btn-outline'}">${icon('download', 16)} Download ${saved > 0 ? 'compressed PDF' : 'anyway'}</button></div>`;
      root.querySelector('#pcpDl').addEventListener('click', () => {
        download(new Blob([bytes], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_compressed.pdf');
        analytics.trackToolDownload(toolId);
      });
      analytics.trackToolComplete(toolId);
      toast(saved > 0 ? 'Compressed: saved ' + saved + '%' : 'Result is larger than the original', saved > 0 ? 'success' : 'info');
    } catch (e) {
      console.error(e); analytics.trackError(toolId, e); toast('Compression failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('archive', 16) + ' Compress';
  });
}

/* ============================================================
   PDF → Image
   ============================================================ */
function renderPdfToImages(root, toolId) {
  let pdfFile = null;
  let results = [];
  root.innerHTML = `
    <div class="panel">
      <div id="ptDrop"></div>
      <div class="field-group">
        <div class="field"><label>Format</label><select id="ptFmt"><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option></select></div>
        <div class="field"><label>Quality <span id="ptQVal">92%</span></label><input type="range" id="ptQ" min="10" max="100" value="92"/></div>
        <button id="ptGo" class="btn btn-primary" disabled>${icon('image', 16)} Convert pages</button>
        <button id="ptZip" class="btn btn-outline hidden" disabled>${icon('archive', 16)} ZIP</button>
      </div>
      <div id="ptGrid" class="thumb-grid"></div>
    </div>`;
  root.querySelector('#ptQ').addEventListener('input', (e) => root.querySelector('#ptQVal').textContent = e.target.value + '%');
  root.querySelector('#ptDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF', hint: 'Each page becomes an image',
    onFiles: ([f]) => { pdfFile = f; root.querySelector('#ptGo').disabled = false; },
  }));
  root.querySelector('#ptGo').addEventListener('click', async () => {
    if (!pdfFile) return;
    const btn = root.querySelector('#ptGo');
    btn.disabled = true;
    btn.textContent = 'Rendering…';
    analytics.trackToolStart(toolId);
    try {
      const pdfjsLib = await loadPdfjs();
      const doc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(pdfFile) }).promise;
      const fmt = root.querySelector('#ptFmt').value;
      const q = +root.querySelector('#ptQ').value / 100;
      results = [];
      const grid = root.querySelector('#ptGrid');
      grid.innerHTML = '';
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 2 });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        const blob = await new Promise((r) => c.toBlob(r, fmt, fmt === 'image/png' ? undefined : q));
        const ext = fmt === 'image/png' ? 'png' : 'jpg';
        results.push({ name: `page-${String(i).padStart(3, '0')}.${ext}`, blob });
        const url = URL.createObjectURL(blob);
        grid.innerHTML += `<div class="thumb"><img src="${url}"/><div class="done">${i}</div></div>`;
      }
      root.querySelector('#ptZip').classList.remove('hidden');
      root.querySelector('#ptZip').disabled = false;
      analytics.trackToolComplete(toolId);
      toast(doc.numPages + ' pages rendered', 'success');
    } catch (e) {
      console.error(e); analytics.trackError(toolId, e); toast('Conversion failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('image', 16) + ' Convert pages';
  });
  root.querySelector('#ptZip').addEventListener('click', async () => {
    const { default: JSZip } = await loadJSZip();
    const zip = new JSZip();
    results.forEach((r) => zip.file(r.name, r.blob));
    const blob = await zip.generateAsync({ type: 'blob' });
    download(blob, 'pdf-pages.zip');
    analytics.trackToolDownload(toolId);
  });
}

/* ============================================================
   PDF → Word
   ============================================================ */
function renderPdfToWord(root, toolId) {
  let pdfFile = null;
  root.innerHTML = `
    <div class="panel">
      <div class="hint-note"><b>Limited quality:</b> Extracts text only. Does <b>not</b> preserve images, tables, or complex layouts.</div>
      <div id="pwDrop"></div>
      <div class="actions"><button id="pwGo" class="btn btn-primary" disabled>${icon('download', 16)} Extract to .docx</button></div>
    </div>`;
  root.querySelector('#pwDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF', hint: 'Text content will be extracted',
    onFiles: ([f]) => { pdfFile = f; root.querySelector('#pwGo').disabled = false; },
  }));
  root.querySelector('#pwGo').addEventListener('click', async () => {
    if (!pdfFile) return;
    const btn = root.querySelector('#pwGo');
    btn.disabled = true;
    btn.textContent = 'Extracting…';
    analytics.trackToolStart(toolId);
    try {
      const pdfjsLib = await loadPdfjs();
      const doc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(pdfFile) }).promise;
      let fullText = '';
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        fullText += content.items.map((it) => it.str).join('') + '\n\n';
      }
      const { Document, Packer, Paragraph, TextRun } = await import('https://cdn.jsdelivr.net/npm/docx@8.5.0/+esm');
      const paragraphs = fullText.split('\n').map((line) => new Paragraph({ children: [new TextRun(line)] }));
      const docxDoc = new Document({ sections: [{ children: paragraphs }] });
      const blob = await Packer.toBlob(docxDoc);
      download(blob, pdfFile.name.replace(/\.pdf$/i, '') + '.docx');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('Extracted to .docx', 'success');
    } catch (e) {
      console.error(e); analytics.trackError(toolId, e); toast('Failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('download', 16) + ' Extract to .docx';
  });
}

/* ============================================================
   PDF Compare
   ============================================================ */
function renderPdfCompare(root, toolId) {
  let pdfA = null, pdfB = null;
  root.innerHTML = `
    <div class="panel">
      <div class="dual-drop">
        <div><label class="drop-label">PDF A</label><div id="pcA"></div></div>
        <div><label class="drop-label">PDF B</label><div id="pcB"></div></div>
      </div>
      <div class="actions"><button id="pcGo" class="btn btn-primary" disabled>${icon('eye', 16)} Compare</button></div>
      <div id="pcResults" class="compare-results hidden"></div>
    </div>`;
  root.querySelector('#pcA').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop PDF A', hint: 'Reference document',
    onFiles: ([f]) => { pdfA = f; updateBtn(); },
  }));
  root.querySelector('#pcB').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop PDF B', hint: 'Document to compare',
    onFiles: ([f]) => { pdfB = f; updateBtn(); },
  }));
  function updateBtn() { root.querySelector('#pcGo').disabled = !(pdfA && pdfB); }
  root.querySelector('#pcGo').addEventListener('click', async () => {
    if (!pdfA || !pdfB) return;
    const btn = root.querySelector('#pcGo');
    btn.disabled = true;
    btn.textContent = 'Comparing…';
    analytics.trackToolStart(toolId);
    try {
      const pdfjsLib = await loadPdfjs();
      const [bufA, bufB] = await Promise.all([readAsArrayBuffer(pdfA), readAsArrayBuffer(pdfB)]);
      const [docA, docB] = await Promise.all([
        pdfjsLib.getDocument({ data: bufA }).promise,
        pdfjsLib.getDocument({ data: bufB }).promise,
      ]);
      const maxPages = Math.max(docA.numPages, docB.numPages);
      const box = root.querySelector('#pcResults');
      box.classList.remove('hidden');
      box.innerHTML = `<p class="muted" style="margin-bottom:16px">A: ${docA.numPages} pages · B: ${docB.numPages} pages</p><div id="pcGrid" class="compare-grid"></div>`;
      const grid = box.querySelector('#pcGrid');
      for (let i = 1; i <= maxPages; i++) {
        const pageA = i <= docA.numPages ? await docA.getPage(i) : null;
        const pageB = i <= docB.numPages ? await docB.getPage(i) : null;
        const viewport = (pageA || pageB).getViewport({ scale: 0.6 });
        const cA = pageA ? await renderPageToCanvas(pageA, viewport) : null;
        const cB = pageB ? await renderPageToCanvas(pageB, viewport) : null;
        const diffPct = (cA && cB) ? pixelDiffPercent(cA, cB) : (cA || cB ? 100 : 0);
        const wrap = document.createElement('div');
        wrap.className = 'compare-row';
        wrap.innerHTML = `
          <div class="compare-row-header">
            <span>Page ${i}</span>
            <span class="diff-badge ${diffPct > 5 ? 'diff-high' : diffPct > 0.5 ? 'diff-mid' : 'diff-low'}">${diffPct.toFixed(1)}% different</span>
          </div>
          <div class="compare-row-body">
            <div class="cmp-col"><div class="cmp-label">A</div>${cA ? `<img src="${cA.toDataURL()}"/>` : '<div class="missing">—</div>'}</div>
            <div class="cmp-col"><div class="cmp-label">B</div>${cB ? `<img src="${cB.toDataURL()}"/>` : '<div class="missing">—</div>'}</div>
          </div>`;
        grid.appendChild(wrap);
      }
      analytics.trackToolComplete(toolId);
      toast('Comparison ready', 'success');
    } catch (err) {
      console.error(err); analytics.trackError(toolId, err); toast('Compare failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('eye', 16) + ' Compare';
  });
}

async function renderPageToCanvas(page, viewport) {
  const c = document.createElement('canvas');
  c.width = viewport.width; c.height = viewport.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport }).promise;
  return c;
}

function pixelDiffPercent(cA, cB) {
  if (cA.width !== cB.width || cA.height !== cB.height) {
    const tmp = document.createElement('canvas');
    tmp.width = cA.width; tmp.height = cA.height;
    tmp.getContext('2d').drawImage(cB, 0, 0, cA.width, cA.height);
    cB = tmp;
  }
  const a = cA.getContext('2d').getImageData(0, 0, cA.width, cA.height).data;
  const b = cB.getContext('2d').getImageData(0, 0, cB.width, cB.height).data;
  let diff = 0;
  const total = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (d > 30) diff++;
  }
  return (diff / total) * 100;
}

/* ============================================================
   PDF Password Protect
   ============================================================ */
function renderPdfPassword(root, toolId) {
  let pdfFile = null;
  root.innerHTML = `
    <div class="panel">
      <div id="ppDrop"></div>
      <div class="format-note">Uses AES encryption. Some very old PDF viewers may not open the result.</div>
      <div class="field-group">
        <div class="field"><label>User password</label><input type="password" id="ppUser" autocomplete="new-password"/></div>
        <div class="field"><label>Owner password (optional)</label><input type="password" id="ppOwner" autocomplete="new-password"/></div>
      </div>
      <div class="field-group">
        <label class="checkbox-row"><input type="checkbox" id="ppAllowPrint" checked/> Allow printing</label>
        <label class="checkbox-row"><input type="checkbox" id="ppAllowCopy"/> Allow copying text</label>
      </div>
      <div class="actions"><button id="ppGo" class="btn btn-primary" disabled>${icon('lock', 16)} Encrypt PDF</button></div>
    </div>`;
  root.querySelector('#ppDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF to protect', hint: 'Add a password before sharing',
    onFiles: ([f]) => { pdfFile = f; root.querySelector('#ppGo').disabled = false; },
  }));
  root.querySelector('#ppGo').addEventListener('click', async () => {
    if (!pdfFile) return;
    const userPwd = root.querySelector('#ppUser').value;
    if (!userPwd) return toast('Enter a user password', 'error');
    const ownerPwd = root.querySelector('#ppOwner').value || userPwd;
    const btn = root.querySelector('#ppGo');
    btn.disabled = true;
    btn.textContent = 'Encrypting…';
    analytics.trackToolStart(toolId);
    try {
      const mod = await loadPdfLibEnc();
      const PDFDocument = mod.PDFDocument || (mod.default && mod.default.PDFDocument);
      const buf = await readAsArrayBuffer(pdfFile);
      const pdf = await PDFDocument.load(buf);
      // encrypt() must be called before save(); passing passwords to save() does nothing.
      pdf.encrypt({
        userPassword: userPwd,
        ownerPassword: ownerPwd,
        permissions: {
          printing: root.querySelector('#ppAllowPrint').checked ? 'highResolution' : false,
          copying: root.querySelector('#ppAllowCopy').checked,
          modifying: false,
          annotating: false,
        },
      });
      const bytes = await pdf.save();
      download(new Blob([bytes], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_protected.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('Encrypted PDF saved', 'success');
    } catch (err) {
      console.error(err); analytics.trackError(toolId, err);
      toast(/encrypted/i.test(err.message) ? 'This PDF is already password-protected. Unlock it first.' : 'Encryption failed', 'error', 6000);
    }
    btn.disabled = false;
    btn.innerHTML = icon('lock', 16) + ' Encrypt PDF';
  });
}

/* ============================================================
   PDF Unlock
   ============================================================ */
function renderPdfUnlock(root, toolId) {
  let pdfFile = null;
  root.innerHTML = `
    <div class="panel">
      <div class="hint-note">Removes password protection from a PDF. You must know the current password.</div>
      <div id="puDrop"></div>
      <div class="field-group">
        <div class="field"><label>Current password</label><input type="password" id="puPwd" autocomplete="current-password"/></div>
        <button id="puGo" class="btn btn-primary" disabled>${icon('lock', 16)} Remove password</button>
      </div>
    </div>`;
  root.querySelector('#puDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a protected PDF', hint: 'Enter its password to unlock',
    onFiles: ([f]) => { pdfFile = f; root.querySelector('#puGo').disabled = false; },
  }));
  root.querySelector('#puGo').addEventListener('click', async () => {
    if (!pdfFile) return;
    const pwd = root.querySelector('#puPwd').value;
    const btn = root.querySelector('#puGo');
    btn.disabled = true;
    analytics.trackToolStart(toolId);
    try {
      // @cantoo/pdf-lib can decrypt; plain pdf-lib silently ignores the password.
      const mod = await loadPdfLibEnc();
      const PDFDocument = mod.PDFDocument || (mod.default && mod.default.PDFDocument);
      const buf = await readAsArrayBuffer(pdfFile);
      let src;
      try {
        src = await PDFDocument.load(buf, { password: pwd });
      } catch (e) {
        if (/password incorrect/i.test(e.message)) throw new Error('Wrong password.');
        if (/is encrypted|needs password/i.test(e.message)) throw new Error('This PDF needs a password. Enter it above.');
        throw e;
      }
      if (!src.isEncrypted && !pwd) toast('This PDF has no password. Saved a copy anyway.', 'info');
      // Copy pages into a fresh document so no encryption dictionary carries over.
      const out = await PDFDocument.create();
      (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
      const bytes = await out.save();
      download(new Blob([bytes], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_unlocked.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('Password removed', 'success');
    } catch (e) {
      console.error(e); analytics.trackError(toolId, e);
      toast(e.message.length < 80 ? e.message : 'Could not unlock this PDF (unsupported encryption).', 'error', 6000);
    }
    btn.disabled = false;
  });
}

/* ============================================================
   Shared: render a PDF page into a stack with a positioned overlay.
   Positions on the overlay are stored as fractions of the page (0–1),
   so they stay correct however the preview is scaled on screen.
   ============================================================ */
async function renderPageWithOverlay(pdfjsDoc, n, stack) {
  const page = await pdfjsDoc.getPage(n);
  const vp = page.getViewport({ scale: 1.4 });
  const c = document.createElement('canvas');
  c.width = vp.width; c.height = vp.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  stack.innerHTML = '';
  stack.appendChild(c);
  const overlay = document.createElement('div');
  overlay.className = 'redact-overlay';
  stack.appendChild(overlay);
  return overlay;
}

function fracPoint(overlay, e) {
  const r = overlay.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
    y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
  };
}

function placeFrac(el, b) {
  Object.assign(el.style, {
    left: b.x * 100 + '%', top: b.y * 100 + '%',
    width: b.w * 100 + '%', height: b.h != null ? b.h * 100 + '%' : 'auto',
  });
}

/* ============================================================
   PDF Redact
   ============================================================ */
function renderPdfRedact(root, toolId) {
  let pdfjsDoc = null, pdfFile = null, currentPage = 1;
  let redactionsByPage = {};
  root.innerHTML = `
    <div class="panel">
      <div id="prDrop"></div>
      <div id="prWorkspace" class="hidden">
        <div class="format-note"><b>Note:</b> Pages are flattened to images on export, so redacted content is permanently removed (text is no longer selectable).</div>
        <div class="redact-toolbar">
          <button id="prPrev" class="btn btn-outline btn-sm" aria-label="Previous page">←</button>
          <span id="prPageLabel" class="muted">Page 1 / 1</span>
          <button id="prNext" class="btn btn-outline btn-sm" aria-label="Next page">→</button>
          <button id="prUndo" class="btn btn-outline btn-sm">Undo</button>
          <button id="prClearBoxes" class="btn btn-outline btn-sm">Clear page</button>
          <span id="prCount" class="muted"></span>
          <button id="prGo" class="btn btn-primary btn-sm">${icon('download', 14)} Export redacted PDF</button>
        </div>
        <div class="redact-canvas-wrap"><div id="prCanvasStack" class="redact-canvas-stack"></div></div>
        <p class="crop-hint">Drag over the page to draw a box. Double-click a box to remove it.</p>
      </div>
    </div>`;
  root.querySelector('#prDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF to redact', hint: 'Draw boxes over sensitive information',
    onFiles: ([f]) => load(f),
  }));

  async function load(file) {
    try {
      const pdfjsLib = await loadPdfjs();
      pdfjsDoc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(file) }).promise;
      pdfFile = file;
      redactionsByPage = {};
      root.querySelector('#prWorkspace').classList.remove('hidden');
      analytics.trackToolStart(toolId);
      await renderPage(1);
    } catch (err) {
      console.error(err);
      toast(err && err.name === 'PasswordException' ? 'This PDF is password-protected. Unlock it first.' : 'Could not open ' + file.name, 'error', 6000);
    }
  }

  function updateCount() {
    const total = Object.values(redactionsByPage).reduce((n, a) => n + a.length, 0);
    root.querySelector('#prCount').textContent = total ? total + ' box' + (total === 1 ? '' : 'es') : '';
  }

  async function renderPage(n) {
    currentPage = n;
    root.querySelector('#prPageLabel').textContent = 'Page ' + n + ' / ' + pdfjsDoc.numPages;
    const overlay = await renderPageWithOverlay(pdfjsDoc, n, root.querySelector('#prCanvasStack'));
    const boxes = (redactionsByPage[n] = redactionsByPage[n] || []);

    const addBoxEl = (b) => {
      const el = document.createElement('div');
      el.className = 'redact-box';
      placeFrac(el, b);
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('dblclick', () => {
        const i = boxes.indexOf(b);
        if (i >= 0) boxes.splice(i, 1);
        el.remove();
        updateCount();
      });
      overlay.appendChild(el);
    };
    boxes.forEach(addBoxEl);
    updateCount();

    let start = null, live = null;
    overlay.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      overlay.setPointerCapture(e.pointerId);
      start = fracPoint(overlay, e);
      live = document.createElement('div');
      live.className = 'redact-box live';
      overlay.appendChild(live);
    });
    overlay.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = fracPoint(overlay, e);
      placeFrac(live, { x: Math.min(p.x, start.x), y: Math.min(p.y, start.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) });
    });
    const finish = (e) => {
      if (!start) return;
      const p = fracPoint(overlay, e);
      const b = { x: Math.min(p.x, start.x), y: Math.min(p.y, start.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      live.remove();
      start = null; live = null;
      const r = overlay.getBoundingClientRect();
      if (b.w * r.width < 4 || b.h * r.height < 4) return;
      boxes.push(b);
      addBoxEl(b);
      updateCount();
    };
    overlay.addEventListener('pointerup', finish);
    overlay.addEventListener('pointercancel', () => { if (live) live.remove(); start = null; live = null; });
  }

  root.querySelector('#prPrev').addEventListener('click', () => { if (pdfjsDoc && currentPage > 1) renderPage(currentPage - 1); });
  root.querySelector('#prNext').addEventListener('click', () => { if (pdfjsDoc && currentPage < pdfjsDoc.numPages) renderPage(currentPage + 1); });
  root.querySelector('#prUndo').addEventListener('click', () => {
    const arr = redactionsByPage[currentPage];
    if (arr && arr.length) { arr.pop(); renderPage(currentPage); }
  });
  root.querySelector('#prClearBoxes').addEventListener('click', () => { redactionsByPage[currentPage] = []; renderPage(currentPage); });
  root.querySelector('#prGo').addEventListener('click', async () => {
    if (!pdfjsDoc) return;
    const total = Object.values(redactionsByPage).reduce((n, a) => n + a.length, 0);
    if (!total && !confirm('No redaction boxes drawn. Export a flattened copy anyway?')) return;
    const btn = root.querySelector('#prGo');
    btn.disabled = true;
    btn.textContent = 'Exporting…';
    try {
      const { PDFDocument } = await loadPdfLib();
      const out = await PDFDocument.create();
      for (let i = 1; i <= pdfjsDoc.numPages; i++) {
        const page = await pdfjsDoc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 2 });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        const ctx = c.getContext('2d');
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        ctx.fillStyle = '#000';
        (redactionsByPage[i] || []).forEach((b) => ctx.fillRect(b.x * c.width, b.y * c.height, b.w * c.width, b.h * c.height));
        const img = await out.embedJpg(c.toDataURL('image/jpeg', 0.92));
        // Keep the original page size in points; the image is just higher resolution.
        const p = out.addPage([base.width, base.height]);
        p.drawImage(img, { x: 0, y: 0, width: base.width, height: base.height });
      }
      const bytes = await out.save();
      download(new Blob([bytes], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_redacted.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('Redacted PDF exported', 'success');
    } catch (err) {
      console.error(err); analytics.trackError(toolId, err); toast('Export failed', 'error');
    }
    btn.disabled = false;
    btn.innerHTML = icon('download', 14) + ' Export redacted PDF';
  });
}

/* ============================================================
   PDF Sign
   ============================================================ */
function renderPdfSign(root, toolId) {
  let pdfFile = null, pdfjsDoc = null, sigDataURL = null, sigAspect = 3, currentPage = 1;
  let sigByPage = {};
  root.innerHTML = `
    <div class="panel">
      <div id="psgDrop"></div>
      <div id="psgWorkspace" class="hidden">
        <div class="sig-source">
          <p class="muted">Draw your signature below, or upload an image (a transparent PNG looks best).</p>
          <canvas id="sigPad" width="600" height="180" style="background:#fff;touch-action:none"></canvas>
          <div class="sig-actions">
            <button id="sigClear" class="btn btn-outline btn-sm">Clear</button>
            <label class="btn btn-outline btn-sm" style="cursor:pointer">
              ${icon('upload', 14)} Upload image
              <input type="file" id="sigUpload" accept="image/*" class="hidden"/>
            </label>
          </div>
        </div>
        <div class="redact-toolbar">
          <button id="psgPrev" class="btn btn-outline btn-sm" aria-label="Previous page">←</button>
          <span id="psgPageLabel" class="muted">Page 1 / 1</span>
          <button id="psgNext" class="btn btn-outline btn-sm" aria-label="Next page">→</button>
          <button id="psgPlace" class="btn btn-outline btn-sm">Place on this page</button>
          <button id="psgRemove" class="btn btn-outline btn-sm">Remove from page</button>
          <label class="muted" style="display:flex;align-items:center;gap:6px">Size <input type="range" id="psgSize" min="10" max="70" value="30"/></label>
          <button id="psgGo" class="btn btn-primary btn-sm">${icon('download', 14)} Export signed PDF</button>
        </div>
        <div class="redact-canvas-wrap"><div id="psgCanvasStack" class="redact-canvas-stack"></div></div>
        <p class="crop-hint">Drag the signature to position it.</p>
      </div>
    </div>`;
  root.querySelector('#psgDrop').appendChild(makeDropZone({
    accept: '.pdf,application/pdf', multiple: false,
    title: 'Drop a PDF to sign', hint: 'Draw a signature and place it on any page',
    onFiles: ([f]) => load(f),
  }));

  // ---- Signature pad (transparent background, pointer events for mouse/touch/pen) ----
  const pad = root.querySelector('#sigPad');
  const padCtx = pad.getContext('2d');
  let drawing = false, hasInk = false;
  const pos = (e) => {
    const r = pad.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (pad.width / r.width), y: (e.clientY - r.top) * (pad.height / r.height) };
  };
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    drawing = true;
    const p = pos(e);
    padCtx.lineWidth = 3; padCtx.lineCap = 'round'; padCtx.lineJoin = 'round'; padCtx.strokeStyle = '#0f172a';
    padCtx.beginPath(); padCtx.moveTo(p.x, p.y);
  });
  pad.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    padCtx.lineTo(p.x, p.y); padCtx.stroke();
    hasInk = true;
  });
  const endStroke = () => {
    if (!drawing) return;
    drawing = false;
    if (hasInk) { sigDataURL = trimmedSignature(); refreshSig(); }
  };
  pad.addEventListener('pointerup', endStroke);
  pad.addEventListener('pointercancel', endStroke);

  // Crop the drawing to its ink so placement and sizing feel natural.
  function trimmedSignature() {
    const { width: w, height: h } = pad;
    const data = padCtx.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return null;
    const m = 4;
    x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
    const c = document.createElement('canvas');
    c.width = x1 - x0 + 1; c.height = y1 - y0 + 1;
    c.getContext('2d').drawImage(pad, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
    sigAspect = c.width / c.height;
    return c.toDataURL('image/png');
  }

  root.querySelector('#sigClear').addEventListener('click', () => {
    padCtx.clearRect(0, 0, pad.width, pad.height);
    hasInk = false; sigDataURL = null;
    refreshSig();
  });
  root.querySelector('#sigUpload').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      // Re-encode as PNG so JPEG/WebP uploads embed correctly.
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(f); });
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      URL.revokeObjectURL(img.src);
      sigDataURL = c.toDataURL('image/png');
      sigAspect = c.width / c.height;
      refreshSig();
      toast('Signature loaded', 'success');
    } catch { toast('Could not read that image', 'error'); }
  });

  async function load(file) {
    try {
      const pdfjsLib = await loadPdfjs();
      pdfjsDoc = await pdfjsLib.getDocument({ data: await readAsArrayBuffer(file) }).promise;
      pdfFile = file;
      sigByPage = {};
      root.querySelector('#psgWorkspace').classList.remove('hidden');
      analytics.trackToolStart(toolId);
      await renderPage(1);
    } catch (err) {
      console.error(err);
      toast(err && err.name === 'PasswordException' ? 'This PDF is password-protected. Unlock it first.' : 'Could not open ' + file.name, 'error', 6000);
    }
  }

  let overlay = null;
  async function renderPage(n) {
    currentPage = n;
    root.querySelector('#psgPageLabel').textContent = 'Page ' + n + ' / ' + pdfjsDoc.numPages;
    overlay = await renderPageWithOverlay(pdfjsDoc, n, root.querySelector('#psgCanvasStack'));
    overlay.style.cursor = 'default';
    refreshSig();
  }

  function refreshSig() {
    if (!overlay) return;
    overlay.innerHTML = '';
    const sig = sigByPage[currentPage];
    if (sig) root.querySelector('#psgSize').value = Math.round(sig.w * 100);
    if (!sig || !sigDataURL) return;
    const img = document.createElement('img');
    img.src = sigDataURL;
    img.className = 'sig-overlay';
    img.draggable = false;
    img.style.position = 'absolute';
    img.style.touchAction = 'none';
    img.style.cursor = 'move';
    placeFrac(img, sig);
    overlay.appendChild(img);
    let start = null;
    img.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      img.setPointerCapture(e.pointerId);
      start = { p: fracPoint(overlay, e), x: sig.x, y: sig.y };
    });
    img.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = fracPoint(overlay, e);
      const hFrac = img.getBoundingClientRect().height / overlay.getBoundingClientRect().height;
      sig.x = Math.max(0, Math.min(1 - sig.w, start.x + p.x - start.p.x));
      sig.y = Math.max(0, Math.min(1 - hFrac, start.y + p.y - start.p.y));
      placeFrac(img, sig);
    });
    const stop = () => { start = null; };
    img.addEventListener('pointerup', stop);
    img.addEventListener('pointercancel', stop);
  }

  root.querySelector('#psgSize').addEventListener('input', (e) => {
    const sig = sigByPage[currentPage];
    if (!sig) return;
    sig.w = Math.min(+e.target.value / 100, 1 - sig.x);
    refreshSig();
  });
  root.querySelector('#psgPlace').addEventListener('click', () => {
    if (!sigDataURL) return toast('Draw or upload a signature first', 'error');
    sigByPage[currentPage] = { x: 0.55, y: 0.8, w: +root.querySelector('#psgSize').value / 100 };
    refreshSig();
  });
  root.querySelector('#psgRemove').addEventListener('click', () => { delete sigByPage[currentPage]; refreshSig(); });
  root.querySelector('#psgPrev').addEventListener('click', () => { if (pdfjsDoc && currentPage > 1) renderPage(currentPage - 1); });
  root.querySelector('#psgNext').addEventListener('click', () => { if (pdfjsDoc && currentPage < pdfjsDoc.numPages) renderPage(currentPage + 1); });
  root.querySelector('#psgGo').addEventListener('click', async () => {
    if (!pdfjsDoc) return;
    if (!sigDataURL || !Object.keys(sigByPage).length) return toast('Place your signature on at least one page first', 'error');
    const btn = root.querySelector('#psgGo');
    btn.disabled = true;
    btn.textContent = 'Exporting…';
    try {
      const { PDFDocument } = await loadPdfLib();
      const pdf = await PDFDocument.load(await readAsArrayBuffer(pdfFile));
      const sigImg = await pdf.embedPng(await (await fetch(sigDataURL)).arrayBuffer());
      const pages = pdf.getPages();
      for (const [num, sig] of Object.entries(sigByPage)) {
        const page = pages[num - 1];
        if (!page) continue;
        // pdf.js viewports account for page rotation and crop box; use one to map fractions to PDF points.
        const vp = (await pdfjsDoc.getPage(+num)).getViewport({ scale: 1 });
        const w = sig.w * vp.width;
        const h = w / (sigImg.width / sigImg.height);
        const [px, py] = vp.convertToPdfPoint(sig.x * vp.width, sig.y * vp.height + h);
        page.drawImage(sigImg, { x: px, y: py, width: w, height: h });
      }
      const bytes = await pdf.save();
      download(new Blob([bytes], { type: 'application/pdf' }), pdfFile.name.replace(/\.pdf$/i, '') + '_signed.pdf');
      analytics.trackToolComplete(toolId);
      analytics.trackToolDownload(toolId);
      toast('Signed PDF saved', 'success');
    } catch (err) {
      console.error(err); analytics.trackError(toolId, err);
      toast(/encrypted/i.test(err.message) ? 'This PDF is password-protected. Unlock it first.' : 'Signing failed', 'error', 6000);
    }
    btn.disabled = false;
    btn.innerHTML = icon('download', 14) + ' Export signed PDF';
  });
}

export const PDF_TOOLS = {
  'creator':       { name: 'Creator',          render: renderPdfCreator },
  'merge':         { name: 'Merge',            render: renderPdfMerge },
  'split':         { name: 'Split',            render: renderPdfSplit },
  'reorder':       { name: 'Reorder Pages',    render: renderPdfReorder },
  'rotate':        { name: 'Rotate Pages',     render: renderPdfRotate },
  'compress':      { name: 'Compress',         render: renderPdfCompress },
  'pdf-to-image':  { name: 'PDF → Image',      render: renderPdfToImages },
  'pdf-to-word':   { name: 'PDF → Word',       render: renderPdfToWord },
  'compare':       { name: 'Compare',          render: renderPdfCompare },
  'redact':        { name: 'Redact',           render: renderPdfRedact },
  'password':      { name: 'Password Protect', render: renderPdfPassword },
  'unlock':        { name: 'Unlock',           render: renderPdfUnlock },
  'sign':          { name: 'Sign',             render: renderPdfSign },
};