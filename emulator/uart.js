// The serial port, as a Bus device. The host maps it where the device tree puts
// it (uart@10000000, size 0x100):
//
//   bus.addDevice(0x10000000, 0x100, uart(out, rx))
//
// One device, two personalities. The tree lists both compatibles, "ns16550a"
// and "litex,liteuart", and each kernel binds the one driver it has: the
// reference 6.1 kernel (linux-ref.html) uses the 8250 driver, and our kernel
// uses the much smaller LiteUART driver. Their registers share the same window
// without clashing: the 8250 driver (no reg-shift) only touches offsets 0 to 7,
// LiteUART only 0, 4, 8, 0x10 and 0x14, and the two that overlap already agree.
//
//   +0     8250 RBR/THR (or DLL while DLAB), LiteUART RXTX: a load pops rx,
//          a store calls out
//   +1     IER (or DLM)  reads 0, stores ignored
//   +2     IIR on load   reads 0; FCR and EFR on store, ignored
//   +3     LCR           stores kept (only bit 7, DLAB, is used), reads 0
//   +4     MCR, and LiteUART TXFULL: reads 0, stores ignored
//   +5     LSR           0x60, bit 0 set while rx is non-empty; stores ignored
//   +6     MSR           reads 0, stores ignored
//   +7     SCR           reads 0, stores ignored
//   +0x08  RXEMPTY       1 while rx is empty, else 0; does not pop rx
//   +0x10  EV_PENDING    1 (EV_TX), plus 2 (EV_RX) while rx is non-empty; does
//                        not pop rx; stores (write-1-to-clear on real hardware)
//                        ignored, as nothing is latched
//   +0x14  EV_ENABLE     stores ignored
//
// The 8250 driver uses byte accesses (readb/writeb, and earlycon "mmio" is
// 8-bit). LiteUART's litex_read8/litex_write8 are 32-bit readl/writel at the
// register address. Every access size behaves the same here; the Bus masks
// what a load returns.
//
// The host owns both directions. out(byte) is called synchronously inside the
// guest's store, once per THR store, with the stored value (0 to 255 for sb,
// byte 0 included). If out throws, the error propagates to the host, because
// cpu.js rethrows anything that is not a trap. rx is the host's own array of
// byte Numbers, held by reference: the host pushes onto it at any time between
// steps, and each load at +0 shifts one byte off the front (FIFO). An empty rx
// reads 0, because shift() gives undefined and the Bus mask turns that into 0.
// The queue is unbounded; values outside 0 to 255 are unspecified and the Bus
// masks them on load. The 8250 driver reads RBR once at startup to clear it, so a byte
// pushed before the port opens is dropped, as on real hardware; the LiteUART
// driver does not, so such a byte stays queued and reaches the shell at the
// first poll.
//
// Polled, no interrupt, in both personalities. The node has no "interrupts"
// property (and ours must have none either), so both drivers poll on a timer
// driven by jiffies from the CLINT. The device never touches mip.
// - 8250: on each poll the driver reads IIR and does nothing if bit 0 (no
//   interrupt pending) is set; IIR reading 0 says "interrupt pending", so every
//   poll services both RX and TX. That is also why a store to offset 2 (FCR,
//   EFR) must not read back.
// - LiteUART: each poll reads EV_PENDING and masks it with the events the
//   driver wants. For RX it reads RXTX while RXEMPTY is 0, storing EV_RX to
//   EV_PENDING after each byte. TX in polled mode only asks for EV_TX, so
//   output moves only on a poll that sees EV_TX set: bit 0 must always read 1
//   or the console never prints. A byte waits while TXFULL is non-zero, which
//   is never, because output is instant.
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
// LiteUART never stores to +3, so DLAB never blocks its output, and its stores
// at +0x10 and +0x14 are not LCR.
//
// MSR reads 0: no CTS and no DCD. That works because the console's default
// termios has CLOCAL set and CRTSCTS clear. A guest that sets CRTSCTS would
// stall its own output; that is out of scope.
//
// The 8250 probe needs nothing more (an assumption the M3 boot test checks).
// The device-tree glue (8250_of) is believed to set UPF_FIXED_TYPE, so the
// autoconfig probe never runs: no IER readback, no scratch register test, no
// MCR loopback, no IIR FIFO detection. mini-rv32ima models only RBR, THR and
// LSR and boots this driver to a shell.
//
// What the code does with accesses outside that map:
// - stores to every offset except 0 and 3 are ignored;
// - loads at 9 to 0xFF other than 0x10 read EV_PENDING's value, 1 or 3 (the
//   decode only tests o > 7 and o > 8), which no driver reads; they never pop rx.

/** A UART (8250 and LiteUART registers) that writes bytes to out(byte) and reads them from the host's rx array. */
export const uart = (out, rx, lcr) => ({
  // rx is dense (the host pushes, the device shifts), so `0 in rx` means
  // "non-empty" and ORs in as DR. Above offset 7, empty reads 1 for both
  // RXEMPTY and EV_PENDING; non-empty reads 0 for RXEMPTY and 3 for EV_PENDING
  // (false is masked to 0 by the Bus).
  load: o => o == 5 ? 0x60 | 0 in rx : o > 7 ? 0 in rx ? o > 8 && 3 : 1 : o ? 0 : rx.shift(),
  // Braces: SC.W keeps the result of a Bus store, so store() returns nothing.
  // A nonzero offset | DLAB means the store is not to THR and is dropped.
  // lcr starts undefined, which & reads as 0.
  store(o, s, v) { o == 3 ? lcr = v : o | lcr & 128 || out(v) },
});
