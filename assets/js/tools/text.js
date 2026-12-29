import { analytics } from '../analytics.js';
import { icon, toast, download, escapeHTML, copyText } from '../utils.js';

/* ============================================================
   Word / Character Count
   ============================================================ */
function renderWordCount(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Text</label><textarea id="wcIn" placeholder="Paste or type your text…" style="min-height:200px"></textarea></div>
      <div class="stat-list" id="wcStats" style="margin-top:16px"></div>
    </div>`;

  const update = () => {
    const t = root.querySelector('#wcIn').value;
    const words = t.trim() ? t.trim().split(/\s+/).length : 0;
    const chars = t.length;
    const charsNoSpaces = t.replace(/\s/g, '').length;
    const sentences = (t.match(/[.!?]+(\s|$)/g) || []).length;
    const paragraphs = t.trim() ? t.trim().split(/\n\s*\n/).filter(Boolean).length : 0;
    const readingTime = Math.max(1, Math.ceil(words / 200));
    root.querySelector('#wcStats').innerHTML = [
      ['Words', words], ['Characters', chars], ['No spaces', charsNoSpaces],
      ['Sentences', sentences], ['Paragraphs', paragraphs], ['Read time', readingTime + ' min'],
    ].map(([l, v]) => `<div class="stat-item"><div class="label">${l}</div><div class="value">${v}</div></div>`).join('');
    clearTimeout(tracked);
    if (words) tracked = setTimeout(() => analytics.trackToolComplete(toolId), 2000);
  };
  let tracked = null;
  root.querySelector('#wcIn').addEventListener('input', update);
  update();
}

/* ============================================================
   Case Converter
   ============================================================ */
function renderCaseConverter(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Text</label><textarea id="ccIn" placeholder="Paste text…"></textarea></div>
      <div class="field-group">
        <button class="btn btn-outline btn-sm" data-case="upper">UPPERCASE</button>
        <button class="btn btn-outline btn-sm" data-case="lower">lowercase</button>
        <button class="btn btn-outline btn-sm" data-case="title">Title Case</button>
        <button class="btn btn-outline btn-sm" data-case="sentence">Sentence case</button>
        <button class="btn btn-outline btn-sm" data-case="camel">camelCase</button>
        <button class="btn btn-outline btn-sm" data-case="snake">snake_case</button>
        <button class="btn btn-outline btn-sm" data-case="kebab">kebab-case</button>
      </div>
      <div class="actions">
        <button id="ccCopy" class="btn btn-primary">Copy result</button>
      </div>
    </div>`;

  root.querySelectorAll('[data-case]').forEach((b) => b.addEventListener('click', () => {
    const t = root.querySelector('#ccIn').value;
    const c = b.dataset.case;
    let out = t;
    if (c === 'upper') out = t.toUpperCase();
    else if (c === 'lower') out = t.toLowerCase();
    else if (c === 'title') out = t.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
    else if (c === 'sentence') out = t.toLowerCase().replace(/(^\s*\w|[.!?]\s+\w)/g, (m) => m.toUpperCase());
    else if (c === 'camel') out = t.toLowerCase().replace(/[^a-z0-9]+(.)/g, (_, ch) => ch.toUpperCase()).replace(/^[A-Z]/, (ch) => ch.toLowerCase());
    else if (c === 'snake') out = t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    else if (c === 'kebab') out = t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    root.querySelector('#ccIn').value = out;
    analytics.trackToolComplete(toolId);
  }));

  root.querySelector('#ccCopy').addEventListener('click', () => {
    copyText(root.querySelector('#ccIn').value, 'Copied');
  });
}

/* ============================================================
   Line Cleaner (dedupe / sort / trim / reverse / etc)
   ============================================================ */
function renderTextCleaner(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Text</label><textarea id="tcIn" placeholder="Paste text…" style="min-height:200px"></textarea></div>
      <div class="field-group">
        <button class="btn btn-outline btn-sm" data-op="dedupe">Remove duplicate lines</button>
        <button class="btn btn-outline btn-sm" data-op="spaces">Remove extra spaces</button>
        <button class="btn btn-outline btn-sm" data-op="blank">Remove blank lines</button>
        <button class="btn btn-outline btn-sm" data-op="trim">Trim each line</button>
        <button class="btn btn-outline btn-sm" data-op="sort">Sort A→Z</button>
        <button class="btn btn-outline btn-sm" data-op="rsort">Sort Z→A</button>
        <button class="btn btn-outline btn-sm" data-op="reverse">Reverse line order</button>
        <button class="btn btn-outline btn-sm" data-op="number">Number lines</button>
      </div>
      <div class="actions">
        <button id="tcCopy" class="btn btn-primary">Copy result</button>
      </div>
    </div>`;

  root.querySelectorAll('[data-op]').forEach((b) => b.addEventListener('click', () => {
    const lines = root.querySelector('#tcIn').value.split(/\r?\n/);
    let out = lines;
    const op = b.dataset.op;
    if (op === 'dedupe') out = [...new Set(lines)];
    else if (op === 'spaces') out = [lines.join('\n').replace(/[ \t]+/g, ' ').replace(/ +\n/g, '\n')].join('').split('\n');
    else if (op === 'blank') out = lines.filter((l) => l.trim());
    else if (op === 'trim') out = lines.map((l) => l.trim());
    else if (op === 'sort') out = [...lines].sort((a, b) => a.localeCompare(b));
    else if (op === 'rsort') out = [...lines].sort((a, b) => b.localeCompare(a));
    else if (op === 'reverse') out = [...lines].reverse();
    else if (op === 'number') out = lines.map((l, i) => `${i + 1}. ${l}`);
    root.querySelector('#tcIn').value = out.join('\n');
    analytics.trackToolComplete(toolId);
  }));

  root.querySelector('#tcCopy').addEventListener('click', () => {
    copyText(root.querySelector('#tcIn').value, 'Copied');
  });
}

/* ============================================================
   Find & Replace
   ============================================================ */
function renderFindReplace(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Text</label><textarea id="frIn" placeholder="Paste text…"></textarea></div>
      <div class="tool-row">
        <div class="field-row"><label>Find</label><input type="text" id="frFind"/></div>
        <div class="field-row"><label>Replace with</label><input type="text" id="frRep"/></div>
        <div class="field-row"><label>&nbsp;</label><label class="checkbox-row"><input type="checkbox" id="frRegex"/> Regex</label></div>
        <div class="field-row"><label>&nbsp;</label><label class="checkbox-row"><input type="checkbox" id="frCase"/> Case sensitive</label></div>
      </div>
      <div class="actions">
        <button id="frGo" class="btn btn-primary">Replace all</button>
        <button id="frCopy" class="btn btn-outline">Copy result</button>
      </div>
    </div>`;

  root.querySelector('#frGo').addEventListener('click', () => {
    const t = root.querySelector('#frIn').value;
    const find = root.querySelector('#frFind').value;
    const rep = root.querySelector('#frRep').value;
    const regex = root.querySelector('#frRegex').checked;
    const cs = root.querySelector('#frCase').checked;
    if (!find) return;
    try {
      const flags = cs ? 'g' : 'gi';
      const pattern = regex ? new RegExp(find, flags) : new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
      root.querySelector('#frIn').value = t.replace(pattern, rep);
      analytics.trackToolComplete(toolId);
      toast('Replaced');
    } catch (e) { toast('Invalid regex', 'error'); }
  });

  root.querySelector('#frCopy').addEventListener('click', () => {
    copyText(root.querySelector('#frIn').value, 'Copied');
  });
}

/* ============================================================
   Text → PDF
   ============================================================ */
function renderTextToPdf(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Text</label><textarea id="tpIn" placeholder="Enter text to convert to PDF…" style="min-height:220px"></textarea></div>
      <div class="tool-row">
        <div class="field-row"><label>Font size (pt)</label><input type="number" id="tpSize" value="11" min="8" max="24"/></div>
        <div class="field-row"><label>Title (optional)</label><input type="text" id="tpTitle"/></div>
      </div>
      <div class="format-note" style="margin-top:10px">Uses the built-in Helvetica font, which covers Latin characters. Emoji, CJK and other scripts may not render.</div>
      <div class="actions">
        <button id="tpGo" class="btn btn-primary">${icon('file', 16)} Generate PDF</button>
      </div>
    </div>`;

  root.querySelector('#tpGo').addEventListener('click', async () => {
    const text = root.querySelector('#tpIn').value;
    if (!text.trim()) return toast('Enter some text', 'error');
    const { jsPDF } = await import('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/+esm');
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const size = +root.querySelector('#tpSize').value;
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const margin = 50;
    let y = margin;
    const title = root.querySelector('#tpTitle').value.trim();
    if (title) {
      doc.setFontSize(size + 6);
      doc.setFont(undefined, 'bold');
      doc.text(title, margin, y);
      y += size + 14;
      doc.setFontSize(size);
      doc.setFont(undefined, 'normal');
    }
    doc.setFontSize(size);
    doc.setFont(undefined, 'normal');
    const lines = doc.splitTextToSize(text, pw - margin * 2);
    lines.forEach((line) => {
      if (y > ph - margin) { doc.addPage(); y = margin; }
      doc.text(line, margin, y);
      y += size * 1.4;
    });
    download(doc.output('blob'), (title || 'text').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) + '.pdf');
    analytics.trackToolComplete(toolId);
    analytics.trackToolDownload(toolId);
    toast('PDF saved', 'success');
  });
}

/* ============================================================
   JSON Formatter / Validator
   ============================================================ */
function renderJsonFormatter(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>JSON</label><textarea id="jfIn" placeholder='{"hello": "world"}' style="min-height:220px"></textarea></div>
      <div class="field-group">
        <button id="jfFormat" class="btn btn-primary">Format (2 spaces)</button>
        <button id="jfMinify" class="btn btn-outline">Minify</button>
        <button id="jfValidate" class="btn btn-outline">Validate</button>
        <button id="jfCopy" class="btn btn-outline">Copy</button>
      </div>
      <div id="jfStatus" class="hidden" style="margin-top:12px"></div>
    </div>`;

  const status = root.querySelector('#jfStatus');
  const setStatus = (msg, ok) => {
    status.classList.remove('hidden');
    status.className = 'hint-note';
    status.style.borderLeftColor = ok ? 'var(--success)' : 'var(--danger)';
    status.style.background = ok ? '#dcfce7' : '#fee2e2';
    status.style.color = ok ? '#166534' : '#7f1d1d';
    status.textContent = msg;
  };

  root.querySelector('#jfFormat').addEventListener('click', () => {
    try {
      root.querySelector('#jfIn').value = JSON.stringify(JSON.parse(root.querySelector('#jfIn').value), null, 2);
      setStatus('✓ Valid JSON — formatted', true);
      analytics.trackToolComplete(toolId);
    } catch (e) { setStatus('✗ ' + e.message, false); }
  });
  root.querySelector('#jfMinify').addEventListener('click', () => {
    try {
      root.querySelector('#jfIn').value = JSON.stringify(JSON.parse(root.querySelector('#jfIn').value));
      setStatus('✓ Valid JSON — minified', true);
    } catch (e) { setStatus('✗ ' + e.message, false); }
  });
  root.querySelector('#jfValidate').addEventListener('click', () => {
    try { JSON.parse(root.querySelector('#jfIn').value); setStatus('✓ Valid JSON', true); }
    catch (e) { setStatus('✗ ' + e.message, false); }
  });
  root.querySelector('#jfCopy').addEventListener('click', () => {
    copyText(root.querySelector('#jfIn').value, 'Copied');
  });
}

/* ============================================================
   JSON ↔ CSV
   ============================================================ */

// RFC 4180: quoted fields may contain commas, doubled quotes and line breaks.
export function parseCsv(text, delim = ',') {
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"' && cur === '') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (q) throw new Error('Unclosed quote in CSV');
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

function detectDelimiter(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length]);
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

export function jsonToCsv(arr) {
  if (!Array.isArray(arr)) arr = [arr];
  if (!arr.length) throw new Error('The JSON array is empty');
  const keys = [...new Set(arr.flatMap((o) => (o && typeof o === 'object' ? Object.keys(o) : ['value'])))];
  const cell = (v) => {
    if (v == null) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [keys.map(cell).join(','), ...arr.map((o) => keys.map((k) => cell(o && typeof o === 'object' ? o[k] : o)).join(','))].join('\n');
}

export function csvToJson(text, { typed = true } = {}) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''), detectDelimiter(text));
  if (!rows.length) throw new Error('No rows found');
  const headers = rows[0].map((h, i) => h.trim() || 'column' + (i + 1));
  const conv = (v) => {
    if (!typed) return v;
    if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(v)) return Number(v);
    if (v === 'true' || v === 'false') return v === 'true';
    return v;
  };
  return rows.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, conv(r[i] ?? '')])));
}

function renderJsonCsv(root, toolId) {
  let lastKind = null;
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Input (JSON array of objects, or CSV)</label><textarea id="jcIn" placeholder='[{"name":"Alice","age":30}]' style="min-height:200px"></textarea></div>
      <div class="field-group">
        <button id="jcToCsv" class="btn btn-primary">JSON → CSV</button>
        <button id="jcToJson" class="btn btn-primary">CSV → JSON</button>
        <label class="checkbox-row"><input type="checkbox" id="jcTyped" checked/> Detect numbers &amp; booleans</label>
        <button id="jcCopy" class="btn btn-outline">Copy result</button>
        <button id="jcDownload" class="btn btn-outline">Download</button>
      </div>
      <div class="field-row"><label>Result <span id="jcInfo" class="muted"></span></label><div class="result-box" id="jcOut"></div></div>
    </div>`;
  const out = root.querySelector('#jcOut');
  const info = root.querySelector('#jcInfo');

  root.querySelector('#jcToCsv').addEventListener('click', () => {
    try {
      const data = JSON.parse(root.querySelector('#jcIn').value);
      out.textContent = jsonToCsv(data);
      info.textContent = `· ${Array.isArray(data) ? data.length : 1} row(s)`;
      lastKind = 'csv';
      analytics.trackToolComplete(toolId);
    } catch (e) { toast('Invalid JSON: ' + e.message, 'error', 5000); }
  });

  root.querySelector('#jcToJson').addEventListener('click', () => {
    try {
      const json = csvToJson(root.querySelector('#jcIn').value, { typed: root.querySelector('#jcTyped').checked });
      out.textContent = JSON.stringify(json, null, 2);
      info.textContent = `· ${json.length} row(s)`;
      lastKind = 'json';
      analytics.trackToolComplete(toolId);
    } catch (e) { toast('CSV parse failed: ' + e.message, 'error', 5000); }
  });

  root.querySelector('#jcCopy').addEventListener('click', () => copyText(out.textContent, 'Copied'));
  root.querySelector('#jcDownload').addEventListener('click', () => {
    const t = out.textContent;
    if (!t) return toast('Convert something first', 'error');
    const isCsv = lastKind === 'csv';
    download(new Blob([t], { type: isCsv ? 'text/csv' : 'application/json' }), isCsv ? 'converted.csv' : 'converted.json');
    analytics.trackToolDownload(toolId);
  });
}

/* ============================================================
   Markdown ↔ HTML (marked + DOMPurify + Turndown, lazy-loaded)
   ============================================================ */
const loadMarked = () => import('https://cdn.jsdelivr.net/npm/marked@12.0.2/+esm').then((m) => m.marked);
const loadPurify = () => import('https://cdn.jsdelivr.net/npm/dompurify@3.1.6/+esm').then((m) => m.default);
const loadTurndown = () => import('https://cdn.jsdelivr.net/npm/turndown@7.2.0/+esm').then((m) => m.default);

function renderMarkdownHtml(root, toolId) {
  root.innerHTML = `
    <div class="panel">
      <div class="field-row"><label>Input</label><textarea id="mhIn" placeholder="# Hello&#10;&#10;**Bold** text" style="min-height:200px"></textarea></div>
      <div class="field-group">
        <button id="mhToHtml" class="btn btn-primary">Markdown → HTML</button>
        <button id="mhToMd" class="btn btn-primary">HTML → Markdown</button>
        <button id="mhCopy" class="btn btn-outline">Copy result</button>
      </div>
      <div class="field-row"><label>Result</label><div class="result-box" id="mhOut"></div></div>
      <div class="field-row" style="margin-top:16px"><label>Rendered preview</label><div class="result-box md-preview" id="mhPreview" style="font-family:var(--font);background:var(--surface);white-space:normal"></div></div>
    </div>`;
  const out = root.querySelector('#mhOut');
  const preview = root.querySelector('#mhPreview');

  root.querySelector('#mhToHtml').addEventListener('click', async () => {
    try {
      const [marked, DOMPurify] = await Promise.all([loadMarked(), loadPurify()]);
      const html = DOMPurify.sanitize(marked.parse(root.querySelector('#mhIn').value, { gfm: true, breaks: false }));
      out.textContent = html;
      preview.innerHTML = html;
      analytics.trackToolComplete(toolId);
    } catch (e) { console.error(e); toast('Could not load the Markdown converter. Check your connection.', 'error'); }
  });

  root.querySelector('#mhToMd').addEventListener('click', async () => {
    try {
      const [TurndownService, DOMPurify] = await Promise.all([loadTurndown(), loadPurify()]);
      const clean = DOMPurify.sanitize(root.querySelector('#mhIn').value);
      const md = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' }).turndown(clean);
      out.textContent = md;
      preview.innerHTML = clean;
      analytics.trackToolComplete(toolId);
    } catch (e) { console.error(e); toast('Could not load the HTML converter. Check your connection.', 'error'); }
  });

  root.querySelector('#mhCopy').addEventListener('click', () => copyText(out.textContent, 'Copied'));
}

/* ============================================================
   Export registry — THIS is what app.js imports
   ============================================================ */
export const TEXT_TOOLS = {
  'word-count':     { name: 'Word Count',      render: renderWordCount },
  'case-converter': { name: 'Case Converter',  render: renderCaseConverter },
  'cleaner':        { name: 'Line Cleaner',    render: renderTextCleaner },
  'find-replace':   { name: 'Find & Replace',  render: renderFindReplace },
  'text-to-pdf':    { name: 'Text → PDF',      render: renderTextToPdf },
  'json-formatter': { name: 'JSON Formatter',  render: renderJsonFormatter },
  'json-csv':       { name: 'JSON ↔ CSV',       render: renderJsonCsv },
  'markdown-html':  { name: 'Markdown ↔ HTML',  render: renderMarkdownHtml },
};