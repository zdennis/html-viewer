const webview = document.getElementById('webview');
const shrinkBtn = document.getElementById('shrink-btn');
const expandOverlay = document.getElementById('expand-overlay');
const titlebarLabel = document.getElementById('titlebar-label');
const sessionBadge = document.getElementById('session-badge');
const navBackBtn = document.getElementById('nav-back');
const navForwardBtn = document.getElementById('nav-forward');
const notFound = document.getElementById('not-found');
const notFoundPath = document.getElementById('not-found-path');

let currentRawPath = null;

function updateTitle(url, rawPath) {
  if (!url) return;
  currentRawPath = rawPath || url;
  try {
    const u = new URL(url);
    const name = u.protocol === 'file:'
      ? decodeURIComponent(u.pathname.split('/').pop())
      : u.hostname;
    titlebarLabel.textContent = name || 'HTML Viewer';
  } catch (_) {
    titlebarLabel.textContent = 'HTML Viewer';
  }
}

const copyTooltip = document.getElementById('copy-tooltip');
let tooltipTimer = null;

titlebarLabel.addEventListener('click', async (e) => {
  if (!currentRawPath) return;
  const text = currentRawPath.startsWith('file://')
    ? decodeURIComponent(new URL(currentRawPath).pathname)
    : currentRawPath;

  await window.electronAPI.copyToClipboard(text);

  // Position tooltip near the click
  copyTooltip.style.left = `${e.clientX}px`;
  copyTooltip.style.top = `${e.clientY + 16}px`;
  copyTooltip.classList.add('visible');

  if (tooltipTimer) clearTimeout(tooltipTimer);
  tooltipTimer = setTimeout(() => {
    copyTooltip.classList.remove('visible');
  }, 500);
});

let savedBounds = null;

// ── Nav state ──────────────────────────────────────────────────────────────

function applyNavState({ canBack, canForward }) {
  navBackBtn.disabled = !canBack;
  navForwardBtn.disabled = !canForward;
}

// ── Nav popup ──────────────────────────────────────────────────────────────

const navPopup = document.getElementById('nav-popup');
const LONG_PRESS_MS = 400;

function closeNavPopup() {
  navPopup.classList.remove('visible');
  navPopup.innerHTML = '';
}

async function showNavPopup(btn, direction) {
  if (inAccumulateMode) return; // the stack is not a visit history
  const { history, index } = await window.electronAPI.getNavHistory();
  if (history.length === 0) return;

  navPopup.innerHTML = '';

  // For back: show entries before current (oldest→newest), most recent at top
  // For forward: show entries after current (next→last)
  let items;
  if (direction === 'back') {
    items = history.slice(0, index).map((raw, i) => ({ raw, histIndex: i })).reverse();
  } else {
    items = history.slice(index + 1).map((raw, i) => ({ raw, histIndex: index + 1 + i }));
  }

  if (items.length === 0) return;

  items.forEach(({ raw, histIndex }) => {
    const el = document.createElement('div');
    el.className = 'nav-popup-item' + (histIndex === index ? ' current' : '');
    const label = raw.startsWith('file://')
      ? decodeURIComponent(raw.replace(/^file:\/\//, '').split('/').pop())
      : raw.split('/').pop() || raw;
    el.textContent = label;
    el.title = raw;
    el.addEventListener('mousedown', async (e) => {
      e.stopPropagation();
      closeNavPopup();
      await window.electronAPI.navJump(histIndex);
    });
    navPopup.appendChild(el);
  });

  // Position below the button
  const rect = btn.getBoundingClientRect();
  navPopup.style.top = `${rect.bottom + 4}px`;
  navPopup.style.left = `${rect.left}px`;
  navPopup.classList.add('visible');
}

document.addEventListener('mousedown', (e) => {
  if (!navPopup.contains(e.target)) closeNavPopup();
});

function attachNavBtn(btn, direction, navFn) {
  let pressTimer = null;
  let didLongPress = false;

  btn.addEventListener('mousedown', () => {
    didLongPress = false;
    pressTimer = setTimeout(() => {
      didLongPress = true;
      showNavPopup(btn, direction);
    }, LONG_PRESS_MS);
  });

  btn.addEventListener('mouseup', () => {
    clearTimeout(pressTimer);
  });

  btn.addEventListener('mouseleave', () => {
    clearTimeout(pressTimer);
  });

  btn.addEventListener('click', async () => {
    if (didLongPress) return;
    if (inAccumulateMode) return; // back/forward don't apply to the stack
    await navFn();
  });
}

attachNavBtn(navBackBtn, 'back', () => window.electronAPI.navBack());
attachNavBtn(navForwardBtn, 'forward', () => window.electronAPI.navForward());

window.electronAPI.onNavState(applyNavState);

// ── Load initial URL ────────────────────────────────────────────────────────

function showNotFound(rawPath) {
  notFoundPath.textContent = rawPath || '';
  notFound.style.display = 'flex';
  webview.style.display = 'none';
}

function hideNotFound() {
  notFound.style.display = 'none';
  webview.style.display = inAccumulateMode ? 'none' : '';
}

function isMarkdownFile(raw) {
  return raw && /\.md$/i.test(raw.split('?')[0]);
}

async function loadUrl(resolvedUrl, raw) {
  if (isMarkdownFile(raw)) {
    const filePath = decodeURIComponent(new URL(resolvedUrl).pathname);
    const html = await window.electronAPI.renderMarkdown(filePath);
    webview.src = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
  } else {
    webview.src = resolvedUrl;
  }
}

async function loadInitialUrl() {
  const { url, raw, navState, sessionName, accumulate, entries } = await window.electronAPI.getUrl();
  if (navState) applyNavState(navState);
  if (sessionName) sessionBadge.textContent = sessionName;
  if (accumulate) {
    enterAccumulateMode();
    renderAccEntries(entries);
  } else if (url) {
    updateTitle(url, raw);
    await loadUrl(url, raw);
  }
}

// ── Accumulate mode ─────────────────────────────────────────────────────────

const stack = document.getElementById('accumulate-stack');
const clearStackBtn = document.getElementById('clear-stack-btn');
const layoutToggleBtn = document.getElementById('layout-toggle-btn');
// Sandboxed cross-origin iframes hide their document from us, so there is no
// readable scrollHeight; entries get a fixed height and scroll internally
// unless they can report otherwise. Webview entries (URLs) are measured like
// the replace-mode webview.
const IFRAME_DEFAULT_HEIGHT = 480;
let inAccumulateMode = false;
let accMaxId = 0;
const accEntries = new Map(); // id -> { el, raw, url, kind }

function classifyEntry(raw) {
  if (raw && /^https?:\/\//.test(raw)) return 'url';
  if (isMarkdownFile(raw)) return 'markdown';
  return 'file';
}

async function resolveEntrySrc(kind, resolvedUrl, raw) {
  if (kind === 'markdown') {
    const filePath = decodeURIComponent(new URL(resolvedUrl).pathname);
    const html = await window.electronAPI.renderMarkdown(filePath);
    return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
  }
  return resolvedUrl;
}

// src is deliberately not set here: addAccumulateEntry resolves it once
// (markdown needs the render-markdown round trip) and sets it there, so every
// entry navigates exactly once.
function createAccEntry(id, kind, resolvedUrl, raw) {
  let el;
  if (kind === 'url') {
    // A webview is a top-level frame: X-Frame-Options / frame-ancestors cannot
    // blank it the way they would blank an iframe, and it inherits the
    // did-attach-webview external-link interception wired in main.js.
    el = document.createElement('webview');
    el.setAttribute('allowpopups', '');
    el.style.height = `${IFRAME_DEFAULT_HEIGHT}px`; // replaced by measurement
    attachContextMenu(el, id);
    el.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3) return; // aborted/cancelled, not an error
      markAccEntryFailed(id, raw);
    });
    el.addEventListener('did-finish-load', () => {
      // Same measurement the replace-mode webview uses
      el.executeJavaScript('document.documentElement.scrollHeight').then(h => {
        if (h > 0 && accEntries.get(id)?.el === el) {
          el.style.height = `${Math.ceil(h)}px`;
          updateStackHeight();
        }
      }).catch(() => {});
    });
  } else if (kind === 'file') {
    // No allow-same-origin: a file: entry must not reach the parent document
    // or its storage. No allow-popups: no window.open.
    el = document.createElement('iframe');
    el.setAttribute('sandbox', 'allow-scripts allow-forms');
    el.style.height = `${IFRAME_DEFAULT_HEIGHT}px`;
  } else {
    // Markdown: our own sanitized static HTML; bare sandbox = no scripts,
    // in-frame link navigation still works.
    el = document.createElement('iframe');
    el.setAttribute('sandbox', '');
    el.style.height = `${IFRAME_DEFAULT_HEIGHT}px`;
  }
  el.className = 'acc-entry';
  el.dataset.entryId = String(id);
  el.dataset.raw = raw;
  el.dataset.kind = kind;
  return el;
}

function toggleStackEmpty() {
  stack.classList.toggle('is-empty', accEntries.size === 0);
}

// Total stack height feeds the existing auto-height mechanism; main.js keeps
// its 80% work-area cap and the stack scrolls beyond it. Grid cells are fixed
// viewport-height cells that scroll internally, so they don't feed the
// window-size computation — the window keeps its current size in grid mode.
function updateStackHeight() {
  if (stack.classList.contains('grid')) return;
  let total = 0;
  for (const { el } of accEntries.values()) {
    total += el.getBoundingClientRect().height;
  }
  window.electronAPI.resizeToContent(Math.ceil(total + 24));
}

function addAccumulateEntry(id, resolvedUrl, raw, { scrollToTop = true } = {}) {
  const kind = classifyEntry(raw);
  const el = createAccEntry(id, kind, resolvedUrl, raw);
  const wrap = document.createElement('div');
  wrap.className = 'acc-entry-wrap';
  wrap.appendChild(el);
  const closeBtn = document.createElement('button');
  closeBtn.className = 'acc-close-btn';
  closeBtn.title = 'Close entry';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => removeAccEntry(id));
  wrap.appendChild(closeBtn);
  accEntries.set(id, { id, el, wrap, raw, url: resolvedUrl, kind });
  accMaxId = Math.max(accMaxId, id);
  stack.prepend(wrap);
  toggleStackEmpty();
  resolveEntrySrc(kind, resolvedUrl, raw).then(src => {
    if (accEntries.get(id)?.el === el) el.setAttribute('src', src);
  }).catch(() => markAccEntryFailed(id, raw));
  if (scrollToTop) stack.scrollTop = 0; // newest entry visible without scrolling
  updateStackHeight();
  return el;
}

function removeAccEntry(id) {
  const entry = accEntries.get(id);
  if (!entry) return;
  entry.wrap.remove();
  accEntries.delete(id);
  toggleStackEmpty();
  window.electronAPI.accumulateRemove(id);
  const newest = newestAccEntry();
  if (newest) updateTitle(newest.url, newest.raw);
  else titlebarLabel.textContent = 'HTML Viewer';
  updateStackHeight();
}

function clearAccEntries() {
  for (const entry of accEntries.values()) entry.wrap.remove();
  accEntries.clear();
  toggleStackEmpty();
  window.electronAPI.accumulateClear();
  titlebarLabel.textContent = 'HTML Viewer';
  updateStackHeight();
}

clearStackBtn.addEventListener('click', clearAccEntries);

function markAccEntryFailed(id, raw) {
  const entry = accEntries.get(id);
  if (!entry || entry.failed) return;
  entry.failed = true;
  const note = document.createElement('div');
  note.className = 'acc-entry-error';
  note.textContent = `Could not load: ${raw}`;
  entry.el.replaceWith(note);
  entry.el = note;
  updateStackHeight();
}

function enterAccumulateMode() {
  if (inAccumulateMode) return;
  inAccumulateMode = true;
  webview.style.display = 'none';
  notFound.style.display = 'none';
  stack.classList.add('active');
  clearStackBtn.style.display = '';
  layoutToggleBtn.style.display = '';
  toggleStackEmpty();
}

// Tear the stack UI down and return to the single replaceable page. Entries'
// ids are monotonic from main, so accMaxId is deliberately kept: a later
// convert back to accumulate can't resurrect stale ids.
function exitAccumulateMode() {
  if (!inAccumulateMode) return;
  inAccumulateMode = false;
  for (const entry of accEntries.values()) entry.wrap.remove();
  accEntries.clear();
  toggleStackEmpty();
  stack.classList.remove('active', 'grid');
  layoutToggleBtn.textContent = 'Grid';
  layoutToggleBtn.title = 'Switch to grid layout';
  clearStackBtn.style.display = 'none';
  layoutToggleBtn.style.display = 'none';
  webview.style.display = '';
}

// Per-window renderer state: single vertical column (default) or a grid of
// viewport-height cells, newest first in both. Entries are not reloaded.
function toggleStackLayout() {
  const grid = stack.classList.toggle('grid');
  layoutToggleBtn.textContent = grid ? 'Stack' : 'Grid';
  layoutToggleBtn.title = grid
    ? 'Return to single vertical stack'
    : 'Switch to grid layout';
  // Leaving grid: the !important cell heights stop applying and the inline
  // heights return, so recompute the window size for the stack.
  if (!grid) updateStackHeight();
}

layoutToggleBtn.addEventListener('click', toggleStackLayout);

// Menu accelerator path: works even when an entry has keyboard focus.
window.electronAPI.onToggleGrid(() => {
  if (inAccumulateMode) toggleStackLayout();
});

function renderAccEntries(list) {
  for (const entry of list || []) {
    if (entry.id <= accMaxId) continue; // already rendered via a push
    addAccumulateEntry(entry.id, entry.url, entry.raw, { scrollToTop: false });
  }
  const newest = list && list.length ? list[list.length - 1] : null;
  if (newest) updateTitle(newest.url, newest.raw);
}

// A push could land between the get-url snapshot and this registration only if
// it arrived before these listeners existed; the id dedupe in renderAccEntries
// and onAccumulateUrl covers the reverse overlap.
window.electronAPI.onAccumulateMode(({ entries } = {}) => {
  enterAccumulateMode();
  renderAccEntries(entries);
});

// --replace aimed at a running accumulate session: tear the stack down. The
// incoming page (if any) arrives next as a normal load-url.
window.electronAPI.onReplaceMode(() => {
  exitAccumulateMode();
});

window.electronAPI.onAccumulateUrl((entry) => {
  if (!entry || typeof entry.id !== 'number') return;
  if (entry.id <= accMaxId) return; // already rendered via bootstrap
  enterAccumulateMode();
  hideNotFound();
  updateTitle(entry.url, entry.raw);
  addAccumulateEntry(entry.id, entry.url, entry.raw);
  // If we're in shrunken state, expand back
  if (expandOverlay.classList.contains('visible')) {
    expandOverlay.classList.remove('visible');
    webview.style.display = 'none';
    shrinkBtn.style.display = '';
  }
});

loadInitialUrl();

function attachContextMenu(el, entryId = null) {
  el.addEventListener('context-menu', async (e) => {
    const params = e.params;
    let selectionHtml = '';
    if (params.selectionText && params.selectionText.trim()) {
      try {
        selectionHtml = await el.executeJavaScript(
        '(function() {' +
        '  var s = window.getSelection();' +
        '  if (!s.rangeCount) return "";' +
        '  var r = s.getRangeAt(0);' +
        '  var d = document.createElement("div");' +
        '  d.appendChild(r.cloneContents());' +
        '  var html = d.innerHTML;' +
        '  var n = r.commonAncestorContainer;' +
        '  if (n.nodeType === 3) n = n.parentElement;' +
        // a selection fully inside a single anchor drops the <a> (cloneContents
        // omits partially-covered ancestors), so re-wrap it like native copy does
        '  if (n && n.tagName === "A" && n.href) {' +
        '    var full = document.createRange();' +
        '    full.selectNodeContents(n);' +
        '    if (r.compareBoundaryPoints(Range.START_TO_START, full) >= 0 &&' +
        '        r.compareBoundaryPoints(Range.END_TO_END, full) <= 0) {' +
        '      var clone = n.cloneNode(false);' +
        '      clone.innerHTML = html;' +
        '      html = clone.outerHTML;' +
        '    }' +
        '  }' +
        '  return html;' +
        '})()'
      );
    } catch (_) {}
  }
  window.electronAPI.showContextMenu({
    selectionText: params.selectionText || '',
    selectionHtml,
    linkURL: params.linkURL || '',
    entryId,
  });
  });
}

attachContextMenu(webview);


webview.addEventListener('did-finish-load', () => {
  hideNotFound();
  webview.executeJavaScript('document.documentElement.scrollHeight').then(contentHeight => {
    if (contentHeight > 0) {
      window.electronAPI.resizeToContent(contentHeight);
    }
  }).catch(() => {});
});

webview.addEventListener('did-fail-load', (e) => {
  if (e.errorCode === -3) return; // aborted/cancelled, not an error
  showNotFound(currentRawPath);
});

// ── Listen for new URLs from main process (recent files, second-instance) ──

window.electronAPI.onLoadUrl(async ({ url: newUrl, raw }) => {
  if (inAccumulateMode) exitAccumulateMode(); // --replace converted a running accumulate session
  hideNotFound();
  updateTitle(newUrl, raw);
  await loadUrl(newUrl, raw);
  // If we're in shrunken state, expand back
  if (expandOverlay.classList.contains('visible')) {
    expandOverlay.classList.remove('visible');
    webview.style.display = inAccumulateMode ? 'none' : '';
    shrinkBtn.style.display = '';
  }
});

// ── Shrink to corner ───────────────────────────────────────────────────────

shrinkBtn.addEventListener('click', async () => {
  const bounds = {
    x: window.screenX,
    y: window.screenY,
    width: window.outerWidth,
    height: window.outerHeight,
  };
  savedBounds = bounds;

  await window.electronAPI.shrinkWindow(bounds);

  if (inAccumulateMode) stack.classList.remove('active');
  else webview.style.display = 'none';
  shrinkBtn.style.display = 'none';
  expandOverlay.classList.add('visible');
});

// ── Zoom ───────────────────────────────────────────────────────────────────

const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5.0;

function applyZoom(direction) {
  const current = webview.getZoomFactor();
  let next;
  if (direction === 'in')    next = Math.min(ZOOM_MAX, Math.round((current + ZOOM_STEP) * 10) / 10);
  else if (direction === 'out')  next = Math.max(ZOOM_MIN, Math.round((current - ZOOM_STEP) * 10) / 10);
  else                           next = 1.0;
  webview.setZoomFactor(next);
}

window.electronAPI.onZoom(applyZoom);

const reloadToast = document.getElementById('reload-toast');
let reloadToastTimer = null;
let pendingReloadMessage = null;

function hideReloadToast() {
  reloadToast.classList.remove('visible');
}

function showReloadToast(message) {
  reloadToast.textContent = message;
  reloadToast.classList.add('visible');
  clearTimeout(reloadToastTimer);
  reloadToastTimer = setTimeout(hideReloadToast, 3000);
}

// The single-slot watcher follows the newest target; a change reloads only the
// entry it belongs to. Menu/context-menu Reload without a file change reloads
// the targeted entry, or the newest one.
function findAccEntry({ entryId, url } = {}) {
  if (typeof entryId === 'number' && accEntries.has(entryId)) return accEntries.get(entryId);
  if (url) {
    // The same file can be accumulated more than once; the single-slot
    // watcher follows the newest occurrence, so match that one.
    let match = null;
    for (const entry of accEntries.values()) {
      if (entry.url === url && (!match || entry.id > match.id)) match = entry;
    }
    if (match) return match;
  }
  return null;
}

function newestAccEntry() {
  let newest = null;
  for (const entry of accEntries.values()) {
    if (!newest || entry.id > newest.id) newest = entry;
  }
  return newest;
}

async function reloadAccEntry(entry, message) {
  const stored = accEntries.get(entry.id);
  if (!stored || stored.el !== entry.el) return;
  if (entry.kind === 'url') {
    entry.el.reload();
  } else {
    try {
      const src = await resolveEntrySrc(entry.kind, entry.url, entry.raw);
      if (accEntries.get(entry.id)?.el === entry.el) entry.el.setAttribute('src', src);
    } catch (_) {
      markAccEntryFailed(entry.id, entry.raw);
      return;
    }
  }
  showReloadToast(message);
}

window.electronAPI.onReload(({ filePath, url, entryId } = {}) => {
  const message = filePath
    ? `Reloaded. ${filePath} changed on disk.`
    : 'Reloaded. File changed on disk.';
  if (inAccumulateMode) {
    const entry = findAccEntry({ entryId, url }) || newestAccEntry();
    if (entry) reloadAccEntry(entry, message);
    return;
  }
  pendingReloadMessage = message;
  webview.reload();
});

webview.addEventListener('did-finish-load', () => {
  if (!pendingReloadMessage) return;
  showReloadToast(pendingReloadMessage);
  pendingReloadMessage = null;
}, true);

// Keyboard shortcuts (supplement the menu accelerators for the webview context)
window.addEventListener('keydown', (e) => {
  if (!e.metaKey && !e.ctrlKey) return;
  if (e.key === '=' || e.key === '+') { e.preventDefault(); applyZoom('in'); }
  else if (e.key === '-')             { e.preventDefault(); applyZoom('out'); }
  else if (e.key === '0')             { e.preventDefault(); applyZoom('reset'); }
  // Cmd+G (toggle grid) is a menu accelerator — it must work even when an
  // entry webview/iframe has focus, where host-window keydown never fires.
  if (e.key === 'r') {
    e.preventDefault();
    if (inAccumulateMode) {
      const entry = newestAccEntry();
      if (entry) reloadAccEntry(entry, 'Reloaded.');
    } else {
      webview.reload();
    }
  }
});

// ── Expand from corner ─────────────────────────────────────────────────────

expandOverlay.addEventListener('click', async () => {
  if (!savedBounds) return;

  await window.electronAPI.expandWindow(savedBounds);

  expandOverlay.classList.remove('visible');
  if (inAccumulateMode) stack.classList.add('active');
  else webview.style.display = '';
  shrinkBtn.style.display = '';
  savedBounds = null;
});
