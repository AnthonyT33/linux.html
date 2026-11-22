// The CLINT ("core-local interruptor"): the machine timer and the software
// interrupt for hart 0, as a Bus device. The host maps it where the reference
// device tree puts it (clint@11000000, sifive,clint0, size 0x10000):
//
//   bus.addDevice(0x11000000, 0x10000, dev = clint(cpu))
//
//   +0x0000  msip      bit 0 is the software interrupt pending bit (MSIP)
//   +0x4000  mtimecmp  low word, +0x4004 high word: 64 bits, set by the guest
//   +0xBFF8  mtime     low word, +0xBFFC high word: 64 bits, read-only
//
// Time. mtime moves only when the host calls dev.tick(n), which adds n (any
// Number >= 0; fractions add up and reads see the floor). The core never
// reads a clock, so a run is deterministic. mtime is one double: no carry
// between words, exact up to 2**53 ticks. The Bus's mask turns it into
// words: the low word is t itself and the high word t / 2**32.
//
// dev.r is the ticks left until mtimecmp (mtimecmp - mtime, negative once
// past), set with mip, so after every tick and store. A host that sees the
// guest idle (WFI) may tick(r) to skip straight to the deadline. It is NaN
// while mtimecmp is unset and undefined before the first tick or store.
//
// mip. After every tick and every guest store in the window, the device
// writes cpu.c[0x344] (mip): bit 3 is msip bit 0 and bit 7 (MTIP) is
// mtime >= mtimecmp, the priv spec's rule, with the two words read as
// hi * 2**32 + lo, both unsigned; the code tests it as r <= 0. A load never recomputes. Recomputing after
// each 32-bit store makes either word order of a mtimecmp update correct;
// the value between the two stores is compared as it stands. The device owns
// mip and writes all of it, which is safe while no other interrupt source
// exists (no PLIC; the UART is polled). An external source would need the
// other bits kept.
//
// Registers live in a plain object keyed by the store offset modulo 3, so a
// store needs no decode: offsets 0, 0x4000 and 0x4004 are keys 0, 1 and 2.
// What the code does with accesses Linux never makes:
// - a load at any offset returns mtime: the high word when offset bit 2 is
//   set, else the low word (so msip and mtimecmp do not read back);
// - a store at any offset overwrites one of the three registers and
//   recomputes. Offsets that are not 0, 0x4000 or 0x4004 alias one by their
//   remainder mod 3: a store to mtime low (0xBFF8) lands on mtimecmp low and
//   to mtime high (0xBFFC) on mtimecmp high, an sb at 0x4001 on mtimecmp
//   high, and another hart's msip on one of the three. An sb or sh at
//   exactly 0, 0x4000 or 0x4004 replaces the whole register with the
//   zero-extended value. None of this can change mtime, which only tick
//   moves, and Linux never does any of it;
// - msip uses only bit 0 of what is stored (so a stray value cannot set
//   MTIP or MEIP).
//
// Reset: mtime 0 and msip 0. mtimecmp is unset until the guest stores both
// words; until then the sum is NaN and MTIP stays clear. Linux clears mie at
// boot and enables MTIE only next to a mtimecmp write, so this is safe.
//
// Linux uses aligned 32-bit accesses only: it reads mtime as hi, lo, hi,
// writes mtimecmp as two words (writeq on RV32), and writes msip only with
// SMP.

/** A CLINT device for one Cpu: {load, store, tick}. State is per device. */
export const clint = (cpu, r = {}, t = 0, d = {
  load: o => o & 4 ? t / 2 ** 32 : t,
  // Braces: SC.W keeps the result of a Bus store, so store() returns nothing.
  store(o, s, v) { d.tick(0, r[o % 3] = v) },
  // d.r is mtimecmp - mtime, so MTIP (mtime >= mtimecmp) is r <= 0, which
  // NaN never is.
  tick: n => cpu.c[0x344] = (0 >= (d.r = r[2] * 2 ** 32 + r[1] - (t += n))) << 7 | r[0] << 3 & 8,
}) => d;
