'use strict';

// CLI arg helpers shared by bin/html-viewer and main.js. Deliberately pure
// string functions with no Electron imports, so test/arg-parsing.js can run
// them under plain Node.

function parseExitAfterDelay(argv) {
  // Accept both '--exit-after-delay=N' (bin normalization) and the space form
  const pair = argv.find(a => a.startsWith('--exit-after-delay='));
  if (pair) {
    const val = parseInt(pair.slice('--exit-after-delay='.length), 10);
    if (!isNaN(val)) return val;
  }
  const idx = argv.indexOf('--exit-after-delay');
  if (idx === -1) return null;
  const val = parseInt(argv[idx + 1], 10);
  return isNaN(val) ? null : val;
}

function parseAccumulate(argv) {
  return argv.includes('--accumulate');
}

function parseReplace(argv) {
  return argv.includes('--replace');
}

function parseSessionName(argv) {
  const flag = argv.find(a => a.startsWith('--viewer-session='));
  return flag ? flag.slice('--viewer-session='.length) : 'default';
}

function parseFileArg(argv) {
  // Skip the values that follow --session/-s and --exit-after-delay so they
  // aren't mistaken for a file path
  const skip = new Set();
  for (let i = 0; i < argv.length; i++) {
    const isFlagWithValue = argv[i] === '--session' || argv[i] === '-s' || argv[i] === '--exit-after-delay';
    if (isFlagWithValue && argv[i + 1]) {
      skip.add(argv[i + 1]);
    }
  }
  return argv.find(a => !a.startsWith('-') && a !== __dirname && !skip.has(a)) || null;
}

// Normalize flag/value pairs to '=' form. When a second html-viewer process
// starts, Electron injects its own Chromium switches into the argv the first
// process receives, which separates a space-form value from its flag before
// main.js parses it ('--session smoke-acc file' arrived as
// '--session --allow-file-access-from-files ... smoke-acc'). '=' pairs are
// atomic and survive the reordering.
function normalizeFlagPairs(args) {
  const normalizedArgs = [];
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--session' || args[i] === '-s') && args[i + 1]) {
      normalizedArgs.push(`--session=${args[i + 1]}`);
      i++;
    } else if (args[i] === '--exit-after-delay' && args[i + 1]) {
      normalizedArgs.push(`--exit-after-delay=${args[i + 1]}`);
      i++;
    } else {
      normalizedArgs.push(args[i]);
    }
  }
  return normalizedArgs;
}

module.exports = {
  parseExitAfterDelay,
  parseAccumulate,
  parseReplace,
  parseSessionName,
  parseFileArg,
  normalizeFlagPairs,
};
