// The power-off and restart register, as a Bus device. The host maps it where
// the reference device tree puts it (syscon@11100000, compatible "syscon",
// size 0x1000):
//
//   bus.addDevice(0x11100000, 0x1000, syscon(stop))
//
//   +0  one 32-bit register: a store of 0x5555 powers off, 0x7777 restarts
//
// The tree's syscon-poweroff node (value 0x5555) and syscon-reboot node
// (value 0x7777) both point at this regmap with offset 0 and no mask, so the
// drivers use the default mask 0xFFFFFFFF and write the whole value. The
// regmap has no reg-io-width, so Linux makes one aligned 32-bit access.
// Linux's poweroff and halt write 0x5555; reboot writes 0x7777.
//
// stop(value) is the host's. It is called synchronously inside the guest's
// store, once per matching store (no latch), with the raw value: the value is
// the reason, and the host maps it to an exit code or a restart. If stop
// returns, the store retires and the guest keeps running, so the host must
// stop stepping. If stop throws, the error propagates out of cpu.step() with
// pc still at the store and no trap entered, because cpu.js rethrows anything
// that is not a trap. So stop must never throw a Number or an object with a
// truthy `kind`: cpu.js would take either for a guest trap.
//
// Every other value is ignored, the sifive test finisher's 0x3333 and any
// value with upper bits set included: the tree has no sifive,test node, and
// syscon-poweroff cannot carry a guest exit code.
//
// Loads read 0 (load returns undefined, which the Bus mask turns into 0).
// regmap_update_bits reads before it writes, and writes only when the value
// would change; 0 differs from both values, so the write always happens,
// on a second attempt too. load must exist: without it the Bus would throw a
// TypeError at power-off.
//
// What the code does with accesses Linux never makes: the offset and the
// width are ignored. A matching value stops at any offset in the window, an
// sh of 0x5555 or 0x7777 stops too, and an sb can never match because the Bus
// masks it to 8 bits.

/** A stateless power-off/restart register that calls stop(0x5555 or 0x7777). */
export const syscon = stop => ({
  load() {},
  // Braces: SC.W keeps the result of a Bus store, so store() returns nothing.
  // A difference is 0 only on an exact match, so stop runs for those two values
  // alone; `a && b || call` is shorter than two `==` joined by `|`.
  store(o, s, v) { v - 0x5555 && v - 0x7777 || stop(v) },
});
