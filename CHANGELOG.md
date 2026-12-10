# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Breaking:** accumulate is now the default. Every `html-viewer` invocation targeting a running session prepends its content to that window's stack instead of replacing the page. Use `--replace` for the previous single-page, each-load-replaces behavior (at startup, or aimed at a running session to convert it); `--accumulate` is still accepted as a compatibility no-op and converts a running `--replace` session back.

### Added

- Accumulate mode: a session window that becomes a stack. Every later invocation targeting the same session — no flag needed — prepends its content (local HTML, rendered Markdown, or URL) to the top of the window. Entries close individually (hover for the ✕) or all at once (titlebar Clear); a Grid button / `Cmd+G` toggles between a single vertical column and a grid; URL entries run in their own webview so framing-refusing sites still display; the window auto-sizes to the stack under the 80% cap; hot-reload follows the newest local file; back/forward history is inert while accumulating.

### Fixed

- Repeated invocations with a space-form `--session <name>` loaded the session name as a file path: Electron reorders the second process's argv, separating the flag from its value. Flag/value pairs are now normalized to `--flag=value` before launch, and `--exit-after-delay`'s value is no longer mistaken for a file when it precedes the file argument.

## [0.12.0] - 2026-01-01

- Hot-reload when source file changes on disk
