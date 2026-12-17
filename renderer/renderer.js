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

// Show the shared tooltip (same styling as the copy feedback) at an explicit
// anchor. `ms` is how long it stays visible.
function showCopyTooltip(text, x, y, ms = 500) {
  copyTooltip.textContent = text;
  copyTooltip.style.left = `${x}px`;
  copyTooltip.style.top = `${y}px`;
  copyTooltip.classList.add('visible');

  if (tooltipTimer) clearTimeout(tooltipTimer);
  tooltipTimer = setTimeout(() => {
    copyTooltip.classList.remove('visible');
  }, ms);
}

// Copy `text` and show the shared "Copied to clipboard" tooltip near the
// click. Used by the titlebar label and by accumulate-entry titles.
async function copyTextWithFeedback(text, e) {
  await window.electronAPI.copyToClipboard(text);
  showCopyTooltip('Copied to clipboard', e.clientX, e.clientY + 16);
}

// The path text a title advertises and copies: file:// URLs decode to their
// filesystem path, everything else copies as-is.
function titleCopyText(raw) {
  return raw && raw.startsWith('file://')
    ? decodeURIComponent(new URL(raw).pathname)
    : raw;
}

titlebarLabel.addEventListener('click', async (e) => {
  if (!currentRawPath) return;
  await copyTextWithFeedback(titleCopyText(currentRawPath), e);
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
// Every entry kind (url, file, markdown) renders in its own <webview>: a
// top-level frame that cannot reach this document's DOM or storage, which is
// the same trust level replace mode already gives this content — and it gives
// us executeJavaScript for height measurement and preview text, which
// sandboxed cross-origin iframes (the previous file/markdown frames) could
// never provide. Cost: one guest process per entry.
const ENTRY_INITIAL_HEIGHT = 160;
// The did-finish-load measurement lands before images/web fonts finish
// layout, so the guest also gets a ResizeObserver (installed right after that
// measurement, see ACC_HEIGHT_WATCHER_JS) that pushes height changes back.
// The push channel is a prefix-tagged console.log picked up by the webview's
// console-message event: a guest page has no ipcRenderer, and shipping a
// preload into arbitrary (possibly remote) guest pages just to expose
// sendToHost would hand them a node-capable bridge. The tag makes the
// channel as trustworthy as the executeJavaScript measurement it extends —
// a guest could lie about scrollHeight there too — and main.js's 80%
// work-area cap clamps whatever the guest reports.
const ACC_HEIGHT_MSG_PREFIX = '__htmlviewer-height__:';
// Installed via executeJavaScript after the initial measurement. Trailing
// 150ms throttle in the guest: a burst of image loads coalesces into one
// report per quiet 150ms, and report() re-measures at fire time so the last
// layout always wins. Seeding `last` with the current height keeps the
// observer's initial callback from echoing the measurement straight back.
// A cross-page navigation re-runs this (fresh globals), which is the
// re-install the new document needs.
const ACC_HEIGHT_WATCHER_JS =
  '(function() {' +
  '  try {' +
  '    if (window.__htmlViewerHeightWatch) return "already";' +
  '    var last = Math.ceil(document.documentElement.scrollHeight);' +
  '    var timer = null;' +
  '    function report() {' +
  '      timer = null;' +
  '      var h = Math.ceil(document.documentElement.scrollHeight);' +
  '      if (!(h > 0) || h === last) return;' +
  '      last = h;' +
  '      console.log("' + ACC_HEIGHT_MSG_PREFIX + '" + h);' +
  '    }' +
  '    function notify() {' +
  '      if (timer) return;' +
  '      timer = setTimeout(report, 150);' +
  '    }' +
  '    var ro = new ResizeObserver(notify);' +
  '    if (document.documentElement) ro.observe(document.documentElement);' +
  '    if (document.body) ro.observe(document.body);' +
  '    window.__htmlViewerHeightWatch = ro;' +
  '    return "installed";' +
  '  } catch (e) { return "error"; }' +
  '})()';
let inAccumulateMode = false;
let accMaxId = 0;
const accEntries = new Map(); // id -> { el, wrap, raw, url, kind, collapsed, harvest, preview, src, height, rehydrateTimer }
let activeAccId = null;

// The most-recently-interacted entry (click in its frame/header, toggle,
// focus, or a user-triggered reload). Reload targets it, falling back to the
// newest entry when it no longer exists or nothing was interacted with yet.
function activeAccEntry() {
  if (activeAccId !== null && accEntries.has(activeAccId)) return accEntries.get(activeAccId);
  return newestAccEntry();
}

function setActiveAccEntry(id) {
  if (accEntries.has(id)) activeAccId = id;
}

// A click or focus landing in an entry makes it both the active entry
// (reload target) and the keyboard-navigation focus, so j/k continues from
// the entry the user touched.
function makeAccActive(id) {
  setActiveAccEntry(id);
  setAccKbFocus(id, { scroll: false });
}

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
  // A webview is a top-level frame: X-Frame-Options / frame-ancestors cannot
  // blank it the way they would blank an iframe, and it inherits the
  // did-attach-webview external-link interception wired in main.js.
  const el = document.createElement('webview');
  el.setAttribute('allowpopups', '');
  el.style.height = `${ENTRY_INITIAL_HEIGHT}px`; // replaced by measurement
  attachContextMenu(el, id);
  el.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame) return; // a subframe (ad/tracker) failing is not the entry failing
    if (e.errorCode === -3) return; // aborted/cancelled, not an error
    markAccEntryFailed(id, raw);
  });
  el.addEventListener('did-finish-load', () => {
    // Height uses the same measurement the replace-mode webview does; the
    // same round trip grabs the preview text shown while the entry is
    // collapsed. Skipped when the element was replaced (reload/failure).
    el.executeJavaScript(
      '(function() {' +
      '  try {' +
      '    var t = (document.body ? document.body.innerText : "");' +
      '    return JSON.stringify({' +
      '      h: Math.ceil(document.documentElement.scrollHeight),' +
      '      title: document.title,' +
      '      text: t' +
      '    });' +
      '  } catch (e) { return null; }' +
      '})()'
    ).then(res => {
      const entry = accEntries.get(id);
      if (!entry || entry.el !== el) return;
      // A collapsed arrival's harvest guest exists only for this extraction;
      // capture (and clear) that first. A resolved measurement is also the
      // first content evidence for a rehydrating frame — end its preview
      // swap before heights are applied below.
      const harvesting = entry.harvest === true;
      entry.harvest = false;
      // A collapsed entry's keep-alive guest stays hidden: the collapse path
      // already ended any rehydration, and un-hiding here would only drop the
      // inline invisibility (the wrap's collapsed rule re-hides it via
      // display:none, which stops the guest's layout reporting).
      if (!entry.collapsed) finishAccRehydration(entry);
      // Extraction produced nothing: a harvest guest still tears down (the
      // preview falls back to the filename) rather than lurking hidden.
      if (!res) {
        if (harvesting) teardownAccGuest(entry);
        return;
      }
      // An arrival's first measurement is still part of the arrival: keep it
      // grow-only (cleared after this first report) so a measured height
      // below the initial estimate cannot shrink the window on arrival.
      const growOnly = entry.pendingArrival === true;
      entry.pendingArrival = false;
      let info;
      try { info = JSON.parse(res); } catch (_) {
        if (harvesting) teardownAccGuest(entry);
        return;
      }
      // A harvest guest loads hidden at zero height — its layout is not the
      // one the user sees, so skip the height/resize work; the expand-time
      // measurement re-runs it on a fresh, visible guest.
      if (!harvesting) entry.guestReady = true;
      if (!harvesting && info && info.h > 0) {
        el.style.height = `${info.h}px`;
        entry.height = info.h; // reused as the starting height on rehydration
        // A load that landed on a keep-alive collapsed guest stays
        // height-synced but must not resize the window behind the preview.
        if (!entry.collapsed) updateStackHeight({ growOnly });
      }
      const text = (info && typeof info.text === 'string' ? info.text : '')
        .replace(/\s+/g, ' ').trim();
      if (text) entry.preview = text.slice(0, 300);
      // Prefer the document's own <title> for the header label; the tooltip
      // keeps the full path/URL. Falls back to the label until a title exists
      // (and stays with the last seen title if a later load has none).
      const docTitle = info && typeof info.title === 'string' ? info.title.trim() : '';
      if (docTitle && entry.titleEl) entry.titleEl.textContent = docTitle;
      if (entry.collapsed) updateAccPreview(entry);
      if (harvesting) {
        // Extraction landed: the hidden guest is done — tear it down, keeping
        // the steady-state invariant that collapsed entries have no guest.
        teardownAccGuest(entry);
        return;
      }
      installAccHeightWatcher(el);
    }).catch(() => {
      // Extraction failed outright on a harvest guest: tear it down (the
      // preview falls back to the filename) rather than leave a hidden guest
      // alive.
      const entry = accEntries.get(id);
      if (entry && entry.harvest && entry.el === el) {
        entry.harvest = false;
        teardownAccGuest(entry);
      }
    });
  });
  // Pushed height changes from the guest-side ResizeObserver. The entry/el
  // guards drop reports that arrive around a teardown, reload or failure
  // (entry.el no longer this element); the height dedupe drops echoes and
  // repeats, so a chatty guest cannot spin the window resizer. The
  // per-entry rate limit (acceptAccHeightReport) backs the dedupe up with
  // a floor, so distinct values on a timer cannot flap the window either.
  el.addEventListener('console-message', (e) => {
    const msg = (e && e.message) || '';
    if (!msg.startsWith(ACC_HEIGHT_MSG_PREFIX)) return;
    const h = Number(msg.slice(ACC_HEIGHT_MSG_PREFIX.length));
    const entry = accEntries.get(id);
    if (!Number.isFinite(h) || h <= 0 || !entry || entry.el !== el) return;
    if (h === entry.height) return;
    acceptAccHeightReport(id, el, h);
  });
  el.className = 'acc-entry';
  el.dataset.entryId = String(id);
  el.dataset.raw = raw;
  el.dataset.kind = kind;
  // Clicks inside the guest content never bubble to the wrap; focus does.
  el.addEventListener('focus', () => makeAccActive(id));
  return el;
}

function toggleStackEmpty() {
  stack.classList.toggle('is-empty', accEntries.size === 0);
  if (accEntries.size === 0) hideArrivalPill();
}

// ── Arrival scroll guard + "N new" pill ─────────────────────────────────────

// An arrival only yanks the scroll to the newest entry when the user is
// already reading at the top; this tolerance (about one entry header) keeps
// sub-pixel and mid-header positions counting as "at top". Otherwise the
// reading position is left alone and the pill counts the suppressed
// arrivals until the user jumps or scrolls back to the top.
const AT_TOP_PX = 24;
const arrivalPill = document.getElementById('arrival-pill');
const arrivalPillCount = document.getElementById('arrival-pill-count');
let pendingArrivals = 0;

function isStackAtTop() {
  return stack.scrollTop <= AT_TOP_PX;
}

function hideArrivalPill() {
  pendingArrivals = 0;
  arrivalPill.classList.remove('visible');
}

function noteArrivalScroll() {
  if (isStackAtTop()) {
    stack.scrollTop = 0; // newest entry visible without scrolling
    return;
  }
  pendingArrivals += 1;
  arrivalPillCount.textContent = String(pendingArrivals);
  arrivalPill.classList.add('visible');
}

arrivalPill.addEventListener('click', () => {
  hideArrivalPill();
  stack.scrollTop = 0;
});

// Scrolling back to the top manually dismisses the pill.
stack.addEventListener('scroll', () => {
  if (pendingArrivals && isStackAtTop()) hideArrivalPill();
});

// Total stack height feeds the existing auto-height mechanism; main.js keeps
// its 80% work-area cap and the stack scrolls beyond it. Grid cells are fixed
// viewport-height cells that scroll internally, so they don't feed the
// window-size computation — the window keeps its current size in grid mode.
// growOnly is for arrivals: the window may grow (up to main's 80% cap) but
// never shrink because something new was prepended; shrinking stays allowed
// when entries are removed or collapsed by the user.
//
// The needed window height is every pixel of stack chrome, not just the
// wraps: titlebar (fixed 36px drawn inside the window — the renderer
// viewport equals the window bounds under titleBarStyle: 'hidden') +
// stack padding (8px top + 16px bottom) + each wrap's border box
// (getBoundingClientRect) + its margin-bottom (rects exclude margins).
// With n wraps and the current CSS that is total + 60 + 8n. Reading the
// paddings/margin/titlebar height from the DOM instead of hardcoding keeps
// the math correct if the CSS changes.
const titlebar = document.getElementById('titlebar');

function measureStackNeededHeight() {
  const stackStyle = getComputedStyle(stack);
  let total = titlebar.offsetHeight +
    parseFloat(stackStyle.paddingTop) + parseFloat(stackStyle.paddingBottom);
  for (const { wrap } of accEntries.values()) {
    total += wrap.getBoundingClientRect().height +
      parseFloat(getComputedStyle(wrap).marginBottom);
  }
  return total;
}

// The CSS max-height: 80vh clamp makes wrap heights depend on the window
// height itself: once main clamps the window, vh changes, clamped wraps
// re-layout, and the measurement the resize was computed from goes stale —
// with nothing re-measuring, the window keeps the wrong height (dead space)
// until an unrelated event. So every resizeToContent completion schedules
// one guarded re-measure that converges instead of leaving the mismatch:
// a re-measure computing the same height as the last request stops the
// chain, and a per-burst budget bounds it if layout keeps shifting.
const STACK_REMEASURE_DELAY_MS = 100;
const STACK_REMEASURE_BURST_MAX = 2;
let stackRemeasureTimer = null;
let stackRemeasureBudget = 0;
let lastStackHeightRequest = null; // { height, growOnly } of the last resizeToContent

function scheduleStackRemeasure() {
  if (stackRemeasureTimer) return;
  stackRemeasureTimer = setTimeout(() => {
    stackRemeasureTimer = null;
    const growOnly = lastStackHeightRequest ? lastStackHeightRequest.growOnly : false;
    updateStackHeight({ growOnly, isRemeasure: true });
  }, STACK_REMEASURE_DELAY_MS);
}

function updateStackHeight({ growOnly = false, isRemeasure = false } = {}) {
  if (stack.classList.contains('grid')) return;
  const needed = Math.ceil(measureStackNeededHeight());
  if (isRemeasure) {
    // Converged: the window already sits at the height this measurement
    // wants, so stop — no IPC. The budget caps a chain whose re-measures
    // keep landing on a new height.
    if (lastStackHeightRequest && needed === lastStackHeightRequest.height) return;
    if (stackRemeasureBudget <= 0) return;
    stackRemeasureBudget -= 1;
  } else {
    // A fresh (user/guest-driven) update starts a new burst.
    stackRemeasureBudget = STACK_REMEASURE_BURST_MAX;
  }
  lastStackHeightRequest = { height: needed, growOnly };
  window.electronAPI.resizeToContent(needed, { growOnly }).
    then(() => scheduleStackRemeasure());
}

// Coalesce window resizes triggered by pushed heights across entries: the
// burst ends in one resizeToContent ~150ms after the last change instead of
// one per guest message. The initial did-finish-load measurement still
// resizes synchronously. A grow-only report in the burst makes the whole
// coalesced resize grow-only.
let stackHeightTimer = null;
let stackHeightGrowOnly = false;
function scheduleStackHeightUpdate(growOnly = false) {
  if (growOnly) stackHeightGrowOnly = true;
  if (stackHeightTimer) return;
  stackHeightTimer = setTimeout(() => {
    stackHeightTimer = null;
    const growOnly = stackHeightGrowOnly;
    stackHeightGrowOnly = false;
    updateStackHeight({ growOnly });
  }, 150);
}

// One follow-up executeJavaScript after the measurement installs the guest's
// ResizeObserver. No-op if the page already has one (double did-finish-load);
// teardown destroyed it with the old guest, so a rehydrated entry re-runs
// this on its fresh one.
function installAccHeightWatcher(el) {
  el.executeJavaScript(ACC_HEIGHT_WATCHER_JS).catch(() => {});
}

// ── Host-side height-report rate limit ──────────────────────────────────────

// The guest watcher already throttles itself to one report per quiet 150ms,
// but a hostile remote guest can bypass it and log distinct heights on a
// timer, flapping the host window every ~150ms forever. Mirrors the
// guest-side trailing throttle at the host boundary: a report inside 500ms
// of the last ACCEPTED report for that entry is held, and the newest held
// value is admitted when the quiet window closes — so a hostile stream is
// floored at one accepted report per 500ms while a legitimate burst still
// converges on its final height. Stale state (entry closed/reloaded) is
// inert: the entry/el guards re-run on every accept.
const ACC_HEIGHT_REPORT_MIN_MS = 500;
const accHeightThrottles = new Map(); // entry id -> { lastAcceptedAt, timer, pending }

function applyAccHeightReport(id, el, h) {
  const entry = accEntries.get(id);
  if (!entry || entry.el !== el) return;
  if (h === entry.height) return;
  el.style.height = `${h}px`;
  entry.height = h;
  // A keep-alive collapsed guest stays height-synced while hidden but must
  // not resize the window behind the collapsed preview.
  if (entry.collapsed) return;
  scheduleStackHeightUpdate(entry.pendingArrival === true);
}

function acceptAccHeightReport(id, el, h) {
  const now = Date.now();
  let throttle = accHeightThrottles.get(id);
  if (!throttle) {
    throttle = { lastAcceptedAt: 0, timer: null, pending: null };
    accHeightThrottles.set(id, throttle);
  }
  const quietMsLeft = throttle.lastAcceptedAt + ACC_HEIGHT_REPORT_MIN_MS - now;
  if (quietMsLeft <= 0) {
    if (throttle.timer) {
      clearTimeout(throttle.timer);
      throttle.timer = null;
      throttle.pending = null;
    }
    throttle.lastAcceptedAt = now;
    applyAccHeightReport(id, el, h);
    return;
  }
  // Inside the quiet window: hold the value; the newest pending wins.
  throttle.pending = h;
  if (!throttle.timer) {
    throttle.timer = setTimeout(() => {
      throttle.timer = null;
      const pending = throttle.pending;
      throttle.pending = null;
      if (pending === null) return;
      throttle.lastAcceptedAt = Date.now();
      applyAccHeightReport(id, el, pending);
    }, quietMsLeft);
  }
}

function entryLabel(raw) {
  if (/^https?:\/\//.test(raw)) {
    try {
      const u = new URL(raw);
      return u.hostname + (u.pathname !== '/' ? u.pathname : '');
    } catch (_) {
      return raw;
    }
  }
  try {
    return decodeURIComponent(raw.replace(/^file:\/\//, '').split('/').pop()) || raw;
  } catch (_) {
    return raw;
  }
}

function updateAccPreview(entry) {
  if (!entry.previewEl) return;
  entry.previewEl.textContent = entry.preview || entryLabel(entry.raw);
}

// ── Relative timestamps ─────────────────────────────────────────────────────

// Right-aligned header label from the entry's creation time ("2m", "1h").
// Refreshed by a shared 60s interval; a reload of the window re-bases the
// clock at render time (main does not persist creation timestamps).
function relTimeLabel(createdAt) {
  const s = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function updateAccTime(entry) {
  if (!entry.timeEl) return;
  entry.timeEl.textContent = relTimeLabel(entry.createdAt);
}

setInterval(() => {
  if (!inAccumulateMode) return;
  for (const entry of accEntries.values()) updateAccTime(entry);
}, 60_000);

// Collapse hides the frame and shows a two-line text preview; the header bar
// stays so the stack still scans as a list. The webview guest is kept alive
// but hidden (hideAccGuest below), so toggling is a hide/re-show + re-measure
// instead of a teardown + full webview reload — expand is instant. Tradeoff:
// every entry keeps its guest process, collapsed ones included. The preview
// keeps the last extracted text (fallback: label). Collapse state is
// persisted in main's entry list and survives a window reload.
// persist=false is for render-time initialization, which mirrors the state
// main already holds.
function setAccEntryCollapsed(entry, collapsed, { persist = true, skipHeightUpdate = false } = {}) {
  if (!entry || entry.collapsed === collapsed) return;
  entry.collapsed = collapsed;
  if (collapsed) {
    // Also ends a rehydration: the wrap is collapsed and the preview rule
    // reverts to the collapsed one.
    finishAccRehydration(entry);
    abortAccHarvest(entry); // no-op unless a harvest was in flight
    hideAccGuest(entry);
  } else {
    // A failed collapsed entry (a failed harvest, say) retries on expand.
    entry.failed = false;
    if (entry.el && entry.el.tagName === 'WEBVIEW') {
      showAccGuest(entry);
    } else {
      rehydrateAccGuest(entry);
    }
  }
  entry.wrap.classList.toggle('collapsed', collapsed);
  entry.toggleBtn.textContent = collapsed ? '▸' : '▾';
  entry.toggleBtn.title = collapsed ? 'Expand entry' : 'Collapse entry';
  entry.toggleBtn.setAttribute('aria-expanded', String(!collapsed));
  updateAccPreview(entry);
  if (persist) window.electronAPI.accumulateCollapse(entry.id, collapsed);
  // Skippable for batch callers (collapse all): each skip would otherwise
  // issue its own synchronous resizeToContent in the same tick.
  if (!skipHeightUpdate) updateStackHeight();
}

// Removing the <webview> element destroys its guest process. The error note
// swapped in for a failed entry is not a guest — leave it alone.
function teardownAccGuest(entry) {
  if (!entry.el || entry.el.tagName !== 'WEBVIEW') return;
  entry.el.remove();
  entry.el = null;
}

// Keep-alive collapse: the guest stays alive but out of sight — the same
// out-of-flow invisible box the harvest and rehydration guests use (a
// display:none webview may never load or lay out, see hideAccGuestEl), so it
// contributes nothing to the wrap, the stack measurement or the window
// sizing. Expand is then a re-show + re-measure, not a reload.
function hideAccGuest(entry) {
  const el = entry.el;
  if (!el || el.tagName !== 'WEBVIEW') return;
  hideAccGuestEl(el);
}

// Expand a keep-alive collapsed guest: re-show it and re-sync the height. A
// guest with no content evidence yet (its load was still in flight when it
// was collapsed, or it is an in-flight harvest guest being adopted) replays
// the rehydration preview swap instead of flashing a blank frame.
function showAccGuest(entry) {
  const el = entry.el;
  entry.harvest = false; // adopt an in-flight harvest guest: its measurement takes the normal path
  // No updateStackHeight here: the caller toggles the wrap's collapsed class
  // after this and re-measures, so the measurement sees the final state.
  if (entry.guestReady) {
    unhideAccGuestEl(el);
    remeasureAccGuest(entry, el);
  } else {
    beginAccRehydration(entry); // the guest is already hidden from the collapse
  }
}

// Height re-sync for a re-shown guest: reports that landed while it was
// hidden kept the element synced, but the window was not resized behind the
// collapsed preview. Same measurement the did-finish-load path runs, minus
// the preview/title extraction.
function remeasureAccGuest(entry, el) {
  el.executeJavaScript(
    '(function(){try{return Math.ceil(document.documentElement.scrollHeight)}catch(e){return 0}})()'
  ).then(h => {
    const cur = accEntries.get(entry.id);
    if (!cur || cur.el !== el || entry.collapsed) return;
    if (!Number.isFinite(h) || h <= 0 || h === entry.height) return;
    el.style.height = `${h}px`;
    entry.height = h;
    updateStackHeight();
  }).catch(() => {});
}

// A guest that must load without being seen (a collapsed arrival's preview
// harvest, a rehydrating frame kept out of sight until content arrives) keeps
// a real box — a display:none webview may never load or lay out — but is
// taken out of flow and made invisible, so it contributes nothing to the
// wrap, the stack measurement or the window sizing.
function hideAccGuestEl(el) {
  el.style.display = 'flex';
  el.style.position = 'absolute';
  el.style.visibility = 'hidden';
}

function unhideAccGuestEl(el) {
  el.style.display = '';
  el.style.position = '';
  el.style.visibility = '';
}

// Tear down a collapsed arrival's in-flight harvest guest (removal, clear,
// failure): the entry replays or expands as a plain collapsed entry after.
function abortAccHarvest(entry) {
  if (!entry.harvest) return;
  entry.harvest = false;
  teardownAccGuest(entry);
}

// While a fresh or re-attached guest (a re-attached webview reloads its src)
// has no content yet, the wrap would show a blank white frame at the old
// height. Instead the guest loads hidden and the two-line preview stays
// visible in its place; the first content evidence — the did-finish-load
// measurement resolving — swaps them. The timer is the fallback: a
// blank-but-present frame beats a preview that never gives way.
const ACC_REHYDRATE_SWAP_MS = 5000;

function beginAccRehydration(entry) {
  if (!entry || entry.collapsed || !entry.el || entry.el.tagName !== 'WEBVIEW') return;
  entry.wrap.classList.add('acc-rehydrating');
  hideAccGuestEl(entry.el);
  if (entry.rehydrateTimer) clearTimeout(entry.rehydrateTimer);
  entry.rehydrateTimer = setTimeout(() => {
    entry.rehydrateTimer = null;
    finishAccRehydration(entry);
  }, ACC_REHYDRATE_SWAP_MS);
}

function finishAccRehydration(entry) {
  if (!entry) return;
  if (entry.rehydrateTimer) {
    clearTimeout(entry.rehydrateTimer);
    entry.rehydrateTimer = null;
  }
  entry.wrap.classList.remove('acc-rehydrating');
  if (entry.el && entry.el.tagName === 'WEBVIEW') unhideAccGuestEl(entry.el);
}

// A rebuilt or re-attached webview reloads its src and comes back at 100%;
// re-apply the entry's zoom factor if one was set (1 is the default, nothing
// to re-apply).
function applyAccEntryZoom(entry) {
  if (entry && entry.el && entry.el.tagName === 'WEBVIEW' &&
      entry.zoomFactor && entry.zoomFactor !== 1) {
    entry.el.setZoomFactor(entry.zoomFactor);
  }
}

// Rebuild the webview with the entry's resolved src. Height starts from the
// last measured value (or the default) and the did-finish-load measurement
// re-runs on the new element — which re-installs the height watcher — so
// rehydration is the initial load path again. Only guestless entries get
// here (first expand of a collapsed arrival/harvest, failure retry): a
// keep-alive collapsed guest is re-shown by showAccGuest instead.
function rehydrateAccGuest(entry) {
  if (!entry) return;
  if (entry.el) {
    // Not a live guest (a failed entry's error note): clear the way for the
    // rebuilt one.
    if (entry.el.tagName === 'WEBVIEW') return;
    entry.el.remove();
    entry.el = null;
  }
  entry.guestReady = false;
  const el = createAccEntry(entry.id, entry.kind, entry.url, entry.raw);
  if (entry.height) el.style.height = `${entry.height}px`;
  entry.el = el;
  entry.wrap.insertBefore(el, entry.previewEl);
  applyAccEntryZoom(entry);
  // The fresh guest is blank until its load lands: keep the preview visible
  // in its place until the first content evidence (or the fallback timer).
  beginAccRehydration(entry);
  if (entry.src) {
    el.setAttribute('src', entry.src);
  } else {
    // Src not resolved yet (collapsed before the markdown round trip landed);
    // resolve it now, the same thing the initial load path does.
    resolveEntrySrc(entry.kind, entry.url, entry.raw).then(src => {
      entry.src = src;
      if (accEntries.get(entry.id)?.el === el) el.setAttribute('src', src);
    }).catch(() => markAccEntryFailed(entry.id, entry.raw));
  }
}

// collapsed is the entry's initial state, decided by main (persisted state on
// bootstrap/restore, "arrive collapsed once the stack is non-empty" on push).
// growOnly marks a live arrival (an onAccumulateUrl push): the window may
// grow to fit the stack but never shrink because of this entry.
function addAccumulateEntry(id, resolvedUrl, raw, { scrollToTop = true, collapsed = false, growOnly = false } = {}) {
  const kind = classifyEntry(raw);
  // A collapsed arrival still creates a guest — hidden, purely to harvest the
  // title + preview (no guest means no did-finish-load extraction, so the
  // preview would show the filename forever). The harvest guest is torn down
  // once extraction lands (see createAccEntry), so steady-state collapsed
  // entries still have no guest.
  const el = createAccEntry(id, kind, resolvedUrl, raw);
  const wrap = document.createElement('div');
  wrap.className = 'acc-entry-wrap';
  // The wrap carries the id, not the guest: insertAccEntryWrap anchors on
  // this dataset (a collapsed entry's harvest guest is transient).
  wrap.dataset.entryId = String(id);

  const header = document.createElement('div');
  header.className = 'acc-entry-header';
  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'acc-toggle-btn';
  toggleBtn.title = 'Collapse entry';
  toggleBtn.textContent = '▾';
  toggleBtn.setAttribute('aria-expanded', 'true');
  const title = document.createElement('span');
  title.className = 'acc-entry-title';
  title.textContent = entryLabel(raw);
  title.title = raw;
  // Chevron-only toggle: the title is not a toggle — clicking it copies the
  // path/URL its tooltip advertises, with the same tooltip feedback the
  // titlebar label shows.
  title.addEventListener('click', (e) => {
    e.stopPropagation();
    copyTextWithFeedback(titleCopyText(raw), e);
  });
  const time = document.createElement('span');
  time.className = 'acc-entry-time';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'acc-close-btn';
  closeBtn.title = 'Close entry';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation(); // the chevron toggles; ✕ must not
    removeAccEntry(id);
  });
  header.append(toggleBtn, title, time, closeBtn);
  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setAccEntryCollapsed(accEntries.get(id), !accEntries.get(id).collapsed);
  });
  // Any click in the frame or header: see makeAccActive. (Focus on the
  // webview guest is wired in createAccEntry, so rehydrated guests get it.)
  wrap.addEventListener('click', () => makeAccActive(id));

  const preview = document.createElement('div');
  preview.className = 'acc-entry-preview';
  preview.textContent = entryLabel(raw); // upgraded to content text on load

  wrap.append(header, el, preview);
  accEntries.set(id, {
    id, el, wrap, raw, url: resolvedUrl, kind,
    collapsed, harvest: collapsed, preview: null, previewEl: preview, toggleBtn, titleEl: title, timeEl: time,
    createdAt: Date.now(),
    src: null, height: null, pendingArrival: growOnly,
    zoomFactor: null, // set by applyZoom in accumulate mode
    guestReady: false, // set by the did-finish-load measurement (content evidence)
  });
  accMaxId = Math.max(accMaxId, id);
  activeAccId = id; // newest entry is active until something else is interacted with
  updateAccTime(accEntries.get(id));
  stack.prepend(wrap);
  if (collapsed) {
    // Arrive collapsed: the guest loads hidden (no render, no layout
    // footprint — see hideAccGuestEl) until the extraction lands. Expanding
    // before then adopts this guest instead of creating a second one.
    hideAccGuestEl(el);
    el.style.height = '0px';
    wrap.classList.add('collapsed');
    toggleBtn.textContent = '▸';
    toggleBtn.title = 'Expand entry';
    toggleBtn.setAttribute('aria-expanded', 'false');
  }
  toggleStackEmpty();
  resolveEntrySrc(kind, resolvedUrl, raw).then(src => {
    const entry = accEntries.get(id);
    if (!entry) return;
    entry.src = src;
    if (el && entry.el === el) el.setAttribute('src', src);
  }).catch(() => markAccEntryFailed(id, raw));
  if (scrollToTop) noteArrivalScroll(); // respects reading position (pill when suppressed)
  updateStackHeight({ growOnly });
  return el;
}

// ── Undo toast for Clear / per-entry close ──────────────────────────────────

// Removed entries are kept in memory (with their wrap, collapse state and
// preview) until the toast times out; Undo replays them into the stack and
// back into main's entry list. No confirmation dialog.
const UNDO_TIMEOUT_MS = 6000;
const undoToast = document.getElementById('undo-toast');
const undoToastMsg = document.getElementById('undo-toast-msg');
const undoToastBtn = document.getElementById('undo-toast-btn');
let undoTimer = null;
let pendingUndo = null; // Map id -> removed entry, live while the toast is up
// True while every entry in pendingUndo came from Clear calls (no mixed-in
// per-entry removals), which changes the wording ("Cleared N entries").
let undoAllCleared = false;

function discardUndo() {
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = null;
  pendingUndo = null;
  undoAllCleared = false;
  undoToast.classList.remove('visible');
}

// entries merge into pendingUndo, so the message describes the accumulated
// buffer (what Undo would actually restore), not just the latest action.
// fromClear marks a Clear batch; removals pass their per-entry wording.
function showUndoToast(message, entries, { fromClear = false } = {}) {
  const wasEmpty = !pendingUndo || pendingUndo.size === 0;
  if (!pendingUndo) pendingUndo = new Map();
  for (const entry of entries) pendingUndo.set(entry.id, entry);
  undoAllCleared = fromClear && (wasEmpty || undoAllCleared);
  const count = pendingUndo.size;
  if (count === 1) undoToastMsg.textContent = message;
  else if (undoAllCleared) undoToastMsg.textContent = `Cleared ${count} entries`;
  else undoToastMsg.textContent = `Restore ${count} entries`;
  undoToast.classList.add('visible');
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = setTimeout(discardUndo, UNDO_TIMEOUT_MS);
}

// Re-insert a restored entry's wrap, keeping the stack's newest-first order
// (including around entries that arrived after the removal). Collapse state
// survives on the kept entry object; a re-attached webview reloads its src,
// which is the same content it had.
function insertAccEntryWrap(entry) {
  accEntries.set(entry.id, entry);
  // A re-attached webview reloads its src (blank frame until it lands), so an
  // expanded entry replays the expand-time preview swap while it loads.
  applyAccEntryZoom(entry);
  beginAccRehydration(entry);
  let anchor = null;
  for (const wrap of stack.querySelectorAll('.acc-entry-wrap')) {
    if (Number(wrap.dataset.entryId) < entry.id) { anchor = wrap; break; }
  }
  if (anchor) {
    stack.insertBefore(entry.wrap, anchor);
  } else {
    // Older than everything in the stack: it belongs at the bottom, after the
    // newest wrap — prepending would put it above newer entries.
    const wraps = stack.querySelectorAll('.acc-entry-wrap');
    if (wraps.length) stack.insertBefore(entry.wrap, wraps[wraps.length - 1].nextSibling);
    else stack.prepend(entry.wrap);
  }
}

function restoreAccEntries() {
  const removed = pendingUndo ? [...pendingUndo.values()] : [];
  discardUndo();
  if (!removed.length) return;
  // Ascending: insertAccEntryWrap anchors on the first wrap with a smaller id,
  // so rebuilding oldest→newest lands every entry before the first newer one
  // (descending would fall through to the oldest-first prepend).
  for (const entry of removed.sort((a, b) => a.id - b.id)) insertAccEntryWrap(entry);
  toggleStackEmpty();
  window.electronAPI.accumulateRestore(
    removed.map(({ id, url, raw, collapsed }) => ({ id, url, raw, collapsed }))
  );
  const newest = newestAccEntry();
  if (newest) updateTitle(newest.url, newest.raw);
  updateStackHeight();
}

undoToastBtn.addEventListener('click', restoreAccEntries);

function removeAccEntry(id) {
  const entry = accEntries.get(id);
  if (!entry) return;
  abortAccHarvest(entry);
  entry.wrap.remove();
  accEntries.delete(id);
  toggleStackEmpty();
  window.electronAPI.accumulateRemove(id);
  showUndoToast(`Removed ${entryLabel(entry.raw)}`, [entry]);
  const newest = newestAccEntry();
  if (newest) updateTitle(newest.url, newest.raw);
  else titlebarLabel.textContent = 'HTML Viewer';
  updateStackHeight();
}

function clearAccEntries() {
  if (accEntries.size === 0) return;
  const removed = [...accEntries.values()];
  for (const entry of removed) {
    abortAccHarvest(entry);
    entry.wrap.remove();
  }
  accEntries.clear();
  setAccKbFocus(null); // the focus ring wrap was just removed
  toggleStackEmpty();
  window.electronAPI.accumulateClear();
  showUndoToast(
    `Cleared ${removed.length} ${removed.length === 1 ? 'entry' : 'entries'}`,
    removed,
    { fromClear: true }
  );
  titlebarLabel.textContent = 'HTML Viewer';
  updateStackHeight();
}

clearStackBtn.addEventListener('click', clearAccEntries);

// ── Collapse all ────────────────────────────────────────────────────────────

const collapseAllBtn = document.getElementById('collapse-all-btn');

function collapseAllAccEntries() {
  if (!inAccumulateMode || accEntries.size === 0) return;
  let changed = false;
  for (const entry of accEntries.values()) {
    if (!entry.collapsed) {
      // persist=false because accumulateCollapseAll reports the batch once;
      // skipHeightUpdate so the loop issues no per-entry resizes — the
      // single updateStackHeight after the loop covers all of them.
      setAccEntryCollapsed(entry, true, { persist: false, skipHeightUpdate: true });
      changed = true;
    }
  }
  if (changed) {
    window.electronAPI.accumulateCollapseAll();
    updateStackHeight();
  }
}

collapseAllBtn.addEventListener('click', collapseAllAccEntries);

function markAccEntryFailed(id, raw) {
  const entry = accEntries.get(id);
  if (!entry || entry.failed) return;
  entry.failed = true;
  entry.harvest = false;
  finishAccRehydration(entry);
  // A collapsed entry has no element to swap: a hidden harvest guest goes
  // with it (it stays collapsed on the filename preview and retries on
  // expand).
  if (entry.collapsed) {
    teardownAccGuest(entry);
  } else if (entry.el) {
    const note = document.createElement('div');
    note.className = 'acc-entry-error';
    note.textContent = `Could not load: ${raw}`;
    entry.el.replaceWith(note);
    entry.el = note;
  }
  updateStackHeight();
}

function enterAccumulateMode() {
  if (inAccumulateMode) return;
  inAccumulateMode = true;
  webview.style.display = 'none';
  notFound.style.display = 'none';
  stack.classList.add('active');
  clearStackBtn.style.display = '';
  collapseAllBtn.style.display = '';
  layoutToggleBtn.style.display = '';
  toggleStackEmpty();
}

// Tear the stack UI down and return to the single replaceable page. Entries'
// ids are monotonic from main, so accMaxId is deliberately kept: a later
// convert back to accumulate can't resurrect stale ids.
function exitAccumulateMode() {
  if (!inAccumulateMode) return;
  inAccumulateMode = false;
  discardUndo(); // a pending Clear/close undo is dropped with the stack
  if (stackHeightTimer) {
    clearTimeout(stackHeightTimer);
    stackHeightTimer = null;
  }
  stackHeightGrowOnly = false;
  if (stackRemeasureTimer) {
    clearTimeout(stackRemeasureTimer);
    stackRemeasureTimer = null;
  }
  stackRemeasureBudget = 0;
  lastStackHeightRequest = null;
  setAccKbFocus(null); // the focus ring wrap was just removed
  for (const entry of accEntries.values()) entry.wrap.remove();
  accEntries.clear();
  toggleStackEmpty();
  stack.classList.remove('active', 'grid');
  layoutToggleBtn.textContent = 'Grid';
  layoutToggleBtn.title = 'Switch to grid layout';
  clearStackBtn.style.display = 'none';
  collapseAllBtn.style.display = 'none';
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
    addAccumulateEntry(entry.id, entry.url, entry.raw, {
      scrollToTop: false,
      collapsed: Boolean(entry.collapsed),
    });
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

window.electronAPI.onAccumulateUrl(async (entry) => {
  if (!entry || typeof entry.id !== 'number') return;
  if (entry.id <= accMaxId) return; // already rendered via bootstrap
  enterAccumulateMode();
  hideNotFound();
  updateTitle(entry.url, entry.raw);
  addAccumulateEntry(entry.id, entry.url, entry.raw, {
    collapsed: Boolean(entry.collapsed),
    growOnly: true,
  });
  // If we're in shrunken state, expand back
  await expandFromCorner();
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
  if (!e.isMainFrame) return; // a subframe (ad/tracker) failing is not the page failing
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
  await expandFromCorner();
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

function nextZoomFactor(direction, current) {
  if (direction === 'in')    return Math.min(ZOOM_MAX, Math.round((current + ZOOM_STEP) * 10) / 10);
  if (direction === 'out')   return Math.max(ZOOM_MIN, Math.round((current - ZOOM_STEP) * 10) / 10);
  return 1.0;
}

function applyZoom(direction) {
  // Accumulate mode: zoom the active entry's guest (the hidden replace-mode
  // webview would be a silent no-op). Collapsed/failed entries skip it: the
  // collapsed keep-alive guest is hidden, so zooming it would still be a
  // visual no-op. The factor is kept on the entry and re-applied when a
  // rehydrated or restored guest is (re)built — see applyAccEntryZoom.
  if (inAccumulateMode) {
    const entry = activeAccEntry();
    const el = entry && entry.el;
    // A collapsed entry's keep-alive guest is hidden — zooming it would still
    // be a visual no-op. Say so instead of doing nothing silently — same
    // tooltip as the copy feedback, centered in the window since keyboard
    // zoom has no click to anchor to.
    if (!el || el.tagName !== 'WEBVIEW' || entry.collapsed) {
      showCopyTooltip('Zoom unavailable — entry is collapsed',
        Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2), 1500);
      return;
    }
    const next = nextZoomFactor(direction, el.getZoomFactor());
    el.setZoomFactor(next);
    entry.zoomFactor = next;
    return;
  }
  webview.setZoomFactor(nextZoomFactor(direction, webview.getZoomFactor()));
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

// Every entry owns a watcher in main, so a file change arrives with the ids
// of every entry viewing that file. Context-menu Reload passes the single
// entry it was raised on; a bare url match (no id) picks the newest
// occurrence, since the same file can be accumulated more than once.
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
  if (entry.collapsed) {
    // Refresh the stored src so the next expand loads fresh content (a url
    // entry's src is unchanged, so expand is the reload). A keep-alive
    // collapsed guest is reloaded hidden right here, so expand re-shows the
    // fresh content instead of a stale frame; a guestless collapsed entry
    // (post-harvest teardown) picks the refreshed src up on rehydration.
    if (entry.kind !== 'url') {
      try {
        entry.src = await resolveEntrySrc(entry.kind, entry.url, entry.raw);
      } catch (_) {
        markAccEntryFailed(entry.id, entry.raw);
        return;
      }
    }
    if (entry.el && entry.el.tagName === 'WEBVIEW') {
      entry.guestReady = false;
      if (entry.kind === 'url') {
        entry.el.reload();
      } else {
        entry.el.setAttribute('src', entry.src);
      }
    }
    showReloadToast(message);
    return;
  }
  if (!entry.el || entry.el.tagName !== 'WEBVIEW') return;
  const el = entry.el; // captured before the await: a collapse during the markdown resolve tears the guest down (entry.el becomes null)
  if (entry.kind === 'url') {
    entry.guestReady = false; // collapse mid-reload replays the preview swap on expand
    el.reload();
  } else {
    try {
      const src = await resolveEntrySrc(entry.kind, entry.url, entry.raw);
      entry.src = src;
      if (accEntries.get(entry.id)?.el === el) {
        entry.guestReady = false;
        el.setAttribute('src', src);
      }
    } catch (_) {
      markAccEntryFailed(entry.id, entry.raw);
      return;
    }
  }
  showReloadToast(message);
}

window.electronAPI.onReload(({ filePath, url, entryId, entryIds } = {}) => {
  const message = filePath
    ? `Reloaded. ${filePath} changed on disk.`
    : 'Reloaded. File changed on disk.';
  if (inAccumulateMode) {
    // Watcher path: reload every entry viewing the changed file. An empty
    // list means the owning entries are already gone — nothing to do.
    if (Array.isArray(entryIds)) {
      for (const id of entryIds) {
        const entry = accEntries.get(id);
        if (entry) reloadAccEntry(entry, message);
      }
      return;
    }
    // Context-menu path: the entry the menu was raised on.
    const entry = findAccEntry({ entryId, url });
    if (entry) {
      if (typeof entryId === 'number') setActiveAccEntry(entry.id);
      reloadAccEntry(entry, message);
      return;
    }
    // Menu accelerator path: the active entry, falling back to the newest.
    const active = activeAccEntry();
    if (active) reloadAccEntry(active, message);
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

// ── Keyboard navigation of the stack ────────────────────────────────────────

// These shortcuts belong to the stack chrome: j/k (and arrows) move a focus
// ring between entry headers, Space/Enter toggles the focused entry, Cmd+W /
// Backspace closes it. A webview guest is a separate process — when it holds
// focus, host-window keydown never fires — and an explicit activeElement
// guard covers the moment focus sits on the <webview> element itself.
let kbFocusId = null;

function setAccKbFocus(id, { scroll = true } = {}) {
  const prev = kbFocusId !== null ? accEntries.get(kbFocusId) : null;
  if (prev) prev.wrap.classList.remove('kb-focus');
  kbFocusId = null;
  if (id === null) return;
  const entry = accEntries.get(id);
  if (!entry) return;
  kbFocusId = id;
  entry.wrap.classList.add('kb-focus');
  if (scroll) entry.wrap.scrollIntoView({ block: 'nearest' });
}

function kbFocusedEntry() {
  if (kbFocusId === null) return null;
  const entry = accEntries.get(kbFocusId);
  if (!entry) kbFocusId = null; // stale (removed/cleared) — treat as none
  return entry || null;
}

// Stack order is newest-first on screen; ids are monotonic, so sorting by id
// descending reproduces the DOM order (insertAccEntryWrap keeps it).
function moveAccKbFocus(delta) {
  const order = [...accEntries.values()].sort((a, b) => b.id - a.id);
  if (!order.length) return;
  let idx = order.findIndex((e) => e.id === kbFocusId);
  if (idx === -1) idx = 0; // nothing focused yet: start at the newest entry
  else idx = Math.min(order.length - 1, Math.max(0, idx + delta));
  setAccKbFocus(order[idx].id);
}

window.addEventListener('keydown', (e) => {
  if (!inAccumulateMode || accEntries.size === 0) return;
  const target = e.target;
  // Text-entry targets keep every key for themselves.
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
                 target.isContentEditable)) return;
  if (document.activeElement && document.activeElement.tagName === 'WEBVIEW') return;
  const navKey = e.key === 'j' || e.key === 'ArrowDown' ||
                 e.key === 'k' || e.key === 'ArrowUp';
  // Space/Enter/Backspace keep their native meaning on a focused button
  // (chevron, ✕, Clear, Undo, ...); j/k and the arrows work regardless of
  // button focus, so clicking a chevron or ✕ never strands navigation.
  if (!navKey && target && target !== document.body &&
      target.tagName === 'BUTTON') return;

  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'w') {
    const entry = kbFocusedEntry();
    if (entry) {
      e.preventDefault(); // no Cmd+W accelerator exists in the menu; keep it that way
      removeAccEntry(entry.id);
    }
    return;
  }
  // Cmd+R, Cmd+G and the zoom shortcuts are handled by the menu accelerators
  // and the other keydown listener — anything else modified is left alone.
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault();
    moveAccKbFocus(1);
  } else if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault();
    moveAccKbFocus(-1);
  } else if (e.key === ' ' || e.key === 'Enter') {
    const entry = kbFocusedEntry();
    if (entry) {
      e.preventDefault();
      setAccEntryCollapsed(entry, !entry.collapsed);
    }
  } else if (e.key === 'Backspace') {
    const entry = kbFocusedEntry();
    if (entry) {
      e.preventDefault();
      removeAccEntry(entry.id);
    }
  }
});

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
      const entry = activeAccEntry();
      if (entry) reloadAccEntry(entry, 'Reloaded.');
    } else {
      webview.reload();
    }
  }
});

// ── Expand from corner ─────────────────────────────────────────────────────

// Restore the saved bounds and the content view (stack or replace webview).
// Shared by the overlay click and by arrivals that land while shrunk to the
// corner — an arrival must grow the window back into a visible page, not a
// blank one with the overlay hidden.
async function expandFromCorner() {
  if (!savedBounds) return;

  await window.electronAPI.expandWindow(savedBounds);

  expandOverlay.classList.remove('visible');
  if (inAccumulateMode) stack.classList.add('active');
  else webview.style.display = '';
  shrinkBtn.style.display = '';
  savedBounds = null;
}

expandOverlay.addEventListener('click', () => expandFromCorner());
