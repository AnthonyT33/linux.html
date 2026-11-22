// The stage-1 packer: `node tools/pack.js IMAGE DTB OUT` writes OUT, the one
// file that boots IMAGE with DTB, and prints a size report.
//
// Pipeline:
// 1. Inline. The shipped emulator modules (memory, cpu, rv32i, clint, uart,
//    syscon, machine), then the inspector's emulator/disasm.js, then
//    web/term.js and web/loop.js, then the template's own script, then
//    web/unpack.js, become one classic script. Every module comes after the
//    ones it imports.
// 2. Check that it compiles as a classic script, then minify it with terser.
// 3. Payload: P = DTB then IMAGE, gzipped once by GNU `gzip -9n`, then base64
//    with the padding dropped. It goes into the unpacker's string after
//    minification, so the minifier never sees 2 MB of text.
// 4. OUT = the template, with its script's content replaced by the result.
//    OUT is written once, at the end, so a failed build leaves it unchanged.
//    Before that, tools/netcheck.js checks the template (its comments never
//    reach OUT) and OUT's text (the inlined modules reach only OUT).
//
// Layout: nothing but the split point is stored. machine() places the image
// at RAM offset 0 and the DTB at its fixed spot itself, so the unpacker only
// needs the DTB length, which is written into it as a number.
//
// Inlining rules. Imports must be single-line named imports from a sibling
// file (`import { a, b } from './x.js';`, no `as`), and are deleted. The only
// exports are `export const|let|function|class`, and lose the `export`. Any
// other form is left in place, so the compile check below fails the build;
// so does a top-level const, let or class name declared twice. Two top-level
// functions of one name are not caught (a classic script allows them), so
// function names must stay unique by hand. The modules then run as sloppy
// classic-script code, not as strict modules.
//
// Reserved names. The template assigns the page globals t, p, show and boot
// at load, so no module may declare one at its top level: the assignment
// would hit the module's name instead (or throw, for a const). The keydown
// handler's k is a parameter, not a global. terser's top-level mangling is
// safe: nothing outside the script refers to its names (no inline handlers,
// no second script), and terser never renames or shadows an undeclared
// global. PAYLOAD and SPLIT are the unpacker's placeholders (web/unpack.js).
//
// Why terser: mangling needs a real parser and Node ships none; it is pinned
// in the toolchain image (tools/terser). Why ascii_only: raw ESC and DEL
// bytes would be HTML parse errors, so every output byte is printable ASCII
// or LF. Why a string literal for the payload: see web/unpack.js.
//
// Why GNU gzip, not node:zlib: Node bundles Chromium's zlib fork, whose
// level 9 is about 1.7% larger on the reference payload (1,587,997 B against
// 1,561,234 B). -n drops the name and time and gzip writes a fixed OS byte,
// so the output does not depend on the host or its Node.

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Script } from 'node:vm';
import { netcheck } from './netcheck.js';

const [IMAGE, DTB, OUT] = process.argv.slice(2);
const CAP = 1048576;
const offline = (what, text) => {
  const found = netcheck(text);
  if (found.length) throw new Error(`${what} would load from the network:\n${found.join('\n')}`);
};

// Sources are read relative to this file, so a copied tree packs its own copy.
// CRLF checkouts give the same output as LF ones.
const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const inline = (name) => read(name + '.js')
  .replace(/^import \{ \w+(, \w+)* \} from '\.\/\w+\.js';\n/gm, '')
  .replace(/^export (?=(const|let|function|class) )/gm, '');

// A shell finds the terser launcher on PATH on every host (terser.cmd on
// Windows). The command is one fixed string: nothing needs quoting, and Node
// 24 warns about separate arguments with a shell. Three compress passes save
// 18 B over one; more save nothing (measured). The script's last statement
// is the unpacker, so the `;` terser ends it with can go.
const minify = (code, compress = 'passes=3') => {
  const r = spawnSync(`terser --toplevel -m -c ${compress} -f ascii_only`, { input: code, encoding: 'utf8', shell: true });
  if (r.status !== 0) throw new Error('terser failed: ' + (r.stderr || r.error));
  return r.stdout.trim().replace(/;$/, '');
};

const template = read('web/template.html');
offline('web/template.html', template);
const start = template.indexOf('<script>') + 8, end = template.indexOf('</script>');
const emulator = ['memory', 'cpu', 'rv32i', 'clint', 'uart', 'syscon', 'machine'].map((n) => inline('emulator/' + n)).join('\n');
const inspector = inline('emulator/disasm');
const code = [emulator, inspector, inline('web/term'), inline('web/loop'), template.slice(start, end), read('web/unpack.js')].join(';\n');
new Script(code, { filename: 'linux.html script' });

const image = readFileSync(IMAGE), dtb = readFileSync(DTB);
const gz = spawnSync('gzip', ['-9n'], { input: Buffer.concat([dtb, image]), maxBuffer: 64 << 20 });
if (gz.status !== 0) throw new Error('gzip -9n failed (GNU gzip must be on PATH): ' +(gz.error || gz.stderr));
const gzip = gz.stdout;
const base64 = gzip.toString('base64').replace(/=+$/, '');
// SPLIT first: the payload itself may happen to contain the text "SPLIT".
const script = minify(code).replaceAll('SPLIT', dtb.length).replace('PAYLOAD', `"${base64}"`);
const file = template.slice(0, start) + script + template.slice(end), total = Buffer.byteLength(file);
const report = {
  image: image.length,
  dtb: dtb.length,
  gzip: gzip.length,
  base64: base64.length,
  code: script.length - base64.length,
  // The 12 KiB budget row. Alone, every top-level name would be unused and
  // dropped, so `machine` is retained.
  emulator: minify(emulator, 'passes=3,top_retain=machine').length,
  // The 16 KiB inspector row, measured the same way: the decoder alone.
  inspector: minify(inspector, 'passes=3,top_retain=disasm').length,
  html: total - script.length,
  total,
  'cap margin': CAP - total,
  '1e6 margin': 1e6 - total,
};

offline(OUT, file);
writeFileSync(OUT, file);
console.log(Object.entries(report).map(([k, v]) => `${k}: ${v}`).join('\n'));
