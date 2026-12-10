# html-viewer

An always-on-top macOS window for viewing HTML files, Markdown files, and URLs from the command line.

```bash
html-viewer ~/path/to/file.html
html-viewer ~/path/to/notes.md
html-viewer https://example.com
```

The window floats above all other windows, auto-sizes to fit the content (capped at 80% of screen height), and quits when you close it.

---

## Why this exists

When working with an LLM, I often want it to produce HTML content quickly and have one spot to view it. Instead of accumulating browser tabs, you get a dedicated viewer that stays on top, loads new content on command, and disappears when you're done with it.

---

## Installation

Requires [Node.js](https://nodejs.org) and [Electron](https://electronjs.org).

```bash
git clone git@github.com:zdennis/html-viewer.git
cd html-viewer
npm install
```

Then symlink the binary somewhere on your PATH:

```bash
ln -sf "$(pwd)/bin/html-viewer" ~/bin/html-viewer
chmod +x bin/html-viewer
```

---

## Usage

```bash
html-viewer <file-or-url> [options]
```

### Usage scenarios

```bash
# Open a local HTML file
html-viewer ~/Documents/report.html

# Open a Markdown file (rendered with GitHub-flavored styling)
html-viewer ~/Documents/notes.md

# Open a URL
html-viewer https://example.com

# Open a file, then auto-quit after 10 seconds
html-viewer ~/Documents/report.html --exit-after-delay 10

# Each invocation stacks onto the same window (the default)
html-viewer ~/Documents/report.html
html-viewer ~/Documents/notes.md
html-viewer https://github.com

# Old behavior: each invocation replaces the content
html-viewer ~/Documents/report.html --replace
```

### Options

| Flag | Description |
|---|---|
| `--replace` | Load content in a single replaceable page instead of the default accumulating stack — the pre-stack behavior |
| `--accumulate` | Accepted for compatibility; accumulate is the default (aiming it at a running `--replace` session converts it) |
| `--exit-after-delay <secs>` | Quit automatically after N seconds |
| `-s`, `--session <name>` | Name the viewer session; separate sessions run side by side with their own windows, recent files, and lock |
| `-h`, `--help`, `help` | Print usage and exit |

---

## Window behavior

**Title bar.** A slim custom title bar shows the app icon and the filename or hostname. Click the filename to copy the full path to your clipboard. A tooltip confirms the copy.

**Auto-height.** When a file loads, the window resizes to fit the content height, up to 80% of your screen height.

**Shrink to corner.** Click the `⊠` button (top-right of the window) to collapse the viewer to a 100x100 square that snaps to the upper-right corner of your screen. Click the square to expand back to its previous size and position.

**Recent files.** The last 10 opened files and URLs appear under **File > Recent Files** in the menu bar. Click any entry to reopen it. Use **Clear Recent Files** to reset the list.

**Single instance.** Launching `html-viewer` with a new file while the viewer is already open delivers the new file to the existing window rather than opening a second one — by default it prepends to the stack (see [Accumulate mode](#accumulate-mode)); with `--replace` it swaps the page.

**Not-found.** A file or URL that fails to load shows a "File not found" panel with the path.

---

## Accumulate mode

By default a session's window is a stack: every subsequent `html-viewer` invocation targeting the same session **prepends** its content to the top of the window instead of replacing it. No flag is needed on the later calls — the mode lives with the running session's process, not the command line.

```bash
html-viewer ~/Documents/report.html   # session starts; window is a stack
html-viewer ~/Documents/notes.md      # prepends
html-viewer https://github.com        # prepends
html-viewer --replace ~/other.html    # converts this session: replaces instead
```

**Entries.** Local HTML files and Markdown render in sandboxed frames (Markdown through the same sanitized rendering as replace mode); http/https URLs run in their own embedded webview, so sites that refuse framing (GitHub, Google) still display. Clicking a link inside a URL entry opens it in your default browser; links inside file and Markdown entries navigate within that entry's frame.

**Window.** The window auto-sizes to the stack up to 80% of screen height and scrolls beyond that; each new entry lands at the top, in view. Use the `Grid` titlebar button (or `Cmd+G`, which works even when an entry has focus) to switch between a single vertical column and a grid of columns, newest first in both; in grid mode the window keeps its size and each column scrolls internally.

**Managing entries.** Hover an entry and click its `✕` to remove it; the titlebar `Clear` button empties the stack. Closing the window ends the session.

**Replace mode.** Pass `--replace` (at startup or aimed at a running session) for the classic behavior: one replaceable page. Aiming `--replace` at a running accumulate session converts it — the newest entry's page becomes the single page, and the invocation's content (if any) replaces it. `--accumulate` aimed at a running `--replace` session converts it back: the current page becomes the bottom of the stack and the invocation's content (if any) is added. A flag-only convert adds nothing.

**Back/forward.** Navigation history doesn't apply in accumulate mode — the stack is not a visit history — so the back/forward buttons do nothing there.

**Hot reload.** If the newest local file changes on disk, only that entry reloads.

**Memory.** Accumulation is unbounded for the session's lifetime: Markdown entries keep their full rendered HTML, and each http/https entry is its own renderer process. Removing an entry or closing the window frees it. `--exit-after-delay` still quits the whole app when it fires.

---

## Development

```bash
npm run dev
```

This sets `NODE_ENV=development`, which adds a **DEV** badge to the dock icon so you can tell the dev instance apart from a production build.

To build a distributable `.app`:

```bash
npm run build
```

---

## Keyboard shortcuts

Standard macOS shortcuts work inside the webview: `Cmd+R` reloads, `Cmd+Ctrl+F` toggles fullscreen.

In accumulate mode, `Cmd+R` reloads the newest entry and `Cmd+G` toggles the grid layout.

`Cmd+Opt+'` toggles all html-viewer windows visible/hidden globally — works even when the app is not focused.
