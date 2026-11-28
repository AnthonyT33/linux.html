# Prior art for in-browser Linux (issue #96)

Searched on 2026-11-28, two passes. Nothing was downloaded or run, so **no file size below was measured by us**. Every size is one of:

- **stated**: the project's own page or README says it.
- **metadata**: read from a server or API without fetching the file (GitHub git-tree blob size, release asset size, HTTP HEAD `Content-Length`).
- **derived**: arithmetic on metadata numbers, labelled as an estimate.
- **none**: we looked and found no figure.

Our file: 303,256 B, a no-MMU RV32 Linux booted by a purpose-built emulator, in one HTML file with no network fetch.

## Table: things that boot Linux

"Single file, no fetch?" means: one file, nothing else loaded at run time. It is judged from the project's own statement or its source, not from running it. We did not run any of these, so "boots" is what the project claims.

| Project | Date | Boots (arch, emulator) | Linux kernel? | Single file, no fetch? | Size | How the size was obtained |
| --- | --- | --- | --- | --- | --- | --- |
| [DomLinux](https://github.com/intelQong/DomLinux) | repo created and last pushed 2026-08-30 (GitHub API) | Linux 6.1.14 RV32 nommu, BusyBox, 64 MB RAM; a `mini-rv32ima`-based interpreter (README calls it a WebAssembly VM engine) | Yes (claimed), same arch and kernel style as ours | Yes (README: "no .wasm, .iso, or .js sidecar files", everything inlined as Base64, "zero external network requests") | **2,166,735 B** (`dist/domlinux.html`) | metadata: git-tree blob size. README states "2.03 MB", which matches (2,166,735 / 1,048,576 = 2.07 MiB, or 2.17 MB decimal; the badge figure is a little low, so we use the blob size). Repo holds the raw kernel `Image` at 3,476,752 B and a zipped kernel at 1,507,463 B. |
| [LEAHHF](https://github.com/superwibr/LEAHHF) | created 2026-09-20, last push 2026-11-02 (GitHub API) | Buildroot Linux x86 (bzImage), v86 emulator, 256 MB RAM | Yes (x86) | Yes by source: `bin-bundler.js` embeds v86.wasm, SeaBIOS, VGA BIOS and the bzImage into the HTML as `application/octet-stream` script elements; `src/index.js` passes them to `V86` as buffers and sets `filesystem: {}`, so nothing is fetched. README: "packed into a single html file". | Built file not in the repo and no releases. Inputs total **7,105,694 B**; derived output about **11 to 12 MB** | metadata + derived. Input blobs from git-tree sizes: bzImage 5,166,352; v86.wasm 1,418,156; libv86.min.js 353,762; seabios 131,072; vgabios 36,352. The bundler writes each byte as one of 256 characters (89 ASCII, 167 Latin-1/Latin Extended), so UTF-8 output is about 1.65 bytes per input byte on average. Estimate only; the built file was never measured. A lower bound is the 7.1 MB of inputs. |
| [LinuxPDF](https://github.com/ading2210/linuxpdf) | 2025 (press 2025-02-16) | 32-bit RISC-V Buildroot via TinyEMU compiled to asm.js, inside a PDF | Yes (RV32 with MMU) | Yes in the sense of one file, but it is a PDF, not HTML | **6,284,304 B** | metadata: HTTP HEAD `Content-Length` of the published `linux.pdf`. Press calls it "6MB". |
| [riscv-angel](https://github.com/riscv-software-src/riscv-angel) (ANGEL) | 2013 (repo created 2013-07-30; HN post 2014-03-06) | RISC-V (original 2013 ISA) Linux via a JavaScript ISA simulator | Yes | No. Kernel image is a separate download. | Poster says "~3MiB riscv-linux kernel image" | stated (search-result snippet of the project poster). Not verified further. |
| [jor1k](https://github.com/s-macke/jor1k) | 2013 | OpenRISC 1000 Linux, JS emulator | Yes | No (images fetched) | none | none found |
| [JSLinux](https://bellard.org/jslinux/tech) / [TinyEMU](https://bellard.org/tinyemu/) | 2011 first version; TinyEMU 2018 | x86, RISC-V 32/64, Buildroot and Fedora | Yes | No (config and images served from the host) | none stated | The tech page gives no sizes. |
| [v86](https://github.com/copy/v86) | 2016 HN post | x86 Linux and many others | Yes | No for the stock demos (images by XHR). LEAHHF shows it can be bundled. | none | README gives no build sizes. |
| [WebCM](https://github.com/edubart/webcm) / [cartesi-wasm-term](https://github.com/edubart/cartesi-wasm-term) | 2023-08 (HN) | Alpine RISC-V64, Cartesi Machine | Yes | One 32 MiB `.wasm` file, but it is loaded by a page, so not a single self-contained HTML file | **32 MiB** | stated in the README ("a single 32MiB WebAssembly file") |
| [Microterm](https://microterm.dev/) | 2026-02 (HN) | Alpine RISC-V64 on TinyEMU | Yes | Not a single file; the page is a 6,559 B HTML shell | none for the payload | HTTP HEAD of the landing page only |
| [LinuxOnTab](https://linuxontab.com/) | repo created 2026-04-30; HN 2026-07-06 | Alpine x86 on v86, xterm.js; a banner announces a 2.0 preview with "the Linux kernel now native WebAssembly" | Yes | No. The page is 42,560 B and the ISO is fetched, then cached. | Repo's `shell/alpine.iso` is 50,331,648 B | metadata: HTTP HEAD (page), git-tree blob size (ISO) |
| [webby](https://github.com/shawcx/webby) | 2026-11-02 | Buildroot RISC-V64 in TinyEMU/wasm, WebUSB, networking | Yes | No | none | none (sources only) |
| [tombl/linux](https://github.com/tombl/linux) (Linux ported to WebAssembly) | LKML post 2025-11-01 | The kernel compiled natively to WebAssembly, no CPU emulator | Yes (new `wasm` arch) | No (demo loads a kernel and rootfs) | none | none found; not measured |
| [rvwasm](https://github.com/kitaharata/rvwasm) | 2026-05-31 | RV64 emulator in Go/wasm, OpenSBI, Linux | Yes (claimed) | No (web build is a zip of several files) | Release asset `rvwasm-web.zip` 2,093,143 B | metadata: release asset size. A zip of the whole web build, not a single file. |
| [hartwood](https://github.com/Stiven-Gjekaj/hartwood) | 2026-11-13 | RV64GC emulator in Rust, boots xv6 and Linux, also in browser via wasm | Yes (claimed) | No | none for the web build | Release binaries are native, 0.8 to 1.1 MB each; not the browser build. |
| [b0tn3t.sh](https://github.com/b0tn3tt/b0tn3t.sh) | 2026-05-12 | Custom LFS Linux on v86 | Yes (x86) | No (repo vendors v86 and fetches the rest); no figure | none | Vendored `v86.wasm` alone is 2,046,637 B (git tree) |
| [tidemarksh/kernel](https://github.com/tidemarksh/kernel) | 2026-05-25 | A Rust "RISC-V Linux userland kernel" compiled to wasm, i.e. a Linux-ABI reimplementation | **No** (reimplements the syscall ABI, does not run the Linux kernel) | No | none | none |

## Table: things that are not Linux or not a browser boot

Listed separately so nobody confuses them with a Linux claim.

| Project | Date | What it is | Linux kernel? | Single file, no fetch? | Size | How obtained |
| --- | --- | --- | --- | --- | --- | --- |
| [shiro.computer](https://shiro.computer/show) | 2026-02-18 (HN) | A Unix-like environment with an x86-64 emulator for tools. It does not boot a kernel, as far as the page shows. | No | The HN title says "single HTML file" | **420 KB** | stated in the HN title; the live page was not size-checked (HEAD gave a redirect without a length) |
| [FZ/KM web Fuzix](https://kmorimatsu.github.io/fuzix/help/english.html) | not checked | FUZIX (a Unix-like for Z80 and similar) on an HTML5 emulator of a Z80 PC, launched from `fuzix.html` | No (FUZIX) | Needs a disk image | none | none; only the help page was seen in search results |
| ELKS | n/a | "Linux-like" OS for 8088 and 16-bit x86. Appears in the v86 demo list. | No (ELKS is a separate kernel) | Via v86 demos, which fetch images | none | none |
| xv6 on v86, [Research Unix V6 in wasm](https://research.swtch.com/v6/) | 2022 and earlier | Teaching and historical Unixes | No | Not checked | none | none |
| [Linux in a tweet](https://twitter.com/__r3tr0__/status/1595642156966109188) | 2022-11-26 (HN) | Title: "embedded a Linux Kernel in a Tweet by disguising it as a video". Page not readable here. It is a kernel hidden in a video file, not a browser boot, as far as the title says. | Kernel image only (claimed) | n/a | none | none; not verified |
| [sim.html](https://github.com/basherbots/sim.html) | not stated | jor1k fork scripted by URL | Yes | No | none | none |

js1k, js13k, dwitter and demo-scene archives: the HN queries for js13k returned only games lists, and a js13k/js1k GitHub search found one NES emulator and nothing Linux-related. We found no Linux entry, but could not search pouet or demozoo directly, so this is not evidence of absence.

## How strong is the evidence

Moderate for "no smaller single-file Linux in the places we looked", weak for "none exists".

What changed on the second pass:
- We found a **direct competitor**: DomLinux (2026-08-30) claims exactly our category (RV32 nommu Linux, `mini-rv32ima`-style emulator, one HTML file, no fetch) at **2,166,735 B** by GitHub metadata. Ours at 303,256 B is about 7.1 times smaller (2,166,735 / 303,256). The claim "first single-file in-browser Linux" is not true; DomLinux and LEAHHF both predate our claim and both use the single-file approach.
- LEAHHF's file size is still unmeasured, but the repo metadata puts its inputs at 7.1 MB and the encoded output at roughly 11 to 12 MB (derived), so it is larger than ours by a wide margin even on the lower bound.
- LinuxPDF is 6,284,304 B by HEAD, about 20 times ours, but it is a PDF.

What we did:
- Hacker News Algolia API with about 45 query variants, GitHub repo search through the REST API with about 40 queries and code-level inspection of the top single-file candidates, and web searches. The first pass's `gh search repos` returned nothing for multi-word queries; the REST search endpoint worked and was used instead.
- We did not run, download or time any candidate. DomLinux's boot is a claim from its README; we did not check that it works.
- Not reached: Lobsters, Hackaday search beyond one 2022 article, pouet and demozoo, Reddit (tool access closed), GitHub code search (not run; repo search only), non-English sources.
- Page fetches were summarised by a small model, so statements about what each page says may be incomplete.

Conclusion on the evidence: the best competitor we found is about seven times larger. A smaller one could exist in a corner we did not search, and a newer one could appear. The repo-creation dates show this category is moving fast (three entries in the last three months).

## Suggested wording

README and write-up:

> "The smallest single-file, no-fetch Linux we have found: 303,256 B of HTML boots a RISC-V no-MMU Linux kernel. The closest we know of is DomLinux at 2,166,735 B (GitHub file size), about 7 times larger. See [prior art](docs/notes/prior-art.md) for what we checked and how thin that search was. If you know of a smaller one, please open an issue and we will correct this."

Rules:
- Say "smallest we have found", never "the smallest", "first" or "only". Others (DomLinux, LEAHHF) were first to the single-file idea.
- Name the comparison and how its size was got ("GitHub file size, not run by us"). Do not say DomLinux "does not work"; we did not test it.
- "Smaller than LEAHHF" is safe only if phrased as "its inputs alone are 7.1 MB"; its built file was not measured.
- Do not compare against LinuxPDF without saying it is a PDF.
- A claim-free fallback: "a real Linux kernel in 303 KB of HTML".
