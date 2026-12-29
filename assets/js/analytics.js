// Event tracking through GoatCounter (cookieless, no personal data).
// The site code comes from the <script data-goatcounter="…"> tag in index.html,
// so there's one place to configure it. Remove that tag to turn analytics off.
let ENDPOINT = null, ENABLED = false;
function init() {
  if (ENDPOINT !== null) return;
  if (typeof document === 'undefined') { ENDPOINT = ''; return; } // e.g. unit tests in Node
  const tag = document.querySelector('script[data-goatcounter]');
  ENDPOINT = tag ? tag.dataset.goatcounter : '';
  ENABLED = /^https:\/\/[\w-]+\.goatcounter\.com\/count$/.test(ENDPOINT)
    && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)
    && navigator.doNotTrack !== '1';
}

function track(path, title) {
  init();
  if (!ENABLED) return;
  try {
    if (window.goatcounter && typeof window.goatcounter.count === 'function') {
      window.goatcounter.count({ path, title, event: true });
      return;
    }
    const img = new Image(1, 1);
    img.src = ENDPOINT + '?p=' + encodeURIComponent(path) + '&e=true&t=' + encodeURIComponent(title || '') + '&rnd=' + Math.random().toString(36).slice(2);
  } catch (_) {}
}

export const analytics = {
  trackPageview(name) { track('/page/' + name, name); },
  trackToolOpen(id) { track('/tool/' + id + '/open', id + ' open'); },
  trackToolStart(id) { track('/tool/' + id + '/start', id + ' start'); },
  trackToolComplete(id) { track('/tool/' + id + '/complete', id + ' complete'); },
  trackToolDownload(id) { track('/tool/' + id + '/download', id + ' download'); },
  trackError(id) { track('/tool/' + id + '/error', id + ' error'); },
};
