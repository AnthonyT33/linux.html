// The page's run loop and keyboard map. No imports, DOM or Node APIs: the
// host passes its clock and timers in, so Node tests drive it with fakes.
//
// loop(m, o, show, now, later, cancel) runs the machine m in batches and
// returns send(text). Call it with exactly these six arguments: the spare
// parameters after them are its state (s the skip flag, id the pending
// callback, c and timer short names for m.cpu and m.timer, go the batch).
// o is the Array the machine's out() pushes bytes onto, show(bytes) the
// page's terminal, now() milliseconds, later(fn, ms) a setTimeout and
// cancel(id) its clearTimeout, which must accept a fired id. At most one
// callback is pending at a time. The first batch runs before loop returns.
// A batch:
// - does nothing at all while m.h is truthy, read once per batch: the
//   inspector's hold flag. It may step with m.run(1) meanwhile, then clears
//   m.h and calls send('') to resume;
// - runs m.run(1024) sub-batches (1024 is the machine's tick chunk, so it
//   also bounds the steps an idle guest wastes) until the guest stops, runs
//   WFI (m.cpu.w) or 20 ms pass;
// - shows all the bytes in o at once, if any, and empties o;
// - after a stop schedules nothing (the last output stays on screen);
// - otherwise schedules the next batch with later. A busy guest yields
//   with no delay. An idle one (WFI with d = m.timer.r > 0 ticks to its
//   deadline) is fast-forwarded with tick(d) and sleeps d / 1000 ms, as
//   the guest believes it runs at 1 MIPS (1 tick per step). Skipping the
//   ticks before the sleep is unobservable, since the guest does not run
//   during it, so waking early on a key lands it at its deadline. So guest
//   time is 1024 * floor(steps / 1024) plus the ticks skipped while idle.
// WFI is seen only after a sub-batch, as the CPU's hot loop has no per-step
// test: at most 1,023 idle steps are spun per wake. The UART has no
// interrupt and the guest polls it from a timer, so input reaches the guest
// only at its next deadline: while rx holds bytes the loop never sleeps,
// and after each send one more sleep is skipped, because the driver echoes
// at the poll after the one that read the key. Yielding is setTimeout: its
// 4 ms clamp costs some busy throughput, but unlike a posted message it can
// be cancelled when a key wakes the loop.
//
// send(text) queues text into m.rx with CRLF and LF as CR (Enter), arms the
// skip, cancels the pending batch and runs one now. send('') is the wake
// and the resume call. Its spare ch is assigned before it is read, so a
// second argument is harmless (the page passes one to save bytes).
export const loop = (m, o, show, now, later, cancel, s, id, c = m.cpu, timer = m.timer, go = (d, t = now()) => {
  if (!m.h) {
    // stopped | w is 0 or at least 1 and only `true > 0` holds, so this runs
    // on while under 20 ms, not stopped and not in WFI.
    for (c.w = 0; m.run(1024), now() - t < 20 > (m.stopped | c.w););
    0 in o && show(o.splice(0));
    // A falsy delay is "soon". The rx test comes first, so a byte still
    // waiting does not use up the skip.
    m.stopped || (id = later(go, c.w && (d = timer.r) > 0 && (timer.tick(d), 0 in m.rx ? 0 : s ? s = 0 : d / 1e3)));
  }
}) => (go(), (text, ch) => {
  for (ch of text.replace(/\r?\n/g, '\r')) m.rx.push(ch.charCodeAt());
  cancel(id);
  // go's d is assigned before it is read, so the call can carry the arming.
  go(s = 1);
});

// Names of the keys that send bytes: erase is DEL, as n_tty's default VERASE
// (^?), and Enter is CR, as a serial terminal sends.
const keys = { Enter: '\r', Backspace: '\x7f', Tab: '\t', Escape: '\x1b', ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D' };

/** The bytes a serial terminal sends for KeyboardEvent e, or a falsy value to leave e to the browser. */
export const key = (e, k = e.key) =>
  // Meta and Ctrl+V stay with the browser, so paste and the Mac shortcuts
  // work. Bitwise `|` and `&` on the flags save 2 B over `||` and `&&`. The
  // unanchored /v/ is enough, as no mapped key name contains a v.
  e.metaKey | e.ctrlKey & /v/i.test(k) ? 0
    : k[1] ? keys[k]
    // Ctrl+letter is the letter's code & 31. Ctrl with a key below @ (digits,
    // - = + Space) stays with the browser (zoom), so it gives false. Ctrl
    // with Alt is AltGr, which types its character.
    : e.ctrlKey > e.altKey ? k > '?' && String.fromCharCode(k.charCodeAt() & 31) : k;
