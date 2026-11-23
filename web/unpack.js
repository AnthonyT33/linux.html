// The unpacker: the last statement of the page's one classic script,
// inlined and minified by tools/pack.js. At load it decodes the payload and
// calls boot(image, dtb) once, with two Uint8Arrays. No DOM, no fetch.
//
// Contract with pack.js. PAYLOAD and SPLIT are placeholders, not variables:
// after minification pack replaces PAYLOAD with the payload as a string
// literal and every SPLIT with the DTB's length as a decimal literal. Being
// undeclared globals, the minifier keeps their names as written.
//   payload = base64(raw LZMA2(RISC-V BCJ(DTB then image))), padding dropped
//   (atob accepts it either way)
//
// Why this shape:
// - The payload is a string literal in the script: 2 quote bytes, no DOM
//   read, and the base64 alphabet holds no quote, backslash or `<`, so it
//   can neither end the string nor the script.
// - DTB first, so the split is the DTB length: 4 digits for the 1,536-B
//   reference tree, where the image length would need 7. machine() places
//   both parts in RAM itself, so nothing else about the layout is stored.
// - atob, not Uint8Array.fromBase64 (about 20 B less): Node 24, which runs
//   the tests, and older browsers lack fromBase64.
// - unlzma (web/lzma.js, inlined just before this) is synchronous, so the
//   page stays blank for the decode (well under a second) and needs no
//   promise. The browser offers no LZMA decoder of its own.
// - The arrow's parameter p holds the result: an assignment would hit the
//   page global p (pack.js, "Reserved names").
// - slice copies where subarray would not, but is 3 B shorter at each use.
(p => boot(p.slice(SPLIT), p.slice(0, SPLIT)))(unlzma(Uint8Array.from(atob(PAYLOAD), c => c.charCodeAt())))
