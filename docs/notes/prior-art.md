# Prior art for in-browser Linux (issue #96)

Searched on 2026-11-28 for single-file or very small in-browser Linux systems. Nothing was downloaded or run, so **no file size below was measured**. "Stated" means the project's own page says it. "Not stated" means we looked and found no figure.

Our file: 303,256 B, a no-MMU RV32 Linux booted by a purpose-built emulator, in one HTML file with no network fetch.

## Table

| Project | Date | What it boots | File size | How the size was obtained |
| --- | --- | --- | --- | --- |
| [LEAHHF](https://github.com/superwibr/LEAHHF) | repo created 2026-09-20, last push 2026-11-02 (GitHub API) | Buildroot Linux (x86), single HTML file, v86 emulator | Not measured | The README gives no size and the repo has no releases. The GitHub API reports the whole repo (sources and lockfile) as about 9 MB, which is not the output file size. The built file was not obtained. |
| [LinuxPDF](https://github.com/ading2210/linuxpdf) | 2025 (license header; press coverage 2025-02-16) | 32-bit RISC-V Buildroot (TinyEMU examples), 64-bit Alpine optional; TinyEMU compiled to asm.js inside a PDF | Not measured | No figure in the README or in [The Register](https://www.theregister.com/2025/02/16/dev_linux_pdf/). It is a PDF, not HTML, and boot takes up to a minute. |
| [WebCM](https://github.com/edubart/webcm) (Cartesi Machine) | not stated | Alpine Linux, RISC-V | 32 MiB, stated | README: "a single 32MiB WebAssembly file" holding emulator, kernel and Alpine. Not measured. |
| [JSLinux](https://bellard.org/jslinux/tech) (TinyEMU) | 2011 first version; TinyEMU-based JS 2016 | x86, RISC-V 32 and 64 Buildroot and Fedora | Not stated | The tech page gives no sizes. Images appear to be fetched over the network (see below). |
| [jor1k](https://github.com/s-macke/jor1k) | 2013 | OpenRISC 1000 Linux | Not stated | No size on the pages read. Fetches its images. |
| [v86](https://github.com/copy/v86) | 2016 HN post; first release date not found | Many x86 OSes, including Buildroot and Arch Linux | Not stated | README gives no build sizes. Demos load images by XHR. |
| [Microterm](https://microterm.dev/) | 2026-02 (HN) | Alpine RISC-V64 on TinyEMU | Not stated | Site gives no sizes. |
| [Cartesi WASM terminal](https://github.com/edubart/cartesi-wasm-term) | 2023-08 (HN) | RISC-V Linux, Cartesi Machine | Not measured | Not looked up further. |
| [shiro.computer](https://shiro.computer/show) | 2026-02-18 (HN) | Not Linux. A Unix-like shell with an x86-64 emulator for tools. The HN title says "single HTML file (420 KB)". | 420 KB, stated in the HN title | Not measured. Listed because a reader might confuse it with ours. It does not boot a kernel, as far as the page shows. |
| [sim.html](https://github.com/basherbots/sim.html) | not stated | jor1k fork, scripted by URL | Not stated | Repo page shows no sizes. |

Candidates mentioned in the design document (mini-rv32ima, r2, the 789 KB kernel post) are emulators or kernels, not single-file browser Linux builds, and are not repeated here.

## Emulators that fetch their kernel over the network

Noted, not ranked, and not single-file by definition: JSLinux and TinyEMU's web build (config files and images served from the host), jor1k, v86 demos (disk images loaded by XHR, so a web server is needed), and the Cartesi-based terminals. The small ones among them still need a server for the payload.

## How strong is the evidence

Weak. What we did:
- Web search, GitHub repo search through `gh` (it returned nothing for every query, so it is not evidence), and the Hacker News Algolia API.
- Reddit search could not be run (the tool's API access is closed).
- No demo-scene or sizecoding archives were reached (js1k, pouet and similar returned nothing relevant, and we could not search them directly).
- Page fetches were summarised by a small model. Dates and sizes above come from those summaries plus the GitHub API for LEAHHF.

The absence of a smaller single-file Linux in these results is therefore weak evidence. The one nearest competitor in kind, LEAHHF, has no stated size, and as a v86 x86 build with Buildroot it is very likely larger, but that is a guess until its built file is measured.

## Suggested wording

README and write-up:

> "As far as we have found, the smallest Linux that boots from a single HTML file with no network fetch: 303,256 B. See [prior art](docs/notes/prior-art.md) for what we checked and how weak our search was. If you know of a smaller one, please open an issue and we will correct this."

Avoid "the smallest", "first" or "the only". Do not claim "smaller than LEAHHF" until someone has built it and measured the file. If the claim is cut down, "a real Linux kernel in 303 KB of HTML" says the same thing without a comparison.
