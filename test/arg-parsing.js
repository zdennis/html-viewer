'use strict';

// Plain-Node tests for the CLI arg helpers in arg-parsing.js — the parsing
// layer that already shipped one regression (space-form `--session <name>`
// loading the session name as a file path, fixed by argv normalization).
// Run via `npm test`. No Electron needed.

const assert = require('node:assert');
const {
  parseExitAfterDelay,
  parseAccumulate,
  parseReplace,
  parseSessionName,
  parseFileArg,
  parseListDisplays,
  parseFocus,
  parseDisplayIndex,
  normalizeFlagPairs,
} = require('../arg-parsing');

// ── parseExitAfterDelay ─────────────────────────────────────────────────────

assert.strictEqual(parseExitAfterDelay(['--exit-after-delay=10']), 10, 'equals form');
assert.strictEqual(parseExitAfterDelay(['--exit-after-delay', '5']), 5, 'space form');
assert.strictEqual(
  parseExitAfterDelay(['--exit-after-delay', '5', 'file.html']),
  5,
  'space form with a following file'
);
assert.strictEqual(parseExitAfterDelay(['--exit-after-delay', 'abc']), null, 'non-numeric value');
assert.strictEqual(parseExitAfterDelay(['--exit-after-delay']), null, 'flag with no value');
assert.strictEqual(parseExitAfterDelay(['file.html']), null, 'absent flag');
assert.strictEqual(parseExitAfterDelay([]), null, 'empty argv');

// ── parseAccumulate ─────────────────────────────────────────────────────────

assert.strictEqual(parseAccumulate(['--accumulate', 'file.html']), true, 'flag present');
assert.strictEqual(parseAccumulate(['file.html']), false, 'flag absent');
assert.strictEqual(parseAccumulate([]), false, 'empty argv');

// ── parseReplace ────────────────────────────────────────────────────────────

assert.strictEqual(parseReplace(['--replace', 'file.html']), true, 'flag present');
assert.strictEqual(parseReplace(['--accumulate', 'file.html']), false, 'accumulate is not replace');
assert.strictEqual(parseReplace([]), false, 'empty argv');

// ── parseSessionName ────────────────────────────────────────────────────────

assert.strictEqual(parseSessionName(['--viewer-session=smoke']), 'smoke', 'equals form');
assert.strictEqual(parseSessionName(['file.html']), 'default', 'absent flag defaults');

// ── parseFileArg ────────────────────────────────────────────────────────────

assert.strictEqual(parseFileArg(['file.html']), 'file.html', 'plain file');
assert.strictEqual(parseFileArg(['https://example.com']), 'https://example.com', 'plain url');
assert.strictEqual(parseFileArg([]), null, 'empty argv');
assert.strictEqual(parseFileArg(['--accumulate']), null, 'flags are not files');

// The value after a space-form flag must not be mistaken for a file
assert.strictEqual(
  parseFileArg(['--session', 'smoke', 'file.html']),
  'file.html',
  'skips --session value'
);
assert.strictEqual(
  parseFileArg(['-s', 'smoke', 'file.html']),
  'file.html',
  'skips -s value'
);
assert.strictEqual(
  parseFileArg(['--exit-after-delay', '5', 'file.html']),
  'file.html',
  'skips --exit-after-delay value'
);
assert.strictEqual(
  parseFileArg(['--exit-after-delay=5', 'file.html']),
  'file.html',
  'equals-form flag is skipped as a token, its value is the file'
);
assert.strictEqual(
  parseFileArg(['--session', 'smoke', '--accumulate', 'file.html']),
  'file.html',
  'combine flags and file'
);

// ── parseListDisplays ───────────────────────────────────────────────────────

assert.strictEqual(parseListDisplays(['--list-displays']), true, 'flag present');
assert.strictEqual(parseListDisplays(['file.html']), false, 'flag absent');
assert.strictEqual(parseListDisplays(['--display', '1']), false, 'does not match --display');

// ── parseFocus ──────────────────────────────────────────────────────────────

assert.strictEqual(parseFocus(['--focus']), true, 'flag present');
assert.strictEqual(parseFocus(['file.html']), false, 'flag absent (no-focus is the default)');
assert.strictEqual(parseFocus(['--focusx']), false, 'no prefix matching');

// ── parseDisplayIndex ───────────────────────────────────────────────────────

assert.strictEqual(parseDisplayIndex(['--display', '1']), 1, 'space form');
assert.strictEqual(parseDisplayIndex(['--display=1']), 1, 'equals form');
assert.strictEqual(parseDisplayIndex(['--display', '0']), 0, 'index 0 is valid');
assert.strictEqual(parseDisplayIndex(['file.html']), null, 'absent flag is null, not 0');
assert.strictEqual(parseDisplayIndex([]), null, 'empty argv');
assert.ok(Number.isNaN(parseDisplayIndex(['--display', 'abc'])), 'non-numeric value is NaN');
assert.ok(Number.isNaN(parseDisplayIndex(['--display', '1.5'])), 'non-integer value is NaN');
assert.ok(Number.isNaN(parseDisplayIndex(['--display', '-1'])), 'negative value is NaN');
assert.ok(Number.isNaN(parseDisplayIndex(['--display', '1x'])), 'trailing garbage is NaN');
assert.ok(Number.isNaN(parseDisplayIndex(['--display'])), 'flag with no value is NaN');

// ── parseFileArg with --display ─────────────────────────────────────────────

assert.strictEqual(
  parseFileArg(['--display', '1', 'file.html']),
  'file.html',
  'skips --display value'
);
assert.strictEqual(
  parseFileArg(['--display=1', 'file.html']),
  'file.html',
  'equals-form --display is skipped as a token'
);

// ── normalizeFlagPairs with --display ───────────────────────────────────────

assert.deepStrictEqual(
  normalizeFlagPairs(['--display', '1', 'file.html']),
  ['--display=1', 'file.html'],
  '--display pair collapses to equals form'
);

// ── normalizeFlagPairs ──────────────────────────────────────────────────────

assert.deepStrictEqual(
  normalizeFlagPairs(['--session', 'smoke', 'file.html']),
  ['--session=smoke', 'file.html'],
  '--session pair collapses to equals form'
);
assert.deepStrictEqual(
  normalizeFlagPairs(['-s', 'smoke', 'file.html']),
  ['--session=smoke', 'file.html'],
  '-s pair collapses to --session= form'
);
assert.deepStrictEqual(
  normalizeFlagPairs(['--exit-after-delay', '10', 'file.html']),
  ['--exit-after-delay=10', 'file.html'],
  '--exit-after-delay pair collapses to equals form'
);
assert.deepStrictEqual(
  normalizeFlagPairs(['--accumulate', 'file.html']),
  ['--accumulate', 'file.html'],
  'valueless flags pass through'
);
assert.deepStrictEqual(
  normalizeFlagPairs(['file.html']),
  ['file.html'],
  'lone file passes through'
);
assert.deepStrictEqual(normalizeFlagPairs([]), [], 'empty argv');

console.log('arg-parsing tests passed');
