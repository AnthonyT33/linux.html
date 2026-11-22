// The stage-1 unpacker: the last statement of the page's one classic script,
// inlined and minified by tools/pack.js. At load it decodes the payload and
// calls boot(image, dtb) once, with two Uint8Arrays. No DOM, no fetch.
//
// Contract with pack.js. PAYLOAD and SPLIT are placeholders, not variables:
// after minification pack replaces PAYLOAD with the payload as a string
// literal and every SPLIT with the DTB's length as a decimal literal. Being
// undeclared globals, the minifier keeps their names as written.
//   payload = base64(gzip(DTB then image)), one gzip member, padding dropped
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
// - A Response wraps the bytes (shorter than a Blob's stream()), and another
//   reads the decompressed stream back with bytes(), already a Uint8Array.
//   bytes() sets the browser floor: Chrome 132+, Firefox 128+, Safari 18+
//   (DecompressionStream alone is lower); #43's matrix checks it.
// - slice copies where subarray would not, but is 3 B shorter at each use.
new Response(new Response(Uint8Array.from(atob(PAYLOAD), c => c.charCodeAt())).body.pipeThrough(new DecompressionStream('gzip')))
  .bytes().then(p => boot(p.slice(SPLIT), p.slice(0, SPLIT)))
