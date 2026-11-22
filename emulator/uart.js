// The serial port: an 8250-style UART, as a Bus device. The host maps it where
// the reference device tree puts it (uart@10000000, size 0x100):
//
//   bus.addDevice(0x10000000, 0x100, uart(out, rx))
//
// The tree has no reg-shift and no reg-io-width, so the registers are bytes at
// offsets 0 to 7, and Linux only ever uses byte accesses (readb/writeb, and
// earlycon "mmio" is 8-bit):
//
//   +0  RBR on load (pops rx), THR on store (calls out), or DLL while DLAB
//   +1  IER (or DLM)  reads 0, stores ignored
//   +2  IIR on load   reads 0; FCR and EFR on store, ignored
//   +3  LCR           stores kept (only bit 7, DLAB, is used), reads 0
//   +4  MCR           reads 0, stores ignored
//   +5  LSR           0x60, bit 0 set while rx is non-empty; stores ignored
//   +6  MSR           reads 0, stores ignored
//   +7  SCR           reads 0, stores ignored
//
// The reference tree's compatible is "ns16850" (Linux reports an XR16850);
// "ns16550a" works too. Both drivers program only these registers, and the
// clock-frequency there only feeds the baud divisor, which this device ignores.
//
// The host owns both directions. out(byte) is called synchronously inside the
// guest's store, once per THR store, with the stored value (0 to 255 for sb,
// byte 0 included). If out throws, the error propagates to the host, because
// cpu.js rethrows anything that is not a trap. rx is the host's own array of
// byte Numbers, held by reference: the host pushes onto it at any time between
// steps, and each RBR load shifts one byte off the front (FIFO). An empty rx
// reads 0, because shift() gives undefined and the Bus mask turns that into 0.
// The queue is unbounded; values outside 0 to 255 are unspecified and the Bus
// masks them on load. Driver startup reads RBR once to clear it, so a byte
// pushed before ttyS0 opens is dropped, as on real hardware.
//
// Polled, no interrupt. The node has no "interrupts" property (and ours must
// have none either), so Linux gets irq 0 and the 8250 core polls on a timer
// driven by jiffies from the CLINT. The device never touches mip. On each poll
// the driver reads IIR and does nothing if bit 0 (no interrupt pending) is set;
// IIR reading 0 says "interrupt pending", so every poll services both RX and
// TX. That is also why a store to offset 2 (FCR, EFR) must not read back.
//
// LSR is 0x60 | DR. THRE (bit 5) and TEMT (bit 6) are always set because
// output is instant: earlycon waits for both and the console waits for THRE.
// DR (bit 0) is set exactly while rx is non-empty, a queued byte 0 included.
// There are no error bits, and the value is never 0xFF, so startup's LSR
// safety check passes.
//
// DLAB. While the last LCR store has bit 7 set, a store to offset 0 is the
// divisor latch and is dropped. Linux sets it with 0x83 to write a divisor
// (ttyS0 at 9600 baud writes 0x6D, which would otherwise print 'm', and
// earlycon writes one too) and with 0xBF for the 16850's config mode (FCTR,
// and TRG at offset 0). A store to offset 1 (DLM or IER) is ignored either way.
// A load at offset 0 while DLAB is set is unspecified; it still pops rx.
//
// MSR reads 0: no CTS and no DCD. That works because the console's default
// termios has CLOCAL set and CRTSCTS clear. A guest that sets CRTSCTS would
// stall its own output; that is out of scope.
//
// The probe needs nothing more (an assumption the M3 boot test checks). The
// device-tree glue (8250_of) is believed to set UPF_FIXED_TYPE, so the
// autoconfig probe never runs: no IER readback, no scratch register test, no
// MCR loopback, no IIR FIFO detection. mini-rv32ima models only RBR, THR and
// LSR and boots this driver to a shell.
//
// What the code does with accesses outside that map:
// - stores to offsets 1, 2, 4, 5, 6, 7 and 8 to 0xFF are ignored;
// - loads of every offset except 0 and 5 read 0, including 8 to 0xFF;
// - half-word and word accesses are treated as a byte access at the same
//   offset: a store at 0 passes out the full masked value, a load at 0 pops one
//   byte, a load at 5 reads LSR, and anything else reads 0 or is ignored.

/** An 8250 UART that writes bytes to out(byte) and reads them from the host's rx array. */
export const uart = (out, rx, lcr) => ({
  // rx is dense (the host pushes, the device shifts), so `0 in rx` means
  // "non-empty" and ORs in as DR. lcr starts undefined, which & reads as 0.
  load: o => o == 5 ? 0x60 | 0 in rx : o ? 0 : rx.shift(),
  // Braces: SC.W keeps the result of a Bus store, so store() returns nothing.
  // A nonzero offset | DLAB means the store is not to THR and is dropped.
  store(o, s, v) { o == 3 ? lcr = v : o | lcr & 128 || out(v) },
});
