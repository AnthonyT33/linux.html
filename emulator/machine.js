// The reference machine: the emulator parts wired the way mini-rv32ima sets
// them up. It uses no Node or DOM API, so the page and the Node runner
// (node-runner.js, which re-exports it) share it. Layout:
//   RAM      64 MiB at 0x80000000, the image at offset 0
//   DTB      at D = RAM size - 192 - dtb.length (0x3fff940 for the 1536-B
//            reference tree); a1 = 0x80000000 + D, a0 = 0, pc = 0x80000000,
//            p = 3 (M-mode)
//   patch    if the big-endian word at DTB offset 0x13c is 0x03ffc000 (the
//            reference tree's placeholder memory size), it becomes D, so the
//            kernel sees RAM end where the DTB starts, as mini-rv32ima does
//   devices  UART 0x10000000/0x100, CLINT 0x11000000/0x10000 (also returned
//            as `timer`), syscon 0x11100000/0x1000
//
// Time. mtime is 1024 * floor(steps / 1024) plus whatever a host adds with
// timer.tick: the CLINT gets tick(1024) each time the total step count
// reaches a multiple of 1024, however run() calls are split (1024 is
// mini-rv32ima's batch), so the guest believes it runs at 1 MIPS. The Node
// runner adds nothing, so its runs are deterministic. The page's run loop
// (web/loop.js) adds only idle time: on WFI (cpu.w) it ticks timer.r, the
// ticks left to the guest's deadline, and sleeps that long.
//
// Stops. A syscon store of 0x5555 or 0x7777 sets `stopped` and throws a
// private sentinel that unwinds cpu.run at the store, so no later guest
// instruction runs. It is a plain object: cpu.js would take a Number or an
// object with `kind` for a guest trap. The fast loop cannot count the steps
// of the chunk it was in, so after a stop or a host error `steps` is
// unspecified; every other path counts exactly.

import { Bus, RAM_BASE, DEFAULT_RAM_SIZE } from './memory.js';
import { Cpu } from './cpu.js';
import { rv32i } from './rv32i.js';
import { clint } from './clint.js';
import { uart } from './uart.js';
import { syscon } from './syscon.js';

const STOP = {};

/** The reference machine with image and DTB loaded; out(byte) receives UART output. */
export function machine(image, dtb, out) {
  const bus = new Bus(), cpu = new Cpu(bus), rx = [], timer = clint(cpu), d = DEFAULT_RAM_SIZE - 192 - dtb.length;
  const v = new DataView(bus.ram.buffer, d);
  bus.ram.set(image);
  bus.ram.set(dtb, d);
  if (dtb.length >= 0x140 && v.getUint32(0x13c) == 0x03ffc000) v.setUint32(0x13c, d);
  cpu.regs[11] = RAM_BASE + d;
  rv32i(cpu);
  bus.addDevice(0x10000000, 0x100, uart(out, rx));
  bus.addDevice(0x11000000, 0x10000, timer);
  bus.addDevice(0x11100000, 0x1000, syscon(value => { m.stopped = value; throw STOP; }));
  const m = {
    cpu, rx, timer, steps: 0, stopped: 0,
    // Chunks end at multiples of 1024 total steps, so the tick lands exactly
    // there. On the f path c counts the steps f let run, a trapping one included.
    run(n, f) {
      for (let k, c; n > 0 && !m.stopped; n -= k) {
        k = Math.min(n, 1024 - m.steps % 1024);
        c = 0;
        try { f ? cpu.run(k, () => f() || !++c) : cpu.run(c = k); }
        catch (e) { if (e === STOP) return; throw e; }
        if (c && (m.steps += c) % 1024 == 0) timer.tick(1024);
        if (c < k) return;
      }
    },
  };
  return m;
}
