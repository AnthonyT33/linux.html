# web/

The page side of `linux.html`: the HTML template and the terminal, later the inspector. Everything here ends up inside the single output file.

- `term.js`: the terminal text model. `term()` returns `write(bytes)`; each call feeds UART bytes (a Uint8Array or an Array) and returns the screen as an array of line strings. It handles printable text, CR, LF, BS, TAB, a 1,000-line scrollback, `ESC[H` and `ESC[J`, and swallows every other escape (colours are out of scope). The header has the byte table and why. **`term.js` must stay free of imports, DOM and Node APIs**, so the same file runs in the page and under `node --test` (`tests/term.test.mjs`, `tests/template.test.mjs` P4).
- `template.html`: the page. Inline CSS, one empty `<pre>` and one inline classic script. No external resources and no HTML or CSS comments, because they would ship; explanations go here or in a JS comment inside the script.

## The `show`/`term` contract
- The inline script expects `term` in its own script scope. The packer (#38) inlines `term.js`, with `export` dropped, ahead of it. Until then the page renders an empty `<pre>`.
- The script creates one model with `term()`, once, and defines a top-level `show(bytes)` for the run loop (#37) to call. `show` feeds the bytes and sets the `<pre>`'s `textContent` to the lines joined with `\n`, then scrolls to the bottom.
- Guest bytes reach the DOM only through `textContent`, never `innerHTML` or similar, so markup in the output shows as text.
- Call `term()` with no arguments: its parameters are its state.

## Why the page looks the way it does
- `*{margin:0}` covers both the body's and the `<pre>`'s default margins, so the `<pre>` at `height:100vh` fills the window without a page scrollbar; `overflow:auto` gives it its own.
- `color-scheme:dark` makes the browser draw a dark canvas with light default text, shorter than setting a background and a colour.
- `white-space:pre-wrap` plus `word-break:break-all` wraps long lines anywhere (the kernel banner is 204 characters), because the model keeps a line whole and has no width.
- `show` sets `scrollTop` to `1e9`: past any real height, and the browser clamps it to the end.
- The `<pre>` is found as `document.body.firstChild`, so nothing may come between `<body>` (implied) and `<pre>`.
