// The unpacker: the last statements of the page's one classic script,
// inlined and minified by tools/pack.js. At load it schedules the decode,
// which runs in slices and then calls boot(image, dtb) once, with two
// Uint8Arrays. Its only DOM use is a dot per slice in the <pre>. No fetch.
//
// Contract with pack.js. PAYLOAD, SPLIT, LENGTH and FILTER are
// placeholders, not variables: after minification pack replaces every
// SPLIT with the DTB's length, LENGTH with the DTB's plus the image's, and
// FILTER with 0 or 1 (did the encoder apply the RISC-V filter), each as a
// decimal literal, then PAYLOAD with the arrow function
//   _=>/*B*/"T"
// where X = the CM stream of DTB then image (tools/cm-encode.js), B is the
// byte 0x01, then X one byte per character with CR, `*`, and `/` or `!`
// after `<` written as `*` then the byte + 0x40 (`*M`, `*j`, `*o`, `*a`),
// and T is the 33 raw bytes 0x00, then 0x80 to 0x9F. Being undeclared
// globals, the minifier keeps the placeholders' names as written.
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
// - The lead byte 0x01: tools/netcheck.js skips a comment only when its
//   first character is not printable, and X[0] can be any byte.
// - The function's source text (ES2019: exactly as written) gives B back:
//   it starts `_=>/*` and the lead byte (6) and ends `*/"`, T and `"` (37).
//   Calling it gives T, so one placeholder carries both. It is called per
//   character because that costs fewer bytes than a variable, and the
//   mapping is still fast.
// - match pairs each `*` with its code, so one map handles escapes and plain
//   characters. T has no `*`, so an escape pair is never found in it (j is
//   -1). Then charCodeAt(1) is NaN for a plain character, and an escape never
//   decodes to 0, so `||` falls through exactly for plain ones. The s flag
//   lets . match LF.
// - DTB first, so the split is the DTB length: 4 digits for the 1,536-B
//   reference tree, where the image length would need 7. machine() places
//   both parts in RAM itself, so nothing else about the layout is stored.
// - The decode (uncm, web/cm.js, inlined just before this) takes seconds,
//   and a task that long blocks every paint and can bring up the browser's
//   slow-script prompt. uncm is a generator that stops every 65,536 bytes,
//   so it runs as a chain of timers, one slice each: the first after 99 ms
//   (not 0: a 0 ms timer can run before the first frame, and the template's
//   static message in the <pre> must paint), then the next 20 ms after each
//   slice. 20, not 0: a browser may run a timer that is already due before
//   an overdue frame, so a 0 ms chain might never show a dot, and 20 ms
//   spans a 60 Hz frame. The first batch's show() replaces the message.
// - Each slice but the last appends one `.` to the message (text only, as
//   show writes the <pre>), so progress is visible; the last calls boot.
// - The chain keeps its state in two globals, g (the generator) and s (the
//   step), the cheapest form (pack.js, "Reserved names"). s gets an
//   undefined argument from setTimeout (append returns undefined), so its
//   default parameter takes the next slice. Passing it there saves the
//   comma expression.
// - s tests next()'s value, not done: a slice that is not the last yields
//   undefined (model's bare yield), and the last returns a Uint8Array,
//   which is truthy even when empty. 10 B shorter than reading done.
// - PAYLOAD is the first callback's default parameter, so it is made when
//   the timer fires (setTimeout passes no argument) and needs no variable.
//   The arrows' parameters hold f and the result: an assignment would hit
//   the page globals t or p (pack.js, "Reserved names").
// - slice copies where subarray would not, but is 3 B shorter at each use.
s = (v = g.next().value) => v ? boot(v.slice(SPLIT), v.slice(0, SPLIT)) : setTimeout(s, 20, p.append('.'));
setTimeout((f = PAYLOAD) => (g = uncm(Uint8Array.from((f + '').slice(6, -37).match(/\*?./gs),
  (c, i, j = f().indexOf(c)) => ~j ? j && j + 127 : c.charCodeAt(1) - 64 || c.charCodeAt()), LENGTH, FILTER), s()), 99)
