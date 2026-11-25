// The build rules for user programs (issue #51): `make -C userland` turns every userland/*.c into a bFLT
// (`<name>.flt`, for the guest) and a static ELF (`<name>.elf`, for qemu-riscv32) in build/userland, and
// tools/flatcc.sh refuses a flat binary the kernel's GOT walk would refuse. Every test builds in a temp copy
// of the tree, so the repo's build/ is never touched, and reads the outputs as bytes: the header words, the
// GOT, the ELF flags, and what the ELF prints under qemu-riscv32.
//
// A missing cross gcc, flthdr, make or qemu-riscv32 fails when LHTML_IN_CONTAINER=1 (hint: make image) and is
// skipped on a host, the same rule as sys.test.mjs. AC11 boots hello.flt as /init on the throwaway smoke
// kernel, so it is opt-in (needs the volume that tools/flat-test/smoke.sh fills):
//
//   docker run --rm -e LHTML_IN_CONTAINER=1 -e FLATBOOT=1 -v lhtml-k:/k -v "$PWD":/work -w /work linuxhtml-tools node --test tests/userland.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IN_CONTAINER = process.env.LHTML_IN_CONTAINER === '1';
const TOOL = 'riscv32-buildroot-linux-uclibc-';
const TMP = mkdtempSync(join(tmpdir(), 'userland-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

function which(cmd) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, cmd);
    if (dir && existsSync(p)) return p;
  }
  return null;
}
const CC = which(`${TOOL}gcc`), NM = which(`${TOOL}nm`), FLTHDR = which(`${TOOL}flthdr`);
const MAKE = which('make'), QEMU = which('qemu-riscv32'), QEMUSYS = which('qemu-system-riscv32');

function gated(name, needs, fn) {
  const missing = Object.keys(needs).filter((n) => !needs[n]);
  if (!missing.length) return test(name, fn);
  const why = `${missing.join(' and ')} not found; run in the container (make image)`;
  if (IN_CONTAINER) return test(name, () => assert.fail(why));
  return test(name, { skip: why }, () => {});
}
const needBuild = { 'cross gcc': CC, flthdr: FLTHDR, make: MAKE, nm: NM };
const needRun = { ...needBuild, 'qemu-riscv32': QEMU };

let n = 0;
const fresh = () => { const d = join(TMP, `d${n++}`); mkdirSync(d); return d; };

// A temp tree with the files the build reads, at the same relative paths as the repo. Source mtimes are set 10 s
// back so the outputs of the first build are newer than every input (the incremental test relies on it).
function tree() {
  const t = fresh();
  mkdirSync(join(t, 'userland'));
  mkdirSync(join(t, 'tools'));
  for (const f of readdirSync(join(ROOT, 'userland'))) {
    if (f === 'Makefile' || /\.[ch]$/.test(f)) cpSync(join(ROOT, 'userland', f), join(t, 'userland', f));
  }
  cpSync(join(ROOT, 'tools', 'flatcc.sh'), join(t, 'tools', 'flatcc.sh'));
  const back = new Date(Date.now() - 10000);
  for (const d of ['userland', 'tools']) for (const f of readdirSync(join(t, d))) utimesSync(join(t, d, f), back, back);
  return t;
}

function make(t) {
  const env = { ...process.env };
  for (const k of ['MAKEFLAGS', 'MAKELEVEL', 'MFLAGS']) delete env[k];
  return spawnSync(MAKE, ['-C', join(t, 'userland')], { encoding: 'utf8', env, timeout: 120000 });
}
function builds(t) {
  const r = make(t);
  assert.equal(r.status, 0, `make -C userland exited ${r.status}:\n${r.stdout}${r.stderr}`);
  return r;
}

let shared;
const builtTree = () => shared ??= (() => { const t = tree(); return { t, r: builds(t) }; })();
const out = (t, file) => join(t, 'build', 'userland', file);

function runq(program, args = []) {
  const r = spawnSync(QEMU, [program, ...args], { encoding: 'utf8', timeout: 10000 });
  assert.ifError(r.error);
  return r;
}

// The bFLT header: magic, then big-endian words (include/uapi/linux/flat.h).
function header(buf) {
  const u = (o) => buf.readUInt32BE(o);
  return { magic: buf.toString('latin1', 0, 4), rev: u(4), entry: u(8), dataStart: u(12), dataEnd: u(16),
    bssEnd: u(20), stack: u(24), relocStart: u(28), relocCount: u(32), flags: u(36), date: u(40) };
}

// An independent copy of the kernel's rule, never imported from flatcc.sh: skip_got_header (16 bytes when the
// first two words are -1, 8 when only the first is), then every non-zero word up to the 0xffffffff terminator
// must be inside the program (calc_reloc), and the terminator must come before data_end.
// The limit is bss_end - 0x40, not bss_end: load_flat_file does `text_len -= sizeof(struct flat_hdr)` before
// calc_reloc compares an entry with the program's length, so the 64-byte header is not part of that length.
const HDR = 0x40;
function gotWalk(buf) {
  const h = header(buf);
  const word = (p) => buf.readUInt32LE(p);
  let p = h.dataStart;
  if (word(p) === 0xffffffff && word(p + 4) === 0xffffffff) p += 16;
  else if (word(p) === 0xffffffff) p += 8;
  let nonzero = 0;
  for (; p + 4 <= h.dataEnd; p += 4) {
    const w = word(p);
    if (w === 0xffffffff) return { ok: true, nonzero };
    if (w !== 0) {
      nonzero++;
      if (w > h.bssEnd - HDR) return { ok: false, why: `reloc 0x${w.toString(16)} is outside the program (bss_end 0x${h.bssEnd.toString(16)} less the ${HDR}-byte header)` };
    }
  }
  return { ok: false, why: 'no 0xffffffff terminator before data_end' };
}
function assertWalks(buf, label) {
  const w = gotWalk(buf);
  assert.ok(w.ok, `${label}: ${w.why}`);
  assert.ok(w.nonzero >= 1, `${label}: the GOT walk saw no non-zero entry`);
}

// The programs the tree ships: hello (kept for the sys tests), init, sh and the tools (milestone 6), plus whatever a test adds.
function programs(t) {
  const names = readdirSync(join(t, 'userland')).filter((f) => f.endsWith('.c')).map((f) => f.slice(0, -2)).sort();
  for (const p of ['hello', 'init', 'sh', 'cat', 'ls', 'mkdir', 'rm']) assert.ok(names.includes(p), `userland/${p}.c is missing`);
  return names;
}
const sizeOf = (t, p) => `${p}.flt: ${statSync(out(t, `${p}.flt`)).size}`;

const eFlags = (file) => readFileSync(file).readUInt32LE(36);
const isElf = (file) => readFileSync(file).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
const sizeLines = (stdout) => stdout.split('\n').map((l) => /^(\S+\.flt): (\d+)$/.exec(l)).filter(Boolean).map((m) => [m[1], Number(m[2])]);

gated('AC1: neither hello.flt.gdb nor hello.elf has the C extension (e_flags RVC bit clear)', needBuild, () => {
  const { t } = builtTree();
  for (const f of ['hello.flt.gdb', 'hello.elf']) {
    assert.ok(isElf(out(t, f)), `${f} is not an ELF`);
    assert.equal(eFlags(out(t, f)) & 1, 0, `${f} has e_flags 0x${eFlags(out(t, f)).toString(16)}: the RVC bit is set`);
  }
});

gated('AC2: hello.flt has a valid header (bFLT rev 4, GOT-PIC, stack 0x2000, date 0, entry _start + 0x40) and flthdr agrees', needBuild, (t) => {
  const { t: d } = builtTree();
  const file = readFileSync(out(d, 'hello.flt'));
  const h = header(file);
  assert.equal(h.magic, 'bFLT');
  assert.equal(h.rev, 4);
  assert.equal(h.flags & 3, 3, `flags 0x${h.flags.toString(16)}: Load-to-Ram and Has-PIC-GOT are not both set`);
  assert.equal(h.flags & 4, 0, 'the gzip flag is set');
  assert.equal(h.stack, 0x2000);
  assert.equal(h.date, 0);
  const sym = spawnSync(NM, [out(d, 'hello.flt.gdb')], { encoding: 'utf8' }).stdout.match(/^([0-9a-f]+) [Tt] _start$/m);
  assert.ok(sym, '_start is not in hello.flt.gdb');
  assert.equal(h.entry, parseInt(sym[1], 16) + 0x40, 'entry is not _start plus the 0x40 header');
  assert.ok(h.dataStart <= h.dataEnd && h.dataEnd <= h.bssEnd, 'data_start <= data_end <= bss_end does not hold');
  assert.equal(h.relocStart, h.dataEnd);
  assert.equal(file.length, h.relocStart + 4 * h.relocCount);
  const p = spawnSync(FLTHDR, ['-p', out(d, 'hello.flt')], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /Stack Size:\s+0x2000\b/);
  assert.match(p.stdout, /Has-PIC-GOT/);
  t.diagnostic(`hello.flt: ${file.length} bytes`);
});

gated('AC3: the loader\'s GOT walk accepts the .flt of every program (hello, init, sh and the tools): a terminator before data_end, entries inside the program', needBuild, () => {
  const { t } = builtTree();
  for (const p of programs(t)) assertWalks(readFileSync(out(t, `${p}.flt`)), `${p}.flt`);
});

// The design gives user programs 60 KiB. What counts is what the guest's archive packs: the .flt files its list names.
gated('budget (issue #55): the .flt programs userland/initramfs.list packs (init, sh and the four tools at least) add up to at most 61,440 bytes', needBuild, (t) => {
  const { t: d } = builtTree();
  const names = [...readFileSync(join(ROOT, 'userland', 'initramfs.list'), 'utf8').matchAll(/^file\s+\S+\s+\/work\/build\/userland\/([^\s/]+)\.flt\s/gm)].map((m) => m[1]);
  for (const p of ['init', 'sh', 'cat', 'ls', 'mkdir', 'rm']) assert.ok(names.includes(p), `userland/initramfs.list packs no ${p}.flt`);
  let total = 0;
  for (const p of names) {
    assert.ok(existsSync(out(d, `${p}.flt`)), `${p}.flt was not built`);
    const size = statSync(out(d, `${p}.flt`)).size;
    t.diagnostic(`${p}.flt: ${size}`);
    total += size;
  }
  t.diagnostic(`total: ${total} of 61440`);
  assert.ok(total <= 61440, `the packed programs are ${total} bytes, over the 61,440 budget`);
});

// Each fixture has its own _start doing a raw write ecall, so neither depends on sys.h.
const FIX = (extra, body) => `${extra}
static const char msg[] = "hello\\n";
void _start(void)
{
    register long a0 __asm__("a0") = 1;
    register const char *a1 __asm__("a1") = msg;
    register long a2 __asm__("a2") = 6;
    register long a7 __asm__("a7") = 64;
    ${body}
    __asm__ volatile("ecall" : "+r"(a0) : "r"(a1), "r"(a2), "r"(a7) : "memory");
    a0 = 0;
    a7 = 93;
    __asm__ volatile("ecall" : : "r"(a0), "r"(a7));
    for (;;) {}
}
`;

gated('AC4: flatcc.sh rejects a program with an empty GOT (naming the file and GOT) and accepts one with a global', needBuild, () => {
  const d = fresh();
  writeFileSync(join(d, 'N.c'), FIX('', ''));
  writeFileSync(join(d, 'Y.c'), FIX('volatile int g = 7;', 'g = g - 1; a2 = g;'));
  const flatcc = (name) => spawnSync('sh', [join(ROOT, 'tools', 'flatcc.sh'), '-Os', '-o', `${name}.flt`, `${name}.c`], { cwd: d, encoding: 'utf8' });
  const y = flatcc('Y');
  assert.equal(y.status, 0, `the fixture with a global was refused:\n${y.stderr}`);
  const nn = flatcc('N');
  assert.ok(nn.status !== 0 && nn.status !== null, `the fixture with an empty GOT was accepted (exit ${nn.status})`);
  assert.match(nn.stderr, /N\.flt/);
  assert.match(nn.stderr, /GOT/);
  assert.ok(!existsSync(join(d, 'N.flt')), 'the refused N.flt is still on disk');
});

gated('a rejected program stays rejected: a second make with it in userland/ fails again and leaves no .flt', needBuild, () => {
  const t = tree();
  writeFileSync(join(t, 'userland', 'empty.c'), FIX('', ''));
  const runs = [make(t), make(t)];
  runs.forEach((r, i) => assert.ok(r.status !== 0 && r.status !== null, `make run ${i + 1} exited ${r.status} with a program the GOT guard refuses`));
  assert.ok(!existsSync(out(t, 'empty.flt')), 'empty.flt is on disk after the failed builds');
});

// The guard on synthetic flat files: FLATCC_CC and FLATCC_FLTHDR point at stubs, so the test controls every
// byte of the data segment and flatcc.sh's own checks are all that stand between it and "success".
const GUARD_BSS = 0x1000;
const LIMIT = GUARD_BSS - HDR;
const HUGE = 0x10000000;
const NEG = 0xffffffff;

function synthFlt(words, reloc = []) {
  const dataStart = 0x50, dataEnd = dataStart + 4 * words.length;
  const h = Buffer.alloc(HDR);
  h.write('bFLT', 0, 'latin1');
  [4, HDR, dataStart, dataEnd, GUARD_BSS, 0x2000, dataEnd, reloc.length, 3, 0].forEach((v, i) => h.writeUInt32BE(v, 4 + 4 * i));
  const le = (ws) => Buffer.concat(ws.map((w) => { const b = Buffer.alloc(4); b.writeUInt32LE(w >>> 0); return b; }));
  return Buffer.concat([h, Buffer.alloc(dataStart - HDR), le(words), le(reloc)]);
}

let stubs;
function guard(words, reloc) {
  if (!stubs) {
    stubs = { cc: join(TMP, 'stubcc.sh'), hdr: join(TMP, 'stubhdr.sh') };
    writeFileSync(stubs.cc, '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && o=$2; shift; done\ncp "$STUB_FLT" "$o"\n', { mode: 0o755 });
    writeFileSync(stubs.hdr, '#!/bin/sh\necho "Flags: Load-to-Ram Has-PIC-GOT"\n', { mode: 0o755 });
  }
  const d = fresh();
  writeFileSync(join(d, 'in.flt'), synthFlt(words, reloc));
  const r = spawnSync('sh', [join(ROOT, 'tools', 'flatcc.sh'), '-o', 'prog.flt', 'x.c'], { cwd: d, encoding: 'utf8',
    env: { ...process.env, FLATCC_CC: stubs.cc, FLATCC_FLTHDR: stubs.hdr, STUB_FLT: join(d, 'in.flt') } });
  assert.ifError(r.error);
  return { ...r, file: join(d, 'prog.flt') };
}

const hex = (ws) => `[${ws.map((w) => (w === NEG ? '-1' : `0x${w.toString(16)}`)).join(', ')}]`;
const accepted = [
  [[NEG, 0, LIMIT, NEG], 'an entry exactly at bss_end - 64 after an 8-byte header'],
  [[NEG, 0, 0x100, NEG], 'a small entry after an 8-byte header'],
  [[NEG, 0, NEG], 'a terminator straight after an 8-byte header'],
  [[NEG, NEG, HUGE, HUGE, 0x100, NEG], 'a 16-byte header whose two skipped words are out of range'],
  [[0, LIMIT, NEG], 'no header, a zero word then an entry exactly at bss_end - 64'],
  [[LIMIT, NEG], 'no header, word 0 exactly at bss_end - 64'],
];
const refused = [
  [[NEG, 0, LIMIT + 4, NEG], 'an entry just past bss_end - 64 after an 8-byte header'],
  [[NEG, 0, GUARD_BSS, NEG], 'an entry equal to bss_end after an 8-byte header'],
  [[NEG, 0, 0x100, LIMIT + 4, NEG], 'a second entry past bss_end - 64'],
  [[NEG, 0, HUGE, HUGE, NEG], 'an 8-byte header followed by out-of-range entries (not a 16-byte skip)'],
  [[HUGE, NEG], 'no header, word 0 far outside the program'],
  [[LIMIT + 4, NEG], 'no header, word 0 just past bss_end - 64'],
  [[GUARD_BSS, NEG], 'no header, word 0 equal to bss_end'],
  [[NEG, 0, 0x100], 'no terminator before data_end (one sits in the reloc table after it)', [NEG]],
];

for (const [words, what, reloc] of accepted) {
  gated(`the GOT guard accepts ${hex(words)}: ${what}`, needBuild, () => {
    const r = guard(words, reloc);
    assert.equal(r.status, 0, `refused:\n${r.stderr}`);
    assert.ok(existsSync(r.file), 'the accepted program is not on disk');
  });
}

for (const [words, what, reloc] of refused) {
  gated(`the GOT guard refuses ${hex(words)}: ${what}, and deletes the output`, needBuild, () => {
    const r = guard(words, reloc);
    assert.ok(r.status !== 0 && r.status !== null, `accepted (exit ${r.status})`);
    assert.match(r.stderr, /prog\.flt/);
    assert.match(r.stderr, /GOT/);
    assert.ok(!existsSync(r.file), 'the refused program is still on disk');
  });
}

gated('AC5: two flatcc.sh builds of hello.c are byte-identical with the build date 0, whatever the caller\'s SOURCE_DATE_EPOCH', needBuild, () => {
  const bytes = [];
  for (let i = 0; i < 2; i++) {
    const d = fresh();
    const r = spawnSync('sh', ['tools/flatcc.sh', '-Os', '-Wall', '-Wextra', '-o', join(d, 'hello.flt'), 'userland/hello.c'],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, SOURCE_DATE_EPOCH: '1700000000' } });
    assert.equal(r.status, 0, r.stderr);
    bytes.push(readFileSync(join(d, 'hello.flt')));
  }
  assert.ok(bytes[0].equals(bytes[1]), 'two builds differ');
  assert.deepEqual([...bytes[0].subarray(40, 44)], [0, 0, 0, 0]);
});

gated('AC6: a new two.c dropped into userland/ gets a .flt and an .elf, a size line, and runs under qemu-riscv32', needRun, () => {
  const t = tree();
  writeFileSync(join(t, 'userland', 'two.c'), '#include "sys.h"\nint main(void)\n{\n    put(1, "two\\n");\n    return 3;\n}\n');
  const r = builds(t);
  assert.equal(r.stderr, '');
  for (const f of ['two.flt', 'two.elf']) assert.ok(existsSync(out(t, f)), `${f} was not built`);
  assertWalks(readFileSync(out(t, 'two.flt')), 'two.flt');
  const lines = sizeLines(r.stdout);
  assert.ok(programs(t).includes('two'), 'two.c is not in the tree');
  assert.deepEqual(lines.map(([name]) => name).sort(), programs(t).map((p) => `${p}.flt`), `size lines:\n${r.stdout}`);
  for (const [name, bytes] of lines) assert.equal(bytes, statSync(out(t, name)).size, `${name}: the size line is not the file's byte count`);
  const q = runq(out(t, 'two.elf'));
  assert.deepEqual([q.stdout, q.stderr, q.status], ['two\n', '', 3]);
});

gated('AC7: hello.elf is an ELF that prints exactly "hello" and a newline under qemu-riscv32, exit 0', needRun, () => {
  const { t } = builtTree();
  assert.ok(isElf(out(t, 'hello.elf')), 'hello.elf does not start with \\x7fELF');
  const q = runq(out(t, 'hello.elf'));
  assert.deepEqual([q.stdout, q.stderr, q.status], ['hello\n', '', 0]);
});

gated('AC8: a second make rebuilds nothing but still prints the size line; a newer sys.h rebuilds both outputs', needBuild, () => {
  const t = tree();
  builds(t);
  const mt = (f) => statSync(out(t, f)).mtimeMs;
  const before = { flt: mt('hello.flt'), elf: mt('hello.elf') };
  const again = builds(t);
  assert.equal(mt('hello.flt'), before.flt, 'hello.flt was rebuilt with nothing changed');
  assert.equal(mt('hello.elf'), before.elf, 'hello.elf was rebuilt with nothing changed');
  assert.deepEqual(sizeLines(again.stdout).map(([name, bytes]) => `${name}: ${bytes}`).sort(), programs(t).map((p) => sizeOf(t, p)), `second run stdout:\n${again.stdout}`);
  const future = new Date(Date.now() + 2000);
  utimesSync(join(t, 'userland', 'sys.h'), future, future);
  builds(t);
  assert.ok(mt('hello.flt') > before.flt, 'hello.flt was not rebuilt after sys.h changed');
  assert.ok(mt('hello.elf') > before.elf, 'hello.elf was not rebuilt after sys.h changed');
});

gated('a newer userland/tok.h rebuilds sh.flt and sh.elf and no other program', needBuild, () => {
  const t = tree();
  const header = join(t, 'userland', 'tok.h');
  assert.ok(existsSync(header), 'userland/tok.h is missing');
  builds(t);
  const mt = (f) => statSync(out(t, f)).mtimeMs;
  const before = Object.fromEntries(['sh.flt', 'sh.elf', 'hello.flt', 'hello.elf', 'init.flt', 'init.elf'].map((f) => [f, mt(f)]));
  const future = new Date(Date.now() + 2000);
  utimesSync(header, future, future);
  builds(t);
  assert.ok(mt('sh.flt') > before['sh.flt'], 'sh.flt was not rebuilt after tok.h changed');
  assert.ok(mt('sh.elf') > before['sh.elf'], 'sh.elf was not rebuilt after tok.h changed');
  for (const f of ['hello.flt', 'hello.elf', 'init.flt', 'init.elf']) assert.equal(mt(f), before[f], `${f} was rebuilt after tok.h changed`);
});

gated('AC9: a program that does not compile fails the build and the error names the file', needBuild, () => {
  const t = tree();
  writeFileSync(join(t, 'userland', 'bad.c'), 'int main(void){ return x; }\n');
  const r = make(t);
  assert.ok(r.status !== 0 && r.status !== null, `make exited ${r.status} with a broken program in userland/`);
  assert.match(r.stderr, /bad\.c/);
});

// Section names of a 32-bit little-endian ELF, read from its section header table. Requiring .text proves the
// parse worked, so "no .eh_frame" can never pass on an unreadable file.
function sectionNames(file) {
  assert.ok(isElf(file), `${file} is not an ELF`);
  const b = readFileSync(file);
  const shoff = b.readUInt32LE(32), shentsize = b.readUInt16LE(46), shnum = b.readUInt16LE(48), shstrndx = b.readUInt16LE(50);
  const sh = (i) => shoff + i * shentsize;
  const strtab = b.readUInt32LE(sh(shstrndx) + 16);
  const names = [];
  for (let i = 0; i < shnum; i++) {
    const at = strtab + b.readUInt32LE(sh(i));
    names.push(b.toString('latin1', at, b.indexOf(0, at)));
  }
  assert.ok(names.includes('.text'), `${file}: the section table has no .text (${names.join(' ')})`);
  return names;
}
const unwind = (file) => sectionNames(file).filter((s) => s === '.eh_frame' || s === '.eh_frame_hdr');

gated('U1a: no program make builds carries an unwind section (.eh_frame, .eh_frame_hdr) in its .flt.gdb or its .elf', needBuild, () => {
  const { t } = builtTree();
  for (const p of programs(t)) {
    for (const f of [`${p}.flt.gdb`, `${p}.elf`]) assert.deepEqual(unwind(out(t, f)), [], `${f} has unwind tables`);
  }
});

gated('U1b: flatcc.sh alone, with no other flags, builds hello without an unwind section, as a .flt and as an ELF', needBuild, () => {
  const d = fresh();
  const env = { ...process.env };
  delete env.FLATCC_ELF;
  const flat = spawnSync('sh', ['tools/flatcc.sh', '-Os', '-o', join(d, 'hello.flt'), 'userland/hello.c'], { cwd: ROOT, encoding: 'utf8', env });
  assert.equal(flat.status, 0, flat.stderr);
  const elf = spawnSync('sh', ['tools/flatcc.sh', '-Os', '-o', join(d, 'hello.elf'), 'userland/hello.c'], { cwd: ROOT, encoding: 'utf8', env: { ...env, FLATCC_ELF: '1' } });
  assert.equal(elf.status, 0, elf.stderr);
  assert.deepEqual(unwind(join(d, 'hello.flt.gdb')), [], 'hello.flt.gdb has unwind tables');
  assert.deepEqual(unwind(join(d, 'hello.elf')), [], 'hello.elf has unwind tables');
});

// One section's bytes, by exact name. Parsing the ELF here keeps U2 independent of flatcc.sh and of any tool but the compiler.
function sectionBytes(file, name) {
  assert.ok(isElf(file), `${file} is not an ELF`);
  const b = readFileSync(file);
  const shoff = b.readUInt32LE(32), shentsize = b.readUInt16LE(46), shnum = b.readUInt16LE(48), shstrndx = b.readUInt16LE(50);
  const sh = (i) => shoff + i * shentsize;
  const strtab = b.readUInt32LE(sh(shstrndx) + 16);
  for (let i = 0; i < shnum; i++) {
    const at = strtab + b.readUInt32LE(sh(i));
    if (b.toString('latin1', at, b.indexOf(0, at)) !== name) continue;
    const off = b.readUInt32LE(sh(i) + 16), size = b.readUInt32LE(sh(i) + 20);
    return b.subarray(off, off + size);
  }
  assert.fail(`${file} has no ${name} section`);
}

gated('U2: in every program the bytes between the end of .text and data_start are zero, and the bytes before them are the ELF\'s .text', needBuild, () => {
  const { t } = builtTree();
  const bad = [];
  for (const p of programs(t)) {
    const flt = readFileSync(out(t, `${p}.flt`));
    const text = sectionBytes(out(t, `${p}.flt.gdb`), '.text');
    const te = HDR + text.length, ds = header(flt).dataStart;
    const gap = flt.subarray(te, ds);
    if (te > ds) bad.push(`${p}: .text ends at 0x${te.toString(16)}, after data_start 0x${ds.toString(16)}`);
    if (!gap.every((x) => x === 0)) bad.push(`${p}: the gap [0x${te.toString(16)}, 0x${ds.toString(16)}) holds non-zero bytes ${gap.toString('hex')}`);
    if (!flt.subarray(HDR, te).equals(text)) bad.push(`${p}: bytes 0x40..0x${te.toString(16)} of the .flt are not the ELF's .text`);
  }
  assert.deepEqual(bad, []);
});

// A newc cpio with /init (the flat binary) and /dev/console (character device 5:1), as smoke.sh packs.
function newc(init) {
  const parts = [];
  let ino = 1;
  const add = (name, mode, data = Buffer.alloc(0), rdev = [0, 0]) => {
    const nm = Buffer.from(`${name}\0`);
    const hex = (v) => v.toString(16).padStart(8, '0');
    const head = `070701${[ino++, mode, 0, 0, 1, 0, data.length, 0, 0, rdev[0], rdev[1], nm.length, 0].map(hex).join('')}`;
    parts.push(Buffer.from(head), nm, Buffer.alloc((4 - ((110 + nm.length) % 4)) % 4), data, Buffer.alloc((4 - (data.length % 4)) % 4));
  };
  add('dev', 0o040755);
  add('dev/console', 0o020600, Buffer.alloc(0), [5, 1]);
  add('init', 0o100755, init);
  add('TRAILER!!!', 0);
  return Buffer.concat(parts);
}

const KDIR = process.env.KDIR || '/k';
if (process.env.FLATBOOT !== '1') {
  test('AC11: hello.flt boots as /init on a real flat loader', { skip: 'opt-in: set FLATBOOT=1 (needs the smoke kernel from tools/flat-test/smoke.sh)' }, () => {});
} else {
  gated('AC11: hello.flt boots as /init on a real flat loader: prints hello, exit code 0, no reloc error', { ...needBuild, 'qemu-system-riscv32': QEMUSYS }, async () => {
    assert.ok(existsSync(join(KDIR, 'Image')), `${KDIR}/Image is missing: run tools/flat-test/smoke.sh to build the smoke kernel`);
    const { t } = builtTree();
    const d = fresh();
    writeFileSync(join(d, 'rootfs.cpio'), newc(readFileSync(out(t, 'hello.flt'))));
    // The smoke kernel does not power off after the panic, so stop QEMU at the line that ends init's story (its
    // exit code, or the loader's refusal) instead of waiting for the 60 s limit.
    const text = await new Promise((done) => {
      const q = spawn(QEMUSYS, ['-M', 'virt', '-bios', 'none', '-cpu', 'rv32,mmu=off', '-m', '64M', '-nographic', '-no-reboot',
        '-kernel', join(KDIR, 'Image'), '-initrd', join(d, 'rootfs.cpio'), '-append', 'console=ttyS0 panic=-1'], { stdio: ['ignore', 'pipe', 'ignore'] });
      let acc = '';
      const end = () => { clearTimeout(timer); q.kill('SIGKILL'); done(acc.replace(/\r/g, '')); };
      const timer = setTimeout(end, 60000);
      q.stdout.on('data', (b) => { acc += b; if (/exitcode=0x[0-9a-f]{8}\r?\n|reloc outside program/.test(acc)) end(); });
      q.on('close', end);
    });
    assert.ok(!text.includes('reloc outside program'), `the loader refused hello.flt:\n${text}`);
    assert.ok(text.split('\n').includes('hello'), `no line "hello" in the boot output:\n${text}`);
    assert.ok(text.includes('exitcode=0x00000000'), `init did not exit with code 0:\n${text}`);
  });
}
