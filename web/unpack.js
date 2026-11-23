// The unpacker: the last statement of the page's one classic script,
// inlined and minified by tools/pack.js. At load it decodes the payload and
// calls boot(image, dtb) once, with two Uint8Arrays. No DOM, no fetch.
//
// Contract with pack.js. PAYLOAD and SPLIT are placeholders, not variables:
// after minification pack replaces every SPLIT with the DTB's length as a
// decimal literal, then PAYLOAD with the arrow function
//   _=>/*B*/"T"
// where X = raw LZMA2(RISC-V BCJ(DTB then image)), B is X one byte per
// character with CR, `*`, and `/` or `!` after `<` written as `*` then the
// byte + 0x40 (`*M`, `*j`, `*o`, `*a`), and T is the 33 raw bytes 0x00, then
// 0x80 to 0x9F. Being undeclared globals, the minifier keeps the
// placeholders' names as written.
//
// Why this shape:
// - The page is windows-1252 (web/template.html), so each byte of the file
//   is one character. Every byte decodes to its own code point except NUL,
//   which the HTML parser turns into U+FFFD, and 27 of 0x80-0x9F, which
//   become typographic code points. T, written as raw bytes, is decoded the
//   same way, so the character at index j of T is byte j && j + 127.
// - B sits in a comment, so only `*/` (no raw `*`) could end it. The HTML
//   parser still sees it: CR would become LF, `</` could end the script and
//   `<!` could start `<!--`, which stops `</script>` from ending it. Those
//   are what is escaped, at 2/256 of X.
// - The function's source text (ES2019: exactly as written) gives B back:
//   it starts `_=>/*` (5) and ends `*/"`, T and `"` (37). Calling it gives
//   T, so one placeholder carries both. It is called per character because
//   that costs fewer bytes than a variable, and the decode is still fast.
// - match pairs each `*` with its code, so one map handles escapes and plain
//   characters. T has no `*`, so an escape pair is never found in it (j is
//   -1). Then charCodeAt(1) is NaN for a plain character, and an escape never
//   decodes to 0, so `||` falls through exactly for plain ones. The s flag
//   lets . match LF.
// - DTB first, so the split is the DTB length: 4 digits for the 1,536-B
//   reference tree, where the image length would need 7. machine() places
//   both parts in RAM itself, so nothing else about the layout is stored.
// - unlzma (web/lzma.js, inlined just before this) is synchronous, so the
//   page stays blank for the decode (well under a second) and needs no
//   promise. The browser offers no LZMA decoder of its own.
// - The arrows' parameters hold f and the result: an assignment would hit
//   the page globals t or p (pack.js, "Reserved names").
// - slice copies where subarray would not, but is 3 B shorter at each use.
(f => (p => boot(p.slice(SPLIT), p.slice(0, SPLIT)))(unlzma(Uint8Array.from((f + '').slice(5, -37).match(/\*?./gs),
  (c, i, j = f().indexOf(c)) => ~j ? j && j + 127 : c.charCodeAt(1) - 64 || c.charCodeAt()))))(PAYLOAD)
