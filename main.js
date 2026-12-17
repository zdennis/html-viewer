'use strict';

const { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, nativeImage, screen, shell } = require('electron');
const path = require('path');
const url = require('url');
const fs = require('fs');
const githubMarkdownCss = fs.readFileSync(
  path.join(__dirname, 'node_modules', 'github-markdown-css', 'github-markdown.css'),
  'utf8'
);

const RECENT_MAX = 10;

let mainWindow = null;
let targetUrl = null;
let rawTarget = null;
// Accumulate mode lives with the running session's process: the invocation that
// starts the session sets it, and later invocations delivered through the
// single-instance lock accumulate instead of replacing. Accumulate is the
// default; --replace opts a session (or one invocation) out. Not persisted, so
// once the window closes a fresh invocation starts a fresh session.
let accumulateMode = true;
// Entries accumulate oldest→newest; each carries a monotonic id so a renderer
// that boots mid-session (get-url) can dedupe against pushes it already got,
// plus the entry's collapse state (persisted here, owned by the renderer's
// toggles — a window reload boots the stack back with it).
let accumulateEntries = [];
let accumulateSeq = 0;

// ── Navigation history ─────────────────────────────────────────────────────

const navHistory = [];   // array of { url, raw }
let navIndex = -1;       // current position in history

function navState() {
  return { canBack: navIndex > 0, canForward: navIndex < navHistory.length - 1 };
}

function pushNav(resolved, raw) {
  // Truncate forward history when a new file is loaded
  navHistory.splice(navIndex + 1);
  navHistory.push({ url: resolved, raw });
  navIndex = navHistory.length - 1;
}

function sendNavState() {
  if (mainWindow) mainWindow.webContents.send('nav-state', navState());
}

// ── CLI arg helpers ────────────────────────────────────────────────────────

// Pure string helpers live in arg-parsing.js so they can be tested under
// plain Node (test/arg-parsing.js); this file only wires them up.
const {
  parseExitAfterDelay,
  parseAccumulate,
  parseReplace,
  parseSessionName,
  parseFileArg,
  parseListDisplays,
  parseFocus,
  parseDisplayIndex,
} = require('./arg-parsing');

const sessionName = parseSessionName(process.argv);

// Set during app.whenReady when --display names a valid display; createWindow
// centers the new window in that display's workArea. Index maps to
// screen.getAllDisplays() order, the same order --list-displays prints.
let preferredDisplayIndex = null;

// Window launches do not steal keyboard focus by default: the window shows
// inactive (showInactive) and the app is not activated. --focus opts back
// into the classic launch behavior (window shown focused, app activated).
let focusOnLaunch = false;

// One plain line per connected display, in screen.getAllDisplays() order (the
// order --display indexes into). Scriptable: no headers, no color.
function printDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  screen.getAllDisplays().forEach((display, index) => {
    const { x, y, width, height } = display.bounds;
    const { width: wx, height: wy } = display.workArea;
    const primary = display.id === primaryId ? 'primary' : '        ';
    const label = display.label ? ` ${display.label}` : '';
    console.log(`${index}: ${primary} x=${x} y=${y} ${width}x${height} (work ${wx}x${wy})${label}`);
  });
}

// Validate --display against the connected displays. Exits the app on an
// invalid or out-of-range index; returns the index (or null) otherwise.
function resolveDisplayIndex(userArgs) {
  const requested = parseDisplayIndex(userArgs);
  if (requested === null) return null;
  const displayCount = screen.getAllDisplays().length;
  if (Number.isNaN(requested) || requested >= displayCount) {
    const valid = Array.from({ length: displayCount }, (_, i) => i).join(', ');
    console.error(`Invalid --display index. Valid indices: ${valid} (run --list-displays to list displays).`);
    app.exit(1);
    return undefined;
  }
  return requested;
}

// ── Recent files (manual JSON, no electron-store) ──────────────────────────

function recentFilePath() {
  return path.join(app.getPath('userData'), 'recent.json');
}

function loadRecent() {
  try {
    const data = fs.readFileSync(recentFilePath(), 'utf8');
    return JSON.parse(data);
  } catch (_) {
    return [];
  }
}

function saveRecent(list) {
  try {
    fs.writeFileSync(recentFilePath(), JSON.stringify(list, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to save recent files:', e);
  }
}

function addRecent(entry) {
  let list = loadRecent();
  // Remove duplicates
  list = list.filter(item => item !== entry);
  list.unshift(entry);
  if (list.length > RECENT_MAX) list = list.slice(0, RECENT_MAX);
  saveRecent(list);
  return list;
}

// ── URL helpers ────────────────────────────────────────────────────────────

function resolveTarget(raw) {
  if (!raw) return null;
  // Already a URL with a scheme
  if (/^[a-zA-Z][a-zA-Z0-9+\-.]*:\/\//.test(raw)) return raw;
  // Treat as file path
  const abs = path.resolve(raw);
  return url.pathToFileURL(abs).href;
}

// ── Menu builder ───────────────────────────────────────────────────────────

function buildMenu() {
  const recent = loadRecent();

  const recentItems = recent.length
    ? [
        ...recent.map(entry => ({
          label: entry.length > 60 ? '…' + entry.slice(-57) : entry,
          click() {
            openTarget(entry);
          },
        })),
        { type: 'separator' },
        {
          label: 'Clear Recent Files',
          click() {
            saveRecent([]);
            buildMenu();
          },
        },
      ]
    : [{ label: 'No Recent Files', enabled: false }];

  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'Recent Files',
          submenu: recentItems,
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...(process.env.NODE_ENV === 'development' || process.argv.includes('--dev')
          ? [
              {
                label: 'Toggle DevTools',
                accelerator: 'CmdOrCtrl+Option+I',
                click(_, win) {
                  if (win) win.webContents.toggleDevTools();
                },
              },
            ]
          : []),
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click(_, win) {
            if (win) win.webContents.send('reload-webview');
          },
        },
        {
          label: 'Toggle Grid Layout',
          accelerator: 'CmdOrCtrl+G',
          // Renderer ignores this outside accumulate mode; a menu accelerator
          // (not a host-window keydown) so it works while an entry has focus.
          click(_, win) {
            if (win) win.webContents.send('toggle-grid');
          },
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        {
          label: 'Toggle Window Visibility',
          accelerator: 'Command+Alt+\'',
          click() {
            const wins = BrowserWindow.getAllWindows();
            const anyVisible = wins.some(w => w.isVisible());
            wins.forEach(w => anyVisible ? w.hide() : w.show());
          },
        },
        { type: 'separator' },
        {
          label: 'Actual Size',
          accelerator: 'CmdOrCtrl+0',
          click() { if (mainWindow) mainWindow.webContents.send('zoom', 'reset'); },
        },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+Plus',
          click() { if (mainWindow) mainWindow.webContents.send('zoom', 'in'); },
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click() { if (mainWindow) mainWindow.webContents.send('zoom', 'out'); },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── File watcher ───────────────────────────────────────────────────────────

// One watcher per unique local path: in accumulate mode every local-file entry
// is watched, and a change reloads every entry viewing that file (the same
// file can be accumulated more than once). Replace mode watches the single
// current target.
const fileWatchers = new Map(); // abs path -> fs.FSWatcher

function isLocalPath(raw) {
  return raw && !/^[a-zA-Z][a-zA-Z0-9+\-.]*:\/\//.test(raw);
}

function watchFile(abs) {
  if (fileWatchers.has(abs)) return;
  try {
    fileWatchers.set(abs, fs.watch(abs, () => notifyFileChanged(abs)));
  } catch (_) {}
}

function notifyFileChanged(abs) {
  if (!mainWindow) return;
  if (accumulateMode) {
    const resolved = url.pathToFileURL(abs).href;
    const entryIds = accumulateEntries
      .filter(entry => entry.url === resolved)
      .map(entry => entry.id);
    mainWindow.webContents.send('reload-webview', { filePath: abs, url: resolved, entryIds });
  } else {
    mainWindow.webContents.send('reload-webview', { filePath: abs, url: targetUrl });
  }
}

// Reconcile the watcher set with whatever currently wants one: the entries in
// accumulate mode, the current target in replace mode.
function syncFileWatchers() {
  const wanted = new Set();
  if (accumulateMode) {
    for (const entry of accumulateEntries) {
      if (isLocalPath(entry.raw)) wanted.add(path.resolve(entry.raw));
    }
  } else if (isLocalPath(rawTarget)) {
    wanted.add(path.resolve(rawTarget));
  }
  for (const [abs, watcher] of fileWatchers) {
    if (!wanted.has(abs)) {
      watcher.close();
      fileWatchers.delete(abs);
    }
  }
  for (const abs of wanted) watchFile(abs);
}

// ── Window management ──────────────────────────────────────────────────────

function loadUrlInWindow(raw, isNavigation = false) {
  const resolved = resolveTarget(raw);
  if (!resolved) return;
  targetUrl = resolved;
  rawTarget = raw;
  syncFileWatchers();
  if (!isNavigation) {
    pushNav(resolved, raw);
    addRecent(raw);
    buildMenu();
  }
  if (mainWindow) {
    mainWindow.webContents.send('load-url', { url: resolved, raw });
    sendNavState();
  }
}

// Prepend a target to the running session's accumulate stack. The single-slot
// file watcher follows the newest target, matching replace mode; nav history
// does not apply — the stack is not a visit history.
function accumulateInWindow(raw) {
  const resolved = resolveTarget(raw);
  if (!resolved) return;
  targetUrl = resolved;
  rawTarget = raw;
  syncFileWatchers();
  addRecent(raw);
  buildMenu();
  // New entries arrive collapsed once the stack is non-empty, so a multi-entry
  // session reads as a collapsed-preview list; the first entry expands.
  const entry = {
    id: ++accumulateSeq,
    url: resolved,
    raw,
    collapsed: accumulateEntries.length > 0,
  };
  accumulateEntries.push(entry);
  if (mainWindow) mainWindow.webContents.send('accumulate-url', entry);
}

// Convert a running replace-mode session: the page it currently shows becomes
// the bottom entry of the stack. With nothing loaded yet the stack starts
// empty. An explicit --accumulate must not be silently dropped (Q2/Q9), so a
// flag-only invocation converts and adds nothing.
function convertToAccumulate() {
  if (accumulateMode) return;
  accumulateMode = true;
  if (targetUrl) {
    accumulateEntries.push({
      id: ++accumulateSeq,
      url: targetUrl,
      raw: rawTarget,
      collapsed: accumulateEntries.length > 0,
    });
  }
  syncFileWatchers();
  if (mainWindow) {
    mainWindow.webContents.send('accumulate-mode', { entries: accumulateEntries });
  }
}

// Convert a running accumulate session to replace mode: the newest entry's
// page becomes the single replaceable page. With nothing in the stack the
// window is just blank until content arrives. An explicit --replace must not
// be silently dropped.
function convertToReplace() {
  if (!accumulateMode) return;
  accumulateMode = false;
  accumulateEntries = [];
  syncFileWatchers();
  if (mainWindow) {
    mainWindow.webContents.send('replace-mode');
  }
}

function openTarget(raw) {
  if (accumulateMode) accumulateInWindow(raw);
  else loadUrlInWindow(raw);
}

// After an entry is closed or the stack cleared, the context-menu target
// follows the newest remaining entry (Q6); the per-entry watchers are
// reconciled by syncFileWatchers as part of that.
function retargetAccumulate() {
  const newest = accumulateEntries[accumulateEntries.length - 1] || null;
  if (newest) {
    targetUrl = newest.url;
    rawTarget = newest.raw;
  } else {
    targetUrl = null;
    rawTarget = null;
  }
  syncFileWatchers();
}

function createWindow(initialTarget) {
  BrowserWindow.getAllWindows().forEach(w => w.show());

  let workArea;
  let width = 900;
  let height = 700;
  if (preferredDisplayIndex !== null) {
    // --display <n>: center within that display's workArea (workArea x/y can
    // be negative — a monitor left of the primary). Clamp the default size to
    // the workArea so a small display still gets a fully on-screen window.
    workArea = screen.getAllDisplays()[preferredDisplayIndex].workArea;
    width = Math.min(width, workArea.width);
    height = Math.min(height, workArea.height);
  } else {
    const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize;
    workArea = { x: 0, y: 0, width: sw, height: sh };
  }

  // Resolve before the window loads so get-url IPC finds it immediately
  if (initialTarget) {
    targetUrl = resolveTarget(initialTarget);
    rawTarget = initialTarget;
    syncFileWatchers();
    addRecent(initialTarget);
    buildMenu();
    if (accumulateMode) {
      accumulateEntries.push({
        id: ++accumulateSeq,
        url: targetUrl,
        raw: initialTarget,
        collapsed: accumulateEntries.length > 0,
      });
    } else {
      pushNav(targetUrl, initialTarget);
    }
  }

  mainWindow = new BrowserWindow({
    width,
    height,
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    alwaysOnTop: true,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 8, y: 8 },
    // Default (no --focus): defer showing so the window can be shown
    // inactive on ready-to-show instead of activating the app on launch.
    show: focusOnLaunch,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  if (!focusOnLaunch) {
    mainWindow.once('ready-to-show', () => {
      if (mainWindow) mainWindow.showInactive();
    });
  } else {
    // A detached CLI spawn does not activate the app on its own; --focus is
    // an explicit ask, so force activation.
    mainWindow.once('ready-to-show', () => {
      app.focus({ steal: true });
    });
  }

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.once('did-finish-load', () => sendNavState());

  mainWindow.webContents.on('did-attach-webview', (event, webContents) => {
    webContents.on('will-navigate', (e, url) => {
      if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        e.preventDefault();
        shell.openExternal(url);
      }
    });
    webContents.setWindowOpenHandler(({ url }) => {
      if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ── IPC handlers ───────────────────────────────────────────────────────────

ipcMain.handle('get-url', () => ({
  url: targetUrl,
  raw: rawTarget,
  navState: navState(),
  sessionName,
  accumulate: accumulateMode,
  entries: accumulateMode ? accumulateEntries : [],
}));

ipcMain.handle('nav-back', () => {
  if (navIndex <= 0) return;
  navIndex--;
  const { url, raw } = navHistory[navIndex];
  targetUrl = url;
  rawTarget = raw;
  if (mainWindow) {
    mainWindow.webContents.send('load-url', { url, raw });
    sendNavState();
  }
});

ipcMain.handle('nav-forward', () => {
  if (navIndex >= navHistory.length - 1) return;
  navIndex++;
  const { url, raw } = navHistory[navIndex];
  targetUrl = url;
  rawTarget = raw;
  if (mainWindow) {
    mainWindow.webContents.send('load-url', { url, raw });
    sendNavState();
  }
});

ipcMain.handle('get-nav-history', () => ({
  history: navHistory.map(({ raw }) => raw),
  index: navIndex,
}));

ipcMain.handle('nav-jump', (event, { index }) => {
  if (index < 0 || index >= navHistory.length) return;
  navIndex = index;
  const { url, raw } = navHistory[navIndex];
  targetUrl = url;
  rawTarget = raw;
  if (mainWindow) {
    mainWindow.webContents.send('load-url', { url: url, raw });
    sendNavState();
  }
});

ipcMain.handle('get-recent-files', () => loadRecent());

ipcMain.handle('accumulate-remove', (event, { id }) => {
  if (!accumulateMode) return;
  accumulateEntries = accumulateEntries.filter(entry => entry.id !== id);
  retargetAccumulate();
});

ipcMain.handle('accumulate-clear', () => {
  if (!accumulateMode) return;
  accumulateEntries = [];
  retargetAccumulate();
});

// Undo for a remove/clear: the renderer kept the removed entries in memory
// and replays them here. ids are monotonic, so sorting by id restores the
// original oldest→newest order; the seq moves past the highest restored id.
ipcMain.handle('accumulate-restore', (event, { entries }) => {
  if (!accumulateMode || !Array.isArray(entries)) return;
  const known = new Set(accumulateEntries.map(entry => entry.id));
  let maxId = accumulateSeq;
  for (const entry of entries) {
    if (typeof entry.id !== 'number' || !entry.url || known.has(entry.id)) continue;
    accumulateEntries.push({
      id: entry.id,
      url: entry.url,
      raw: entry.raw,
      collapsed: Boolean(entry.collapsed),
    });
    known.add(entry.id);
    maxId = Math.max(maxId, entry.id);
  }
  accumulateEntries.sort((a, b) => a.id - b.id);
  accumulateSeq = maxId;
  retargetAccumulate();
});

// Collapse state is persisted here and rendered from main's copy on a window
// reload; the renderer reports every user-driven change.
ipcMain.handle('accumulate-collapse', (event, { id, collapsed }) => {
  if (!accumulateMode || typeof id !== 'number') return;
  const entry = accumulateEntries.find(entry => entry.id === id);
  if (entry) entry.collapsed = Boolean(collapsed);
});

ipcMain.handle('accumulate-collapse-all', () => {
  if (!accumulateMode) return;
  for (const entry of accumulateEntries) entry.collapsed = true;
});

ipcMain.handle('render-markdown', async (event, { filePath }) => {
  // Validate filePath is an absolute path to a .md file that exists
  const resolved = path.resolve(filePath);
  if (!resolved.endsWith('.md') && !resolved.endsWith('.MD')) {
    throw new Error('Invalid file path');
  }
  if (!fs.existsSync(resolved)) {
    throw new Error('File not found');
  }
  const sanitizeHtml = require('sanitize-html');
  const { marked } = await import('marked');
  const markdown = fs.readFileSync(resolved, 'utf8');
  const githubFlavoredMarkdown = true;
  const rawBody = marked.parse(markdown, { gfm: githubFlavoredMarkdown });
  const body = sanitizeHtml(rawBody, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'del', 'input', 'details', 'summary', 'sup', 'sub']),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      '*': ['class', 'id'],
      'a': ['href', 'name', 'target', 'rel'],
      'img': ['src', 'alt', 'title', 'width', 'height'],
      'input': ['type', 'checked', 'disabled'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
  });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
${githubMarkdownCss}
body { padding: 32px; box-sizing: border-box; max-width: 900px; margin: 0 auto; }
</style>
</head>
<body class="markdown-body">
${body}
</body>
</html>`;
});

ipcMain.handle('copy-to-clipboard', (event, { text }) => {
  clipboard.writeText(text);
});

function openInDefaultBrowser(url) {
  if (url && !url.startsWith('data:')) {
    shell.openExternal(url);
  }
}

ipcMain.handle('show-context-menu', (event, { selectionText, selectionHtml, linkURL, entryId }) => {
  const hasSelection = selectionText && selectionText.trim().length > 0;
  const hasLink = Boolean(linkURL);
  // Open the entry the menu was raised on, not the session's newest target.
  const entry = accumulateMode && typeof entryId === 'number'
    ? accumulateEntries.find(e => e.id === entryId)
    : null;
  const openUrl = entry ? entry.url : targetUrl;
  const template = [
    {
      label: 'Reload',
      click() { event.sender.send('reload-webview', { entryId: entryId ?? null }); },
    },
    {
      label: 'Open in Default Browser',
      enabled: Boolean(openUrl),
      click() { openInDefaultBrowser(openUrl); },
    },
    { type: 'separator' },
    {
      label: 'Copy',
      enabled: hasSelection,
      click() {
        if (hasSelection) {
          clipboard.write(selectionHtml ? { html: selectionHtml, text: selectionText } : { text: selectionText });
        }
      },
    },
    {
      label: 'Copy Text',
      enabled: hasSelection,
      click() {
        if (hasSelection) clipboard.writeText(selectionText);
      },
    },
    {
      label: 'Copy Link Address',
      enabled: hasLink,
      click() {
        if (hasLink) clipboard.writeText(linkURL);
      },
    },
    { type: 'separator' },
    { label: 'Select All', click() { event.sender.selectAll(); } },
  ];
  const menu = Menu.buildFromTemplate(template);
  const win = BrowserWindow.fromWebContents(event.sender);
  menu.popup({ window: win });
});

ipcMain.handle('window-shrink', (event, { x, y, width, height }) => {
  if (!mainWindow) return;
  const display = screen.getDisplayNearestPoint({ x, y });
  const { x: dx, y: dy, width: dw, height: dh } = display.workArea;
  const MARGIN = 8;
  const SIZE = 100;

  const nx = dx + dw - SIZE - MARGIN;
  const ny = dy + MARGIN;

  mainWindow.setBounds({ x: Math.round(nx), y: Math.round(ny), width: SIZE, height: SIZE });
});

ipcMain.handle('resize-to-content', (event, { contentHeight, growOnly }) => {
  if (!mainWindow) return;
  const bounds = mainWindow.getBounds();
  const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
  const maxHeight = Math.round(display.workArea.height * 0.8);
  const MIN_HEIGHT = 100;
  let newHeight = Math.max(MIN_HEIGHT, Math.min(contentHeight, maxHeight));
  // Arrivals must not yank or shrink the window: grow-only clamps the result
  // to at least the current height (still capped at the 80% work-area limit).
  // Shrinking stays available for user-driven changes (entry removed or
  // collapsed), which pass growOnly=false.
  if (growOnly) newHeight = Math.max(bounds.height, newHeight);
  mainWindow.setBounds({ ...bounds, height: newHeight });
});

ipcMain.handle('window-expand', (event, { x, y, width, height }) => {
  if (!mainWindow) return;
  mainWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
});

// ── App lifecycle ──────────────────────────────────────────────────────────

app.setAboutPanelOptions({
  applicationName: 'HTML Viewer',
  applicationVersion: '1.1.1',
});

// Single instance lock. --list-displays skips the lock: it prints and exits,
// so it must work even when a viewer session already holds the lock.
const gotLock = parseListDisplays(process.argv) || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    // argv contains [electronBinary, appDir, ...userArgs]; skip both leading paths
    const args = argv.slice(2);
    const raw = parseFileArg(args);
    if (mainWindow) {
      BrowserWindow.getAllWindows().forEach(w => w.show());
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (parseReplace(args) && accumulateMode) {
        convertToReplace();
        // Flag-only convert: the newest entry's page becomes the single page.
        if (!raw && rawTarget) loadUrlInWindow(rawTarget);
      } else if (parseAccumulate(args) && !accumulateMode) {
        convertToAccumulate();
      }
      if (raw) openTarget(raw);
    }
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (mainWindow) {
      openTarget(filePath);
    } else {
      // Store for after ready
      app.once('ready', () => createWindow(filePath));
    }
  });

  app.whenReady().then(() => {
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    const icon = nativeImage.createFromPath(iconPath);
    if (!icon.isEmpty()) {
      if (process.env.NODE_ENV === 'development') {
        app.dock.setIcon(icon);
        app.dock.setBadge('DEV');
      } else {
        app.dock.setIcon(icon);
      }
    }

    const userArgs = process.argv.slice(2);
    const rawArg = parseFileArg(userArgs);
    const exitDelay = parseExitAfterDelay(userArgs);
    accumulateMode = !parseReplace(userArgs);

    // --list-displays wins over --display: it prints the inventory and exits
    // without opening a window.
    if (parseListDisplays(userArgs)) {
      printDisplays();
      app.exit(0);
      return;
    }

    const displayIndex = resolveDisplayIndex(userArgs);
    if (displayIndex === undefined) return; // invalid: app.exit(1) already called
    preferredDisplayIndex = displayIndex;
    focusOnLaunch = parseFocus(userArgs);

    buildMenu();
    createWindow(rawArg || null);

    if (exitDelay !== null) {
      setTimeout(() => app.quit(), exitDelay * 1000);
    }

    globalShortcut.register('Command+Alt+\'', () => {
      const wins = BrowserWindow.getAllWindows();
      const anyVisible = wins.some(w => w.isVisible());
      wins.forEach(w => anyVisible ? w.hide() : w.show());
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(null);
    });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    for (const watcher of fileWatchers.values()) watcher.close();
    fileWatchers.clear();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
