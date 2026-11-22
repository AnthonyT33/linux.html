// The terminal text model: UART bytes in, the screen as an array of line
// strings out. No library, no DOM and no host APIs, so the same file runs in
// the page and under node --test.
//
//   const write = term()          // a fresh model: [""], cursor at (0, 0)
//   lines = write(bytes)          // feed bytes, get the live lines array back
//
// bytes is a Uint8Array or an Array of 0 to 255 (anything with forEach; a
// bare iterator is not enough). State persists across calls, so an escape
// sequence may be split anywhere. The returned array is the model's own and
// changes on the next write; strings in it never hold "\n".
//
// The cursor is (row, col), and col may sit past the end of its line.
//   0x20 to 0x7E  written at (row, col), replacing what is there; a gap past the
//                 end of the line is filled with spaces; then col + 1
//   CR            col = 0
//   LF            row + 1, col unchanged (VT semantics: CR is its own byte and
//                 a bare LF never occurs in practice); a line is appended only
//                 below the last one
//   BS            col - 1, not below 0; erases nothing
//   TAB           col to the next multiple of 8 strictly above it; writes nothing
//   ESC [ ... F   CSI: any bytes 0x20 to 0x3F, then a final F in 0x40 to 0x7E.
//                 F = H homes to (0, 0), F = J cuts the cursor's line at col and
//                 removes every line below; every other final (SGR m included)
//                 does nothing, because colours are out of scope
//   ESC x         x is not [: both bytes are swallowed
//   other C0      ignored
// Bytes 0x7F to 0xFF, parameters on H or J, and C0 bytes inside a CSI are
// unspecified (none is emitted): 0x7F to 0xFF print as the character with that
// code, parameters are ignored, and any byte 0x40 or above ends a CSI.
//
// Why exactly those escapes (verified live): a capture of the reference boot, a
// root login, uname -a, ls /, cat /proc/cpuinfo, a typo fixed with DEL, clear
// and echo (build/cap1.txt; tests/term-capture.bin replays the same commands)
// holds only
// ESC[1;34m, ESC[1;32m, ESC[1;36m, ESC[m (ls colours), ESC[J (ash's backspace
// redraw "\b ESC[J", and clear) and ESC[H (clear sends ESC[H ESC[J). Its other
// control bytes are BS, TAB, LF and CR; nothing is at or above 0x80.
//
// Decisions:
// - No screen height. The lines are one list, scrollback plus screen, so ESC[H
//   goes to the first line of the buffer and clear also erases the scrollback
//   (as xterm's clear with E3 and BusyBox's clear do). No observed sequence
//   needs a height.
// - No width. A line is kept whole (the kernel banner is 204 characters) and
//   the page's CSS wraps it. Nothing observed depends on BusyBox's assumed 80.
// - Scrollback is 1,000 lines, hard-coded. When an LF appends line 1,001, line
//   0 is dropped and the row moves up with it, so the cursor stays on the new
//   last line.
//
// State lives in spare default parameters of term (lines, row, col, esc), so
// callers must call term() with no arguments; an argument would replace the
// state. esc is 0 for text, 2 just after ESC and true inside a CSI.

/** A terminal model: returns write(bytes), which returns the current lines. */
export const term = (lines = [''], row = 0, col = 0, esc = 0) => bytes => (bytes.forEach(byte =>
  esc > 1 ? esc = byte == 91
  : esc ? byte > 63 && (esc = 0, byte == 72 ? row = col = 0 : byte == 74 && lines.splice(row, 1e9, lines[row].slice(0, col)))
  // ++col runs after the left part is built, so it also skips the replaced character.
  : byte > 31 ? lines[row] = lines[row].padEnd(col).slice(0, col) + String.fromCharCode(byte) + lines[row].slice(++col)
  : byte == 27 ? esc = 2
  // `in` sees the new line even though it is empty; shift ignores its argument.
  : byte == 10 ? (lines[++row] ??= '', 1e3 in lines && lines.shift(row--))
  // CR, BS and TAB as one subtraction from col: col itself, 1 when col > 0,
  // and col % 8 - 8, which lands on the next multiple of 8 above col.
  // Any other control byte subtracts false, which is 0.
  : col -= byte == 13 ? col : byte == 8 ? col > 0 : byte == 9 && col % 8 - 8), lines)
