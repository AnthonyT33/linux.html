# 0040 Zero-network check and from-disk browser test (#43)

## Summary
Two parts, one slice.

**(A) A build-time zero-network check, `tools/netcheck.js`.** It scans the plaintext of an HTML file for anything that would make the page load something: an absolute URL with a scheme, a protocol-relative `//host` URL, a network API name (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, workers, `importScripts`, dynamic `import()`), a loading attribute (`src`, `srcset`, `href`, `action`, `formaction`, `poster`) whose value is not `data:` or a `#fragment`, and CSS `url(...)` (same exception) or `@import`. It skips the base64 payload literal, because that is data and not plaintext, and never decodes or decompresses it. `tools/pack.js` runs the check on the template and on the assembled output before it writes OUT. So `make`, `make size` and every pack in the tests fail on a finding and leave OUT unchanged. A CLI, `node tools/netcheck.js FILE...`, checks any file by hand, for example the exact file the owner opens in three browsers. The template's hand-written forbidden-substring list (test P1) is replaced by this one checker.

**(B) A manual from-disk procedure, `docs/notes/m4-browser-checks.md`.** It is a checklist and a results table for Chrome, Firefox and Safari, run with the network off on a `file://` URL. The steps: no request in DevTools other than the document, `performance.getEntriesByType('resource')` empty, boot to a prompt, log in, paste, F8 pause and F9 step, and on Firefox the F9 Reader View caveat. The owner does the real three-browser run. The orchestrator does a localhost pre-check in the built-in browser, which cannot open `file://`. Each failure becomes its own issue.

Shipped change: none. `linux.html` must come out byte-identical (Z1). Changed: `tools/pack.js` (about 3 lines). New: `tools/netcheck.js`, `tests/netcheck.test.mjs` and the checklist doc.

## Assumptions & Open Questions
Each item is a default that was applied. The owner may object to any of them.

1. **Issue text.** This role has no shell, so `gh issue view 43` was not read. Scope comes from the dispatch, design.md (Goals: "zero network requests ... works opened from disk with the network off"; Risks: "test Chrome, Firefox and Safari from disk in Milestone 4") and m4.md, which hands the from-disk and zero-network checks to #43.
2. **Wiring: inside `pack.js`, no new Makefile target.** Every build path (`make`, `make size`, K1/K5/K6/K8/K9 in the tests) already goes through `pack.js`. Checking there keeps pack's existing rule: a failed build leaves OUT unchanged. A separate `make netcheck` that ran after `all` would leave a bad `linux.html` on disk. The Makefile and `tests/makefile-test.sh` are unchanged. The CLI covers manual runs.
3. **What "plaintext" means.** The check reads the file as text. It removes every double-quoted literal whose content is 1,000 or more characters, all from the base64 alphabet `A-Z a-z 0-9 + /` with no padding (exactly what pack writes, and K2's "one base64 run of 1,000 or more characters"). It scans the rest. Because the alphabet has no `:`, `.`, `=`, `(` or quote, a stripped run cannot hold a scheme URL, an attribute or a `url(`.
4. **The payload is never decoded or decompressed.** It is guest data. The kernel and BusyBox carry URL strings (BusyBox's `wget`, for example), and nothing in guest RAM can reach a browser API, because the emulator has no network device. Scanning it would give false positives and protect nothing.
5. **Stage 2 changes this.** The byte-per-char payload of stage 2 is not base64, so the payload rule (OQ3) has to be revisited in that slice. Stated in `tools/README.md`.
6. **A guard against accidents, not against an adversary.** These are not caught and are listed as limits: names built at run time (`self['fe'+'tch']`), `setAttribute('src', …)`, `location = …`, `window.open`, `<meta http-equiv=refresh>` with a relative URL, `<object data=…>`, static `import` in a module script, WebRTC and WebTransport. The template's tag-set test (one `pre`, one `style`, one attribute-less `script`) and pack's compile check already block the HTML-level and static-import forms on the shipped page. There is no inline suppression: no comment or marker can exempt text from the check.
7. **All workers are forbidden,** including blob and `data:` workers that make no request. The page uses none. A later WebAssembly or worker design revisits this rule.
8. **`data:` is strict.** A `data:` value containing `scheme://` is still a finding. For example, an inline SVG's `xmlns="http://www.w3.org/2000/svg"` would be flagged. No exception is added until a slice needs one.
9. **API names are case-sensitive substrings** (JS identifiers are case-sensitive). `Worker` therefore also matches `SharedWorker` and `serviceWorker`, and `fetch` matches `prefetch`. Schemes, attribute names, `url(` and `@import` are case-insensitive, as HTML and CSS are.
10. **P1 is replaced, not kept beside the new check** (existing-pattern reuse). One checker means one definition. P1's nine bite strings are all findings under the new rules, so P1 keeps them as cases. A side effect: template comments may now use the plain words `src` or `import` in prose, but not the constructs (`src=x`, `import(`). `fetch` and `Worker` stay findings anywhere. 0039's "no name or comment may contain `src`, `href`, `url(`, `import` or `fetch`" becomes "may contain no netcheck finding".
11. **Pack checks both inputs.** The template's raw text is checked, comments included, which the requirement asks for. The output is checked too, because modules inlined from `emulator/` and `web/` reach only the output. Module source comments are not scanned (terser strips them, K4), so they may cite URLs.
12. **Favicon: no `<link rel=icon>`** (0 B, and the tag-set test forbids `<link>`). A browser's own favicon request is browser-initiated, not the page's. The checklist records it per browser. If any browser requests one when the file is opened from disk, the owner files an issue to weigh `<link rel=icon href=data:,>` (about +24 B, which would need the tag-set test revised).
13. **Browser floor, verified from the source.** The page uses `atob`, `Uint8Array.from`, `new Response(Uint8Array)`, `.body.pipeThrough(new DecompressionStream('gzip'))`, `Response.prototype.bytes()`, `??=` (term.js), `??`, spread, tagged templates, `prompt` and `clipboardData.getData`. It uses no iterator helpers, no `Float16Array`, no `fromBase64` and no other feature newer than `bytes()`. So the floor is `bytes()`: **Chrome 132+, Firefox 128+, Safari 18+** (web/README). The matrix uses current stable versions. A browser below the floor is out of scope.
14. **Firefox F9.** The page does not prevent F9's default (web/README, Run controls), and Firefox binds F9 to Reader View on some platforms. The checklist records whether Reader View opens. If it does, that is an issue (size-candidates, "Declined in #39", keeps preventDefault on F8/F9 open for this).
15. **No headless browser in the container.** Playwright or Chromium would add hundreds of MB to the image and a network fetch at image build time. The three-browser run is owner-hands. The orchestrator's localhost run is a pre-check, not a from-disk result.
16. **When #43 closes.** It closes when the three browser rows are filled (pass, or each failed step filed as its own issue) and the automated ACs are green. Fixes are separate slices. If the owner has no Mac, the Safari row reads "not run" and #43 stays open for it. The owner may override this.
17. **Not decomposed.** Part A is one module plus a 3-line hook. Part B is one doc. Every check below was run on every rule, input and browser.

## Data Model Delta
No persistent data, access control or audit trail. Pack is single-process and writes OUT once, after every check (atomic in the existing sense: a failed build leaves no partial or unchecked OUT).

| File | Change | Owner |
| --- | --- | --- |
| `tools/netcheck.js` (new) | Exports `netcheck(text)` → array of findings, empty when clean. Importing it has no side effect. Run as a script, `node tools/netcheck.js FILE...` checks each file. | implementer |
| `tools/pack.js` | Calls `netcheck` on the template text and on the assembled file. On any finding it fails like every other pack error (non-zero exit, findings on stderr) before `writeFileSync`. The report is unchanged (no new row). | implementer |
| `tools/README.md` | netcheck paragraph: rules, allowed forms, payload rule, no decompression, the limits in OQ6 to OQ8, the stage-2 note, run by every pack, the CLI | implementer |
| `web/README.md` | The template bullet ("No external resources") says that `tools/netcheck.js` enforces it at every pack | implementer |
| `docs/notes/m4-browser-checks.md` (new) | Procedure, results table, caveats (D1) | implementer writes it; owner and orchestrator fill in rows |
| `tests/netcheck.test.mjs` (new) | N1 to N10 | test-writer |
| `tests/template.test.mjs` | P1 revised to use `netcheck`; its `FORBIDDEN` list is removed | test-writer |
| `tests/pack.test.mjs` | `tree()` also copies `tools/netcheck.js` (when present, so red runs). K6 gains two netcheck cases. K8 asserts the reference output is clean. | test-writer |
| `tests/README.md` | netcheck.test.mjs line; the P1, K6 and K8 changes | test-writer |
| `docs/notes/m4.md`, `docs/notes/size-candidates.md` | Slice notes; favicon and Reader View outcomes | orchestrator |
| Unchanged | `emulator/*`, `web/*.js`, `web/template.html`, `Makefile`, `tests/pack-page.mjs` (`LABELS`), `tests/makefile-test.sh` | - |

**Finding format.** Each finding is one string: a rule id, one space, then the matched text. The matched text holds at least the construct the rule names (the `scheme://`, the `//` plus the first host character, the API name, `name=` plus the start of its value, `url(` or `@import`). Order is unspecified, and every finding is reported, not only the first. Rule ids are `scheme`, `protocol-relative`, `api`, `attribute` and `css`.

**Rules** (applied to the text after the payload is removed, OQ3):
| Id | A finding is | Not a finding (allowed or near miss) |
| --- | --- | --- |
| `scheme` | a letter, then letters, digits, `+`, `-` or `.`, then `://`, in any case (`http`, `https`, `ws`, `wss`, `file`, `ftp`, …) | `data:text/plain,x` (no `//`) |
| `protocol-relative` | `//` followed by a letter or digit, and preceded by a quote (`"`, `'`, `` ` ``), `=`, `(`, whitespace or the start of the text | `a//b`, `// note`, `"//"`; the `//` inside `scheme://` (preceded by `:`) |
| `api` | the case-sensitive substrings `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `importScripts`, `Worker`, and `import` followed by optional whitespace and `(` | `Response`, `DecompressionStream`, `atob`, `Blob`, `prompt` |
| `attribute` | `src`, `srcset`, `href`, `action`, `formaction` or `poster` (any case), not preceded by a letter, digit, `_`, `-` or `$`, then optional whitespace, `=` not followed by `=`, optional whitespace and an optional quote, then a value that does **not start with** `#` or `data:` (any case). An empty value is a finding. | `href="#top"`, `href='#top'`, `href=#x`, `src="data:image/gif;base64,R0lG"`, `data-src=x.png`, `xsrc=x`, `x.src==y` |
| `css` | `url(` in any case, then optional whitespace and an optional quote, then an argument that does not start with `data:` or `#`; and `@import` in any case | `url(data:image/png;base64,iVBO)`, `url( "data:,x" )`, `url(#f)` |

**Trust boundary.** The checked file is the only input. Nothing in it can mark text exempt (OQ6). The payload rule is defined by content (length and alphabet), never by position, a marker or the first and last quote.

**Pack integration (the existing pattern).** It reuses pack's error convention: an uncaught error or a non-zero exit, a message on stderr, and OUT written once at the end. Both inputs are checked on every pack. Through pack, `make` and `make size` are covered, and so is every test that packs.

**Cost.** Each rule is one linear pass over about 2 MB. Nothing may backtrack on the payload (the alphabet run is a single class repeated). Informational: on the reference build the check adds well under a second to pack.

**Pin registry.** P1's hand-written `FORBIDDEN` list is removed. No new list, count or source scan is added. Tests feed fixture text in and assert findings, which is behaviour. No list of rule names or API names is asserted as a whole.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Automated: `tests/netcheck.test.mjs`** (fixtures are inline strings; `ids(t)` = the set of rule ids of `netcheck(t)`):
- **N1 scheme (1 test).** GIVEN each of `a="https://x.example/"`, `a='http://x'`, `a="HTTPS://X.EXAMPLE"`, `a="ws://x.example"`, `a="file:///etc/passwd"` WHEN checked THEN `ids` is exactly {`scheme`}, and a finding includes `://`.
- **N2 protocol-relative (1 test).**
  - GIVEN `a="//cdn.example/x.js"`, `a='//1.2.3.4/'` and `` a=`//cdn.example` `` THEN `ids` = {`protocol-relative`}.
  - GIVEN `url(//cdn.example/a.png)` THEN `ids` = {`css`, `protocol-relative`}.
  - GIVEN `<img src=//x.example/a>` THEN `ids` = {`attribute`, `protocol-relative`}.
- **N3 api (1 test).** GIVEN each of `fetch("x")`, `new XMLHttpRequest`, `new WebSocket(u)`, `new EventSource(u)`, `navigator.sendBeacon(u,d)`, `new Worker(u)`, `new SharedWorker(u)`, `navigator.serviceWorker.register(u)`, `importScripts(u)`, `import(u)`, `import (u)` THEN `ids` = {`api`}, and the finding includes the name (`import` for the last two).
- **N4 attribute (1 test).** GIVEN each of `<img src=a.png>`, `x.src=u`, `<img srcset="a.png 1x">`, `<a href=page.html>`, `<a href="page.html#x">`, `<form action=/post>`, `<button formaction=x>`, `<video poster=p.png>`, `<img src="">`, `<use xlink:href="a.svg#i">`, `<img SRC="x.png?data:">` THEN `ids` = {`attribute`}.
- **N5 css (1 test).** GIVEN each of `b{background:url(x.png)}`, `url("x.png")`, `URL( 'x.png' )`, `url(x.png#a)`, `@import "x.css"` THEN `ids` = {`css`}.
- **N6 allowed forms and near misses (1 test).** GIVEN each of these, THEN `netcheck` returns `[]`:
  - `data:text/plain,x`, `x="a//b"`, `// note`, `x="//"`;
  - `href="#top"`, `href='#top'`, `href=#x`, `<link href=data:,>`, `src="data:image/gif;base64,R0lG"`, `data-src=x.png`, `xsrc=x`, `x.src==y`;
  - `url(data:image/png;base64,iVBO)`, `url( "data:,x" )`, `url(#f)`;
  - `new Response(b)`, `new DecompressionStream('gzip')`, `atob(P)`, `new Blob([a])`, `prompt()`.
- **N7 the payload is skipped, and only the payload (1 test).** Let `P` = `//cdnfetchWorkerWebSocketEventSourcesendBeaconimportScriptsXMLHttpRequest` + 1,000 × `A` (all base64 alphabet).
  - (a) `<script>a="P"</script>` → `[]`.
  - (b) `a="https://x.example/";b="P"` → `ids` = {`scheme`}.
  - (c) a quoted literal of 600 × `A` + `https://x.example/` + 600 × `A` → `ids` ⊇ {`scheme`} (not pure alphabet, so not skipped).
  - (d) `self["XMLHttpRequest"]` → {`api`} (pure alphabet, but under 1,000 characters).
  - (e) `a="Q"`, where Q is the base64, with padding dropped, of the gzip of `https://x.example/ fetch` followed by 2,000 seeded random bytes (so Q is over 1,000 characters) → `[]`.
- **N8 every finding is reported (1 test).** GIVEN `<img src=a.png>` + `fetch(u)` + `url(b.png)` in one text THEN `ids` = {`attribute`, `api`, `css`}.
- **N9 CLI (1 test).** GIVEN a clean temp file `clean.html` and a file `bad.html` holding `fetch(u)`:
  - WHEN `node tools/netcheck.js clean.html` THEN exit 0, and stdout and stderr are empty.
  - WHEN `node tools/netcheck.js clean.html bad.html` THEN exit is non-zero, and the output names `bad.html` and `api` and does not name `clean.html`.
  - WHEN it runs with no argument THEN exit is non-zero.
- **N10 the real built page from fixture F is clean (1 test, `needsTerser`).** GIVEN fixture F packed (pack-page `pack()`) WHEN `node tools/netcheck.js OUT` THEN exit 0, with empty output.

**Automated: revisions.**
- **REV-P1 (`template.test.mjs`, 1 test revised).** `netcheck(template)` is `[]`, and each of P1's nine existing bite strings gives at least one finding. `FORBIDDEN` and `externals` are removed.
- **K6+ (`pack.test.mjs`, two cases added to K6's `fails`).**
  - (a) Template only: a tree whose `web/template.html` script gains the comment `/* see https://x.example/ */`.
  - (b) Output only: a tree whose `web/loop.js` gains the line `self.u = 'https://x.example/';` (a side effect terser keeps, which compiles).
  - Each over an existing OUT (`before: 'old'`).
  - THEN the exit is non-zero, stderr includes `https://x.example`, and OUT stays `old`.
  - K6's control run on an unchanged tree still packs.
- **K8+ (1 assertion).** `netcheck` over the reference output is `[]`.
- **tree().** Copies `tools/netcheck.js` as well (if present), so K5, K6 and their CRLF copy pack.

**Planned tests:** 10 new (N1 to N10), P1 revised, K6 and K8 extended. All other tests are unchanged and green.

**Must-redden** (each kill traced to the named case with the mutant applied):
| Mutant | Killed by | Survives |
| --- | --- | --- |
| scheme only `http`/`https` | N1 `ws://`, `file:///` | N1 http(s) cases |
| scheme lowercase only | N1 `HTTPS://X.EXAMPLE` | the other N1 cases |
| protocol-relative rule removed | N2, every case (the string cases give no id, the combined ones lack `protocol-relative`) | N1, N3 to N9 |
| protocol-relative: no preceding-character condition | N6 `x="a//b"`; also every N1 case and N7(b), because `://` then also gives `protocol-relative` | N2 |
| protocol-relative: no host-character condition | N6 `// note`, `x="//"` | N1, N2 |
| any one API name dropped | N3 that name's case; N7(a) is unaffected (stripped) | the other N3 cases |
| `import` then `(` with no whitespace allowed between | N3 `import (u)` | N3 `import(u)` |
| any one attribute name dropped | N4 that name's case | the rest |
| attribute: value *contains* `#` or `data:` instead of *starts with* | N4 `page.html#x`, `a.svg#i`, `x.png?data:` | N4 others |
| attribute: no boundary before the name | N6 `data-src=x.png`, `xsrc=x` | N4 |
| attribute: `==` treated as `=` | N6 `x.src==y` | N4 |
| attribute: empty value allowed | N4 `src=""` | N4 others |
| attribute: quote not skipped before the `#`/`data:` test | N6 `href="#top"`, `href='#top'`, `src="data:…"` | N6 `href=#x`, `<link href=data:,>` |
| attribute name case-sensitive | N4 `SRC=` | N4 lowercase cases |
| css: case-sensitive `url(` | N5 `URL( 'x.png' )` | N5 others |
| css: whitespace or quote not skipped | N6 `url( "data:,x" )` | N5 (still findings) |
| css: contains instead of starts with | N5 `url(x.png#a)` | N5 others |
| `@import` dropped | N5 `@import "x.css"` | N5 url cases |
| payload not stripped | N7(a) (`protocol-relative` and `api` fire on P); N7(b) (P adds those ids to `scheme`) | N7(c) (⊇), (d), (e) |
| strip any 1,000+ quoted literal, any alphabet | N7(c) | N7(a), (b), (d), (e) |
| strip any pure-alphabet literal, no length floor | N7(d) | N7(a), (b), (c), (e) |
| strip greedily from the first quote to the last | N7(b) (the URL literal is swallowed); N7(c) (its one long literal is stripped) | N7(a), (d), (e) |
| payload decoded and scanned | N7(e) | N7(a) to (d) |
| stop at the first finding | N8 | N1 to N7 (one construct each) |
| CLI exits 0 on findings | N9 `clean.html bad.html` | N9 `clean.html` |
| CLI checks only the first file | N9 `clean.html bad.html` | N9 `clean.html` |
| importing the module runs the CLI | every N test and REV-P1 (the import exits non-zero with no argument) | - |
| pack checks only the template | K6+(b) | K6+(a) |
| pack checks only the output | K6+(a) (terser strips the comment) | K6+(b) |
| pack writes OUT before checking | K6+(a) and (b) (OUT is no longer `old`) | - |
| a rule flags something the real page holds | N10, K8+, REV-P1, and every K test that packs | - |

**Size gate (orchestrator).**
- **Z1.** `make` at the base commit and at the head give a byte-identical `linux.html` (same SHA-256 and size), and the same report rows.

**Orchestrator gates.**
- **G1.** Container `make test`: fail 0, skip count unchanged. The diff touches no file under `emulator/` or `web/*.js`, and not `web/template.html`.
- **G2 localhost pre-check** (built-in browser; load its skill first; the pane cannot open `file://`).
  - Run `make`, then `node tools/netcheck.js linux.html`: exit 0.
  - Record the SHA-256 and size.
  - Serve the file alone from localhost and open it.
  - It boots to `login:`; `root` gives `~ # `; `uname -a` prints a riscv32 line.
  - F8 shows the panel; F9 adds 1 to the now line; F8 resumes.
  - In the console, `performance.getEntriesByType('resource').length` is `0`.
  - The server log shows only the document, plus any browser favicon request, noted.
  - No console errors.
  - Record this as the "localhost pre-check" row. It is not a from-disk result.

**Owner-hands** (the procedure is in D1; not tests; each failed step becomes its own issue, linked in the row):
- **O1 Chrome**, **O2 Firefox**, **O3 Safari.** GIVEN the network off at the OS level, a fresh profile or private window with no extensions, and the exact file from G2 (SHA-256 matches) WHEN steps S1 to S9 are run from `file://` THEN the browser's row records the version, OS, date, the SHA-256, and pass or fail for each step. For O2, S7 records whether F9 opens Reader View.

**Docs.**
- **D1 `docs/notes/m4-browser-checks.md`** (reviewer checks the content). It has three sections.
  - **Prepare:**
    - `make`;
    - `node tools/netcheck.js linux.html` exits 0;
    - record the SHA-256 and size;
    - copy the file to each test machine and check the SHA-256 there.
  - **Steps:**
    - S1: network off at the OS level (Wi-Fi off or cable out); a private or guest window with extensions off, because extensions inject requests.
    - S2: open DevTools (Chrome and Firefox F12; Safari after Settings › Advanced › "Show features for web developers") on the Network tab, with cache disabled and the log preserved. Then open `linux.html` from disk (File › Open, or drag it in) so the address bar shows `file://`.
    - S3: `buildroot login:` appears; record the seconds.
    - S4: `root`, then Enter, gives `~ # `; `uname -a` prints a riscv32 line.
    - S5: paste `echo pasted-ok` from another app (Ctrl+V or Cmd+V), then Enter; `pasted-ok` prints.
    - S6: F8 shows the panel, ending in an `N now` line; F9 three times adds 1 to it each time; F8 removes the panel; `echo ok` prints `ok`. On a Mac, use Fn+F8 and Fn+F9.
    - S7 (Firefox): F9 did not open Reader View, and the tab still shows the page.
    - S8:
      - the Network tab lists no row except `linux.html` itself (some browsers list the document, some do not);
      - any favicon row is recorded in its own column (OQ12);
      - the console gives `performance.getEntriesByType('resource').length` → `0`;
      - the console shows no errors. On a blank page, an error naming `DecompressionStream` or `bytes` means the browser is below the floor (OQ13).
    - S9: record the browser version, OS and date.
  - **Results table:** rows for the localhost pre-check, Chrome, Firefox and Safari. Columns: version, OS, date, SHA-256, S3 to S8, favicon, issues.
  - It also lists the caveats: OQ12 to OQ14, and that the localhost row is not a from-disk result.
- **D2 READMEs** (reviewer).
  - `tools/README.md` has the netcheck paragraph (rules, allowed forms, payload rule, no decompression, limits, stage 2, the CLI).
  - `web/README.md`'s template bullet points to netcheck.
  - `tests/README.md` covers N1 to N10, the P1 change, K6+ and K8+.
  - 0039's "no name or comment may contain…" constraint is restated in `web/README.md` as "no netcheck finding" (OQ10).

## Out of Scope
- A headless or automated real-browser run (OQ15); fixes for any browser failure (separate issues and slices).
- A favicon link, or preventing F9's default (only if O1 to O3 show they are needed; OQ12, OQ14).
- The limits in OQ6 (run-time-built names, `setAttribute`, navigation, WebRTC and WebTransport, `<object data>`, module static imports); exceptions for SVG namespace URLs (OQ8); blob workers (OQ7).
- Stage-2 payload detection (OQ5); browsers below the `bytes()` floor; the window keys, the hex view and the timeline beyond S6 (#41 and #42 covered them on localhost).
- Any change to the shipped file, `emulator/`, `web/` or the Makefile.

## Review tier
`standard`: it changes the build path (pack can now fail every build), and it is the guard for a design-goal property (zero network). The rules must not false-positive on the real page or hide real loads.

## Size impact
- **Output file: 0 B** (Z1: byte-identical). The check runs at build time only.
- **Emulator (12,288 B budget): 0 B (0%).** Inspector row unchanged. Page row unchanged.
- **Tooling (not shipped):** `tools/netcheck.js` about 40 to 70 lines; `pack.js` +2 to 4 lines. No report row is added, so `LABELS` and K3 are unchanged.
- **Cut first if anything must give:** the CLI's multi-file support (check one file), then the `formaction` and `poster` names. The payload rule and the five rule groups stay.
