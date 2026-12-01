// The packer: `node tools/pack.js IMAGE DTB OUT` writes OUT, the one
// file that boots IMAGE with DTB, and prints a size report.
//
// Pipeline:
// 1. Inline. The shipped emulator modules (memory, cpu, rv32i, clint, uart,
//    syscon, machine), then the inspector's emulator/disasm.js, then
//    web/term.js and web/loop.js, then the template's own script, then the
//    decoder web/cm.js and web/unpack.js, become one classic script. Every
//    module comes after the ones it imports.
// 2. Check that it compiles as a classic script, then minify it with terser.
// 3. Payload: X = `compress` (tools/cm-encode.js) of DTB then IMAGE: our
//    RISC-V filter, then the context-mixing (CM) model of web/cm.js. B is
//    the byte 0x01, then X one byte per character with four escapes, in a
//    comment of the arrow function that replaces PAYLOAD (format and
//    reasons in web/unpack.js). It goes in after minification and after
//    SPLIT, LENGTH and FILTER, so the minifier never sees the payload and no
//    placeholder can be found inside it.
// 4. OUT = the template, with its script's content replaced by the result,
//    one character per byte, written as latin1 (the page is windows-1252).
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
// handler's k is a parameter, not a global. The unpacker assigns the
// globals g and s (its slice chain), so no module may declare those either.
// terser's top-level mangling is safe: nothing outside the script refers to its names (no inline handlers,
// no second script), and terser never renames or shadows an undeclared
// global. PAYLOAD, SPLIT, LENGTH and FILTER are the unpacker's placeholders
// (web/unpack.js); no other text in the script may contain those names.
//
// Why terser: mangling needs a real parser and Node ships none; it is pinned
// in the toolchain image (tools/terser). Why ascii_only: outside the payload
// and its table every byte stays printable ASCII or LF, so the page's
// charset never changes what the code says (a raw 0x80 in a string would
// read as U+20AC). The payload and the table are raw bytes on purpose: see
// web/unpack.js.
//
// The report: eleven `label: N` lines, then a Markdown table, one row per
// component, with raw, compressed-alone (`compress` of that part alone) and
// in-file bytes against design.md's budgets. The budgets are informative and
// never fail the build; only the cap does (Makefile `size`). The payload
// figures are estimates: see the attribution below.
// - Archive rule: the user programs are `initramfs.cpio` in IMAGE's
//   directory, counted only if its bytes occur in IMAGE (the first occurrence;
//   the kernel links it uncompressed). Otherwise the row is `-` and the
//   kernel row is the whole Image.
// - Payload split: the one payload encode records how many stream bytes it
//   has written at the end of the DTB and at the archive's start and end
//   (the `at` marks), so the shares are the bits really spent on each part,
//   in context, exact within the coder's lag of 4 B or less. With G the `cm`
//   line and B the `payload` line, DTB = round(at0*B/G), programs =
//   round((at2-at1)*B/G), and the kernel takes the remainder of B, so the
//   column adds up to `total`. Re-encoding without each part, as the xz
//   report did, would cost two more full CM encodes per build.
// - Compressed alone is `compress` of the part on its own: the kernel
//   without the archive (the only extra full encode), the archive, the DTB,
//   and the emulator's and inspector's minified text.
// - JavaScript rows: emulator and inspector are their lines (each minified
//   alone, an approximation of its share of the one script), stored as
//   plain text, so raw = in file. Page and unpacker is the rest of the file
//   outside the payload, the emulator and the inspector, so it has no compressed-alone figure.
//
// Why CM: on our kernel it is about 17% smaller than xz with its RISC-V
// filter, for about 3 KB of decoder (web/cm.js) and a decode of seconds
// rather than a fraction of one, which the page runs in slices of 65,536
// bytes with a dot after each but the last, so it repaints and shows progress meanwhile.
// Browsers ship no decoder for either, so the page carries its own. The model uses only exactly-defined arithmetic,
// so every engine decodes the same bytes, and pack runs the very model the
// page runs (imported, not copied).
// Why the fallback: the filter cannot represent an input with an unpaired
// `auipc x2` word. Rather than fail the build, compress codes such an input
// unfiltered and says so (f = 0, written into FILTER), and pack prints one
// line about it, because the fallback costs compression.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { Script } from 'node:vm';
import { compress } from './cm-encode.js';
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
const minify = (code, options = 'passes=3') => {
  const r = spawnSync(`terser --toplevel -m -c ${options} -f ascii_only`, { input: code, encoding: 'utf8', shell: true });
  if (r.status !== 0) throw new Error('terser failed: ' + (r.stderr || r.error));
  return r.stdout.trim().replace(/;$/, '');
};

const template = read('web/template.html');
offline('web/template.html', template);
const start = template.indexOf('<script>') + 8, end = template.indexOf('</script>');
const emulator = ['memory', 'cpu', 'rv32i', 'clint', 'uart', 'syscon', 'machine'].map((n) => inline('emulator/' + n)).join('\n');
const inspector = inline('emulator/disasm');
const code = [emulator, inspector, inline('web/term'), inline('web/loop'), template.slice(start, end), inline('web/cm'), read('web/unpack.js')].join(';\n');
new Script(code, { filename: 'linux.html script' });

const image = readFileSync(IMAGE), dtb = readFileSync(DTB);
const cpioPath = join(dirname(IMAGE), 'initramfs.cpio'), cpio = existsSync(cpioPath) && readFileSync(cpioPath);
const at = cpio ? image.indexOf(cpio) : -1;
// The one payload encode, with marks at the DTB's end and, if the archive
// is in the Image, at its start and end (the report's attribution below).
const marks = [dtb.length, ...at >= 0 ? [dtb.length + at, dtb.length + at + cpio.length] : []];
const { stream, f, at: [a0, a1, a2] } = compress(Buffer.concat([dtb, image]), marks);
if (!f) console.error('pack: the RISC-V filter cannot code this input (an unpaired auipc x2), so the payload is unfiltered and larger');
// The escape, on the stream as a latin1 string (one character per byte). The
// lookbehind reads the stream's previous byte, as the contract says: replace
// matches against the original text, not its own output.
const payload = '\x01' + Buffer.from(stream).toString('latin1').replace(/[\r*]|(?<=<)[/!]/g, (c) => '*' + String.fromCharCode(c.charCodeAt() + 64));
const reverse = String.fromCharCode(0, ...Array.from({ length: 32 }, (_, i) => 128 + i));
// The numbers first: the payload itself may happen to contain a
// placeholder's name. A function replacement, because a string one would
// expand `$&` and the like.
const script = minify(code).replaceAll('SPLIT', dtb.length).replaceAll('LENGTH', dtb.length + image.length).replaceAll('FILTER', f)
  .replace('PAYLOAD', () => `_=>/*${payload}*/"${reverse}"`);
const file = template.slice(0, start) + script + template.slice(end), total = file.length;
// The 12 KiB budget row. Alone, every top-level name would be unused and
// dropped, so `machine` is retained. The 16 KiB inspector row is measured the
// same way: the decoder alone.
const emMin = minify(emulator, 'passes=3,top_retain=machine'), inMin = minify(inspector, 'passes=3,top_retain=disasm');
const report = {
  image: image.length,
  dtb: dtb.length,
  cm: stream.length,
  payload: payload.length,
  code: script.length - payload.length,
  emulator: emMin.length,
  inspector: inMin.length,
  html: total - script.length,
  total,
  'cap margin': CAP - total,
  '1e6 margin': 1e6 - total,
};

// The table. Payload shares come from the marks, scaled from stream to
// payload bytes; the kernel takes the remainder, so the in-file column adds
// up to the file exactly.
const len = (x) => compress(x).stream.length, B = payload.length, share = (x) => Math.round(x * B / stream.length);
const dtbShare = share(a0), programs = at >= 0 ? [cpio.length, len(cpio), share(a2 - a1)] : ['-', '-', '-'];
const kernelAlone = at >= 0 ? Buffer.concat([image.subarray(0, at), image.subarray(at + cpio.length)]) : image;
const kernel = [kernelAlone.length, len(kernelAlone), B - dtbShare - (at >= 0 ? programs[2] : 0)];
const page = report.html + report.code - emMin.length - inMin.length;
const rows = [
  ['kernel', ...kernel, 778240],
  ['user programs', ...programs, 61440],
  ['dtb', dtb.length, len(dtb), dtbShare, 2048],
  ['emulator', emMin.length, len(Buffer.from(emMin)), emMin.length, 12288],
  ['inspector', inMin.length, len(Buffer.from(inMin)), inMin.length, 16384],
  ['page and unpacker', page, '-', page, 10240],
  ['total', '-', '-', total, CAP],
];
const table = ['| Component | Raw | Compressed alone | In file | Budget | Margin |', '| --- | ---: | ---: | ---: | ---: | ---: |',
  ...rows.map((r) => `| ${[...r, r[3] === '-' ? '-' : r[4] - r[3]].join(' | ')} |`)];

offline(OUT, file);
writeFileSync(OUT, file, 'latin1');
console.log(Object.entries(report).map(([k, v]) => `${k}: ${v}`).concat(table).join('\n'));
