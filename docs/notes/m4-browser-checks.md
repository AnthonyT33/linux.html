# M4 browser checks: zero network and from disk (#43)

The page must make no network request and must work when opened from disk (`file://`). `tools/netcheck.js` checks the source at build time (see `tools/README.md`). This note is the procedure for the part only a real browser can show, and the results.

Why from disk is its own test: browsers treat `file://` pages differently from web pages (a unique opaque origin, no service workers, restrictions on `fetch` and module scripts, and each browser's own rules on what a local file may load). The page avoids all of these by using one classic inline script and no `fetch`, but only a run in each browser proves it.

## Prepare

1. `make ref-image`, then `make KERNEL=build/ref/Image DTB=build/dts/ref.dtb` (in the container: `docker run -e LHTML_IN_CONTAINER=1 -v lhtml-br:/br ... make ...`). These rows test the login build, so name the reference inputs: since #48 a plain `make` packs our own kernel, which has no login.
2. `node tools/netcheck.js linux.html` exits 0 with no output.
3. Record the SHA-256 and size of `linux.html`.
4. Copy the file to each test machine and check the SHA-256 there.

## Steps (S1 to S9)

- **S1.** Network off at the OS level (Wi-Fi off or cable out). Use a private or guest window with extensions off, because extensions inject requests.
- **S2.** Open DevTools (Chrome and Firefox: F12; Safari: Settings > Advanced > "Show features for web developers") on the Network tab, with cache disabled and the log preserved. Then open `linux.html` from disk (File > Open, or drag it in) so the address bar shows `file://`.
- **S3.** `buildroot login:` appears. Record the seconds.
- **S4.** Type `root` and Enter: the prompt is `~ # `. `uname -a` prints a riscv32 line.
- **S5.** Paste `echo pasted-ok` from another app (Ctrl+V or Cmd+V), then Enter: `pasted-ok` prints.
- **S6.** F8 shows the panel, ending in an `N now` line. F9 three times adds 1 to it each time. F8 removes the panel. `echo ok` prints `ok`. On a Mac use Fn+F8 and Fn+F9.
- **S7 (Firefox).** F9 did not open Reader View, and the tab still shows the page.
- **S8.** The Network tab lists no row except `linux.html` itself (some browsers list the document, some do not). Record any favicon row in its own column. In the console, `performance.getEntriesByType('resource').length` is `0`, and there are no errors. A blank page with an error naming `DecompressionStream` or `bytes` means the browser is below the floor.
- **S9.** Record the browser version, OS and date.

## Results

| Row | Version | OS | Date | SHA-256 | S3 | S4 | S5 | S6 | S7 | S8 | Favicon | Issues |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Localhost pre-check (built-in browser, not from disk) | Chromium-based pane | Windows 10 | 2026-11-22 | `7bf571d4d2ec405e3939a5fa525f46e74f04fffe2a19daa8db90f185756525e1` (2,089,502 B) | about 9 s | pass (`uname -a`: riscv32) | not run | pass (F9 added 1; timeline shows all four stages after login) | n/a | pass (0 resource entries, no console errors) | not recorded | none |
| Chrome (from disk) | | | | | | | | | n/a | | | |
| Firefox (from disk) | | | | | | | | | | | | |
| Safari (from disk) | | | | | | | | | n/a | | | |

Anthony fills the three from-disk rows. Each failed step becomes its own issue, linked in the Issues column. #43 closes when all three rows are filled and every failure is filed; a row that cannot be run (no Mac for Safari) reads "not run" and #43 stays open for it.

## Caveats

- **The localhost row is not a from-disk result.** The built-in browser cannot open `file://`; it was served from `localhost` by a one-file static server. It shows the page makes no requests and boots, not what each browser does with a local file.
- **Browser floor.** The page uses `Response.prototype.bytes()` and `DecompressionStream('gzip')`: Chrome 132+, Firefox 128+, Safari 18+. A browser below that is out of scope; use current stable versions.
- **Favicon.** The page has no `<link rel=icon>` (0 B). A browser's own favicon request is browser-initiated, not the page's, but is recorded. If any browser requests one from disk, file an issue to weigh `<link rel=icon href=data:,>` (about +24 B, and the tag-set test would need revising).
- **Firefox F9.** The page does not prevent F9's default, and Firefox binds F9 to Reader View on some platforms. If it opens, file an issue (`docs/notes/size-candidates.md`, "Declined in #39", keeps `preventDefault` on F8 and F9 open for this).
- **No headless browser** is installed in the container (it would add hundreds of MB and a network fetch at image build time), so the three-browser run is by hand.
