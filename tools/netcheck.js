// The zero-network check: netcheck(text) lists everything in an HTML file's
// plaintext that would make the page load something, as "<rule> <match>"
// strings, empty when clean. `node tools/netcheck.js FILE...` checks files.
// It is a guard against accidents, not an adversary: names built at run
// time, setAttribute, navigation and the like are not caught (tools/README.md).

import { readFileSync } from 'node:fs';

// The payload: a block comment whose first character is not TAB, LF or
// printable ASCII, removed up to its first `*/`. Pack writes the CM stream
// there one byte per character, so it is guest data that would give random
// findings. Skipping it cannot hide a URL by accident: hand-written comments
// start with a space or a letter, and pack puts the lead byte 0x01 before the
// stream, so the comment always starts with a non-printable byte whatever the
// stream holds. Do not drop the lead byte: without it the first stream byte
// could be printable and the payload would be scanned.
const PAYLOAD = /\/\*[^\t\n -~][^]*?\*\//g;

// The rest of a URL or value, so a finding shows the whole address.
const REST = String.raw`[^\s"'\`<>)]*`;

// The allowed-value tests sit inside one lookahead each, whitespace and quote
// included: a `\s*` before a lookahead could give back a space and let
// `url( "data:,x" )` pass the test on the space instead.
const RULES = [
  // Linear: a lookbehind plus a split prefix. The plain `[a-z][a-z0-9+.-]*://` is quadratic on a long
  // letter run (2 MB of `A` took about an hour), and a lookbehind alone would miss `1http://x`.
  ['scheme', `(?<![a-z0-9+.-])[0-9+.-]*[a-z][a-z0-9+.-]*://${REST}`, 'i'],
  ['protocol-relative', `(?<=^|["'\`=(\\s])//[a-z0-9]${REST}`, 'i'],
  // JS names are case-sensitive; Worker also covers SharedWorker and serviceWorker.
  ['api', String.raw`fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|Worker|import\s*\(`, ''],
  ['attribute', String.raw`(?<![\w$-])(?:src|srcset|href|action|formaction|poster)\s*=(?!=)(?!\s*["']?(?:#|data:))\s*["']?` + REST, 'i'],
  ['css', String.raw`url\((?!\s*["']?(?:#|data:))\s*["']?${REST}|@import`, 'i'],
].map(([id, source, flags]) => [id, new RegExp(source, flags + 'g')]);

export const netcheck = (text) => {
  const plain = text.replace(PAYLOAD, '');
  return RULES.flatMap(([id, re]) => [...plain.matchAll(re)].map((m) => `${id} ${m[0]}`));
};

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('usage: node tools/netcheck.js FILE...');
    process.exit(2);
  }
  for (const file of files) {
    // latin1: one character per byte, as pack builds the page. The rules
    // match ASCII only, so this finds what a UTF-8 read would.
    for (const f of netcheck(readFileSync(file, 'latin1'))) {
      console.error(`${file}: ${f}`);
      process.exitCode = 1;
    }
  }
}
