// The Node runner: the host-only program that boots a Linux image on the
// reference machine, headless. It is the one Node-only file in emulator/;
// nothing imports it and nothing ships it.
//
// machine(image, dtb, out) lives in machine.js (its header has the layout,
// time and stop rules), so the browser can load it without this file's Node
// imports; this file re-exports it for the tests. Here nothing adds idle
// time: WFI sets cpu.w, unused here, so an idle guest spins and every run is
// deterministic.
//
// CLI: node emulator/node-runner.js [flags] [image [dtb]], defaulting to
// build/ref/Image and build/dts/ref.dtb in the repo (`make node-boot` fetches
// them). Guest output goes raw to stdout; everything else goes to stderr.
//   --trace[=N]          a trace line before every step from step N on (0),
//                        and a trap line after each trap entry
//   --max-insns=N        at N steps print the dump and exit 2
//   --until-trap[=C,...] stop at the trap-entry pc, before the handler runs,
//                        at the first trap whose int32 mcause is listed (any
//                        if no list): one trap line, the dump, exit 4
//   --step               step mode, from the start or where --max-insns or
//                        --until-trap would exit. Before each command the
//                        trace line at pc; an empty line runs 1 step, N runs
//                        N, r dumps, EOF exits 0. stdin carries commands here,
//                        never guest input, and is not raw.
// Lines:
//   trace    <pc> <word> <disasm>, or <pc> ???????? when the fetch faults
//   trap     trap <mcause> <mepc> <mtval>
//   dump     name value pairs: pc, the 32 registers, the trap CSRs, priv
//   summary  node-runner: <reason>, <steps> steps, <secs> s (the last line)
// All numbers are 8 lowercase hex digits.
//
// Exit: 0 poweroff (0x5555) or EOF in step mode, 1 usage error, missing file
// or host error, 2 max-insns, 3 restart (0x7777; re-running is the reboot),
// 4 until-trap hit, 130 Ctrl-C (0x03) from a raw TTY.
//
// Free run reads stdin as events and pushes its bytes to rx unchanged at each
// yield (at most 2^20 steps apart); EOF on a pipe is ignored. On a TTY, stdin
// is raw (bytes one at a time, no local echo; the guest echoes).
//
// Flush rule: the runner never calls process.exit. It sets exitCode and
// closes stdin, and Node exits once every pending write is out: Windows pipes
// are asynchronous, so process.exit with a write pending loses bytes there.

import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { machine } from './machine.js';
import { disasm } from './disasm.js';

export { machine };

const NAMES = 'zero ra sp gp tp t0 t1 t2 s0 s1 a0 a1 a2 a3 a4 a5 a6 a7 s2 s3 s4 s5 s6 s7 s8 s9 s10 s11 t3 t4 t5 t6'.split(' ');
const CSRS = { mstatus: 0x300, mie: 0x304, mip: 0x344, mtvec: 0x305, mscratch: 0x340, mepc: 0x341, mcause: 0x342, mtval: 0x343 };
const h8 = n => (n >>> 0).toString(16).padStart(8, '0');

function cli(args) {
  const t0 = Date.now(), err = s => process.stderr.write(s + '\n');
  let m, trace = Infinity, step = 0, until = 0, max = Infinity, bad = 0, k = 0, hit = 0, ctrlc = 0;
  const done = (code, why) => {
    err(`node-runner: ${why}, ${m ? m.steps : 0} steps, ${(Date.now() - t0) / 1000} s`);
    process.exitCode = code;
    process.stdin.destroy();
  };
  const int = (v, re = /^\d+$/) => re.test(v) ? +v : bad = 1;
  const paths = [];
  for (const a of args) {
    const [key, v] = a.split(/=(.*)/s);
    if (!a.startsWith('--')) paths.push(a);
    else if (key == '--trace') trace = v == null ? 0 : int(v);
    else if (key == '--max-insns' && v != null) max = int(v);
    else if (key == '--until-trap') until = v == null ? [] : v.split(',').map(c => int(c, /^-?\d+$/));
    else if (a == '--step') step = 1;
    else bad = 1;
  }
  if (bad || paths.length > 2) {
    err('usage: node emulator/node-runner.js [--trace[=N]] [--max-insns=N] [--until-trap[=C,...]] [--step] [image [dtb]]');
    return done(1, 'error');
  }
  const [img = resolve(import.meta.dirname, '../build/ref/Image'), dtb = resolve(import.meta.dirname, '../build/dts/ref.dtb')] = paths;
  try {
    m = machine(readFileSync(img), readFileSync(dtb), b => process.stdout.write(Buffer.of(b)));
  } catch (e) {
    if (!e.path) throw e;
    err(`node-runner: cannot read ${e.path}; make node-boot fetches the reference image`);
    return done(1, 'error');
  }
  const { cpu } = m;
  const where = () => {
    let w;
    try { w = cpu.bus.go(cpu.pc, 4); } catch { return h8(cpu.pc) + ' ????????'; }
    return `${h8(cpu.pc)} ${h8(w)} ${disasm(w, cpu.pc)}`;
  };
  const dump = () => {
    const pairs = [['pc', cpu.pc], ...NAMES.map((n, i) => [n, cpu.regs[i]]), ...Object.entries(CSRS).map(([n, i]) => [n, cpu.c[i]]), ['priv', cpu.p]]
      .map(([n, v]) => n + ' ' + h8(v));
    for (let i = 0; i < pairs.length; i += 8) err(pairs.slice(i, i + 8).join('  '));
  };
  const crash = e => { err(`${e?.stack ?? e}\n${where()}`); dump(); done(1, 'error'); };
  const stopped = () => m.stopped == 0x5555 ? done(0, 'poweroff') : done(3, 'restart');
  // k counts the steps f let run, so it equals m.steps whenever f is in use.
  const f = trace < Infinity || until ? () => hit || (k++ >= trace && err(where()), 0) : undefined;
  cpu.t = (cause, pc) => {
    hit = until && (!until.length || until.includes(cause));
    if (hit || k > trace) err(`trap ${h8(cause)} ${h8(pc)} ${h8(cpu.c[0x343])}`);
  };

  const stepMode = async () => {
    hit = until = 0;
    err(where());
    for await (const line of createInterface({ input: process.stdin })) {
      if (line == 'r') dump();
      else if (/^\d*$/.test(line)) {
        try { m.run(line ? +line : 1, f); } catch (e) { return crash(e); }
        if (m.stopped) return stopped();
      } else err('commands: empty line = 1 step, N = N steps, r = registers, EOF = quit');
      err(where());
    }
    done(0, 'end of input');
  };
  const go = () => {
    try { m.run(Math.min(2 ** 20, max - m.steps), f); } catch (e) { return crash(e); }
    if (m.stopped) return stopped();
    if (ctrlc) return done(130, 'interrupted');
    if (!hit && m.steps < max) return setImmediate(go);
    dump();
    if (step) return stepMode();
    done(hit ? 4 : 2, hit ? 'trap' : 'max-insns');
  };

  if (!step) {
    const raw = process.stdin.isTTY;
    if (raw) process.stdin.setRawMode(true);
    process.stdin.on('data', d => { for (const b of d) if (raw && b == 3) ctrlc = 1; else m.rx.push(b); });
  }
  step && !until && max == Infinity ? stepMode() : go();
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) cli(process.argv.slice(2));
