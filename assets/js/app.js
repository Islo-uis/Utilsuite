import { analytics } from './analytics.js';
import { $, $$, icon, escapeHTML } from './utils.js';
import { IMAGE_TOOLS } from './tools/image.js';
import { PDF_TOOLS } from './tools/pdf.js';
import { VIDEO_TOOLS } from './tools/video.js';
import { URL_TOOLS } from './tools/url.js';
import { TEXT_TOOLS } from './tools/text.js';
import { COLOR_TOOLS } from './tools/color.js';
import { CALC_TOOLS } from './tools/calc.js';
import { BUSINESS_TOOLS } from './tools/invoice.js';
import { TOOL_INFO } from './toolInfo.js';

/* ---------- Theme ---------- */
(function initTheme() {
  const saved = localStorage.getItem('theme');
  const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = saved || (prefersDark ? 'dark' : 'light');
  const btn = document.querySelector('#themeBtn');
  if (btn) btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
  });
})();

/* ---------- Categories ---------- */
const CATEGORIES = [
  {
    id: 'image',
    name: 'Image Tools',
    desc: 'Background removal, compression, resizing, SVG rasterizing, social crops, QR codes, grid splits.',
    tools: IMAGE_TOOLS,
    visual: `<div class="cat-visual cat-image"><div class="cv-half left"></div><div class="cv-half right"></div><div class="cv-subject"></div></div>`,
  },
  {
    id: 'pdf',
    name: 'PDF & Documents',
    desc: 'Create, edit, split, merge, compare, redact, sign, and password-protect PDFs.',
    tools: PDF_TOOLS,
    visual: `<div class="cat-visual cat-pdf"><div class="pdf-page back"></div><div class="pdf-page mid"></div><div class="pdf-page front"><div class="pdf-line"></div><div class="pdf-line short"></div><div class="pdf-line"></div></div><div class="pdf-badge">PDF</div></div>`,
  },
  {
    id: 'video',
    name: 'Video Tools',
    desc: 'Convert, compress, trim, and extract frames — all in-browser via WebAssembly.',
    tools: VIDEO_TOOLS,
    visual: `<div class="cat-visual cat-video"><div class="film-strip">${Array.from({ length: 6 }, () => '<div class="film-frame"></div>').join('')}</div></div>`,
  },
  {
    id: 'url',
    name: 'URL & Web',
    desc: 'Encode, decode, build UTM links, generate favicons, meta tags, and passwords.',
    tools: URL_TOOLS,
    visual: `<div class="cat-visual cat-url"><div class="url-browser"><div class="url-dots"><span></span><span></span><span></span></div><div class="url-bar long"></div><div class="url-bar short"></div></div><div class="url-globe"></div></div>`,
  },
  {
    id: 'text',
    name: 'Text Tools',
    desc: 'Count, format, convert, sort, deduplicate, and transform text or structured data.',
    tools: TEXT_TOOLS,
    visual: `<div class="cat-visual cat-text"><div class="text-line w1"></div><div class="text-line w2"></div><div class="text-line w3"></div><div class="text-row"><div class="text-line w4"></div><span class="text-cursor"></span></div></div>`,
  },
  {
    id: 'color',
    name: 'Color Tools',
    desc: 'Pick colors from images, convert between spaces, generate palettes, check contrast.',
    tools: COLOR_TOOLS,
    visual: `<div class="cat-visual cat-color"><div class="color-chip c1"></div><div class="color-chip c2"></div><div class="color-chip c3"></div><div class="color-chip c4"></div></div>`,
  },
  {
    id: 'calc',
    name: 'Calculators',
    desc: 'Everyday calculators — loans, tax, discounts, units, dates, and time zones.',
    tools: CALC_TOOLS,
    visual: `<div class="cat-visual cat-calc"><div class="calc-screen">125.00</div><div class="calc-keys"><span>7</span><span>8</span><span>9</span><span>4</span><span>5</span><span>6</span><span>1</span><span>2</span><span>3</span></div></div>`,
  },
  {
    id: 'business',
    name: 'Business',
    desc: 'Create, track, and export invoices with logos, signatures, and built-in analytics.',
    tools: BUSINESS_TOOLS,
    visual: `<div class="cat-business"><div class="biz-paper"><div class="biz-line"></div><div class="biz-line short"></div><div class="biz-line"></div><div class="biz-line short"></div><div class="biz-total">$1,250</div></div><div class="biz-stamp">PAID</div></div>`,
  },
];

const TOTAL_TOOLS = CATEGORIES.reduce((n, c) => n + Object.keys(c.tools).length, 0);
const SITE = 'Utility Suite';

/* ---------- Search index ---------- */
// Extra words people type that don't appear in names/descriptions.
const SYNONYMS = {
  'pdf/merge': 'join combine append',
  'pdf/split': 'extract separate pages',
  'pdf/compress': 'reduce shrink smaller size',
  'pdf/redact': 'hide censor blackout',
  'pdf/password': 'protect encrypt secure lock',
  'pdf/unlock': 'decrypt remove password',
  'pdf/sign': 'signature esign',
  'pdf/creator': 'jpg png word docx to pdf convert make',
  'pdf/pdf-to-image': 'jpg png convert',
  'pdf/pdf-to-word': 'docx convert',
  'image/compressor': 'reduce shrink smaller optimize jpg png webp',
  'image/converter': 'jpg jpeg png webp heic gif',
  'image/resizer': 'scale dimensions pixels',
  'image/background-remover': 'transparent cutout remove bg',
  'video/to-mp3': 'audio extract sound',
  'video/compress': 'reduce shrink smaller',
  'video/trim': 'cut clip shorten',
  'calc/vat': 'gst sales tax',
  'calc/unit-conv': 'convert metric imperial miles km pounds kg',
  'url/password-gen': 'random secure',
  'text/json-csv': 'excel spreadsheet',
  'business/invoice': 'bill receipt quote',
};
const SEARCH_INDEX = CATEGORIES.flatMap((c) => Object.entries(c.tools).map(([id, t]) => {
  const key = c.id + '/' + id;
  return {
    href: '#/' + key, name: t.name, cat: c.name, desc: TOOL_INFO[key] || '',
    hay: [t.name, c.name, TOOL_INFO[key] || '', SYNONYMS[key] || ''].join(' ').toLowerCase().replace(/[→↔]/g, ' to '),
  };
}));
function searchTools(q) {
  const words = q.toLowerCase().replace(/[→↔]/g, ' to ').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SEARCH_INDEX
    .map((t) => {
      if (!words.every((w) => t.hay.includes(w))) return null;
      const n = t.name.toLowerCase();
      const score = words.reduce((s, w) => s + (n.includes(w) ? 3 : 0) + (t.cat.toLowerCase().includes(w) ? 1 : 0), 0);
      return { ...t, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);
}

const POPULAR = [
  ['pdf/merge', 'Merge PDFs'], ['image/compressor', 'Compress images'], ['image/background-remover', 'Remove background'],
  ['pdf/sign', 'Sign a PDF'], ['video/compress', 'Compress video'], ['business/invoice', 'Make an invoice'],
];

/* ---------- Router ---------- */
let lastCat = null;
function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [catId, toolId] = hash.split('/');
  const main = document.querySelector('#main');
  if (!main) return;

  if (!catId) {
    document.title = SITE + ' — Free Browser Tools';
    lastCat = null;
    window.scrollTo(0, 0);
    analytics.trackPageview('home');
    main.innerHTML = renderHome();
    wireSearch(main);
    document.querySelectorAll('.category-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        location.hash = '#/' + card.dataset.cat;
      });
    });
    return;
  }

  const cat = CATEGORIES.find((c) => c.id === catId);
  if (!cat) {
    document.title = 'Not found · ' + SITE;
    main.innerHTML = `<div class="empty-state"><h2>Page not found</h2><p>There's no tool category called “${escapeHTML(catId)}”.</p><p><a href="#/">Browse all tools</a></p></div>`;
    return;
  }

  const activeId = toolId || Object.keys(cat.tools)[0];
  const activeTool = cat.tools[activeId];
  if (!activeTool) {
    document.title = 'Not found · ' + SITE;
    main.innerHTML = `<div class="empty-state"><h2>Tool not found</h2><p><a href="#/${cat.id}">See all ${escapeHTML(cat.name)}</a></p></div>`;
    return;
  }

  document.title = activeTool.name + ' · ' + cat.name + ' · ' + SITE;
  // Only jump to the top when entering a category; switching tabs keeps your place.
  if (lastCat !== cat.id) window.scrollTo(0, 0);
  lastCat = cat.id;
  analytics.trackPageview('tool/' + cat.id + '/' + activeId);
  analytics.trackToolOpen(cat.id + '/' + activeId);

  main.innerHTML =
    `<a class="back-link" href="#/">${icon('arrowLeft', 14)} All categories</a>` +
    `<div class="tool-page">` +
      `<div class="tool-header"><h2>${escapeHTML(cat.name)}</h2></div>` +
            `<div class="tool-tabs" role="tablist">` +
        Object.keys(cat.tools).map((tid) =>
          `<a class="tool-tab ${tid === activeId ? 'active' : ''}" href="#/${cat.id}/${tid}" role="tab" aria-selected="${tid === activeId}" data-tool="${tid}">${escapeHTML(cat.tools[tid].name)}</a>`
        ).join('') +
      `</div>` +
      `<div class="tool-intro"><h3>${escapeHTML(activeTool.name)}</h3><p>${escapeHTML(TOOL_INFO[cat.id + '/' + activeId] || '')}</p>` +
        `<span class="tool-intro-badge" title="Files are processed on this device and never uploaded">🔒 Stays on your device</span></div>` +
      `<div id="toolRoot" role="tabpanel"></div>` +
    `</div>`;

  // Keep the active tab visible in the horizontally scrolling tab strip.
  const activeTab = main.querySelector('.tool-tab.active');
  if (activeTab && activeTab.scrollIntoView) activeTab.scrollIntoView({ block: 'nearest', inline: 'center' });

  try {
    activeTool.render(document.querySelector('#toolRoot'), activeId);
  } catch (err) {
    console.error('[tool render failed]', activeId, err);
    document.querySelector('#toolRoot').innerHTML =
      `<div class="hint-note" style="border-left-color:var(--danger);background:#fee2e2;color:#7f1d1d">
        <b>This tool failed to load.</b> ${escapeHTML(String(err.message || err))}. Try a hard refresh.
      </div>`;
  }
}

function renderHome() {
  const toolByKey = (k) => SEARCH_INDEX.find((t) => t.href === '#/' + k);
  return `
    <section class="hero">
      <h1>Free tools that run in your browser</h1>
      <p>${TOTAL_TOOLS} utilities for images, PDFs, video, text, color, and everyday calculations. No uploads. No sign-up. Everything processes locally on your device.</p>
      <div class="search-wrap" role="search">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input id="toolSearch" type="search" autocomplete="off" spellcheck="false"
          placeholder="Search ${TOTAL_TOOLS} tools, e.g. “merge pdf”"
          aria-label="Search all tools" aria-controls="searchResults" />
        <kbd class="search-kbd" aria-hidden="true">/</kbd>
      </div>
      <div class="quick-links" aria-label="Popular tools">
        <span>Popular:</span>
        ${POPULAR.map(([k, label]) => (toolByKey(k) ? `<a href="#/${k}">${escapeHTML(label)}</a>` : '')).join('')}
      </div>
    </section>
    <section id="searchResults" class="search-results hidden" aria-live="polite"></section>
    <section class="category-grid" aria-label="Tool categories">
      ${CATEGORIES.map((c) => `
        <a class="category-card" href="#/${c.id}" data-cat="${c.id}">
          <div class="category-visual">${c.visual}</div>
          <div class="category-body">
            <h3>${escapeHTML(c.name)}</h3>
            <p>${escapeHTML(c.desc)}</p>
            <div class="category-meta">
              <span class="tool-count">${Object.keys(c.tools).length} tools</span>
              <span class="cat-arrow">Explore →</span>
            </div>
          </div>
        </a>
      `).join('')}
    </section>`;
}

function wireSearch(main) {
  const input = main.querySelector('#toolSearch');
  const box = main.querySelector('#searchResults');
  const grid = main.querySelector('.category-grid');
  const show = () => {
    const q = input.value.trim();
    if (!q) { box.classList.add('hidden'); grid.classList.remove('hidden'); return; }
    const hits = searchTools(q);
    grid.classList.add('hidden');
    box.classList.remove('hidden');
    box.innerHTML = hits.length
      ? `<p class="search-count">${hits.length} tool${hits.length === 1 ? '' : 's'} found</p>` +
        `<div class="search-list">${hits.map((t, i) => `
          <a class="search-item${i === 0 ? ' first' : ''}" href="${t.href}">
            <span class="si-cat">${escapeHTML(t.cat)}</span>
            <span class="si-name">${escapeHTML(t.name)}</span>
            <span class="si-desc">${escapeHTML(t.desc)}</span>
          </a>`).join('')}</div>`
      : `<div class="empty-state"><h3>No tools match “${escapeHTML(q)}”</h3><p>Try a simpler word like “pdf”, “image”, “video” or “convert”.</p></div>`;
  };
  input.addEventListener('input', show);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = box.querySelector('.search-item');
      if (first) location.hash = first.getAttribute('href');
    } else if (e.key === 'Escape') {
      input.value = ''; show();
    }
  });
}

// Press "/" anywhere (outside a text field) to jump to search.
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault();
  if (location.hash.replace(/^#\/?/, '')) {
    location.hash = '#/';
    setTimeout(() => document.querySelector('#toolSearch')?.focus(), 0);
  } else document.querySelector('#toolSearch')?.focus();
});

// Tools show progress by disabling a button and setting text like "Merging…".
// Mark those as busy (spinner, aria-busy) so it reads as working rather than broken.
(function watchBusyButtons() {
  const main = document.querySelector('#main');
  if (!main || typeof MutationObserver === 'undefined') return;
  const check = (btn) => {
    const busy = btn.disabled && /…|\.\.\./.test(btn.textContent);
    btn.classList.toggle('is-busy', busy);
    if (busy) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  };
  new MutationObserver((muts) => {
    const seen = new Set();
    muts.forEach((m) => {
      const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const btn = el && el.closest && el.closest('button.btn');
      if (btn && !seen.has(btn)) { seen.add(btn); check(btn); }
    });
  }).observe(main, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
})();

window.addEventListener('hashchange', route);
route();