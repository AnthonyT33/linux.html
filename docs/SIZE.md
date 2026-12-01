# Size log

Kernel baseline (#46, 2026-11-22): Linux 6.18.64, tinyconfig + kernel/config.fragment. Image 1,913,772 B raw, 731,786 B gzip -9n.

Measured after make kernel with: docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh -c 'wc -c < build/kernel/Image; gzip -9n < build/kernel/Image | wc -c'

The cap is 1,048,576 bytes for `linux.html`. Every size-reducing change gets a line in the change log below: date, change, bytes saved. `make size` (later) measures the real file; this page starts with the offline ceiling experiment.

## Compression experiment (#13, 2026-11-21)

`tools/compress-experiment.sh <kernel>` reproduces these tables (run in the toolchain container; `tests/compress-experiment-test.sh` checks it on a small generated file). Every output is decompressed and compared with the original before it is reported.

Tools: xz 5.8.1 (`-9e`; the RISC-V filter is `--riscv`), gzip 1.13 (`-9`), and zpaq 7.15 (`-method 5`, a context-mixing compressor, built from the pinned source release in the script). Decompression is the best of three runs of the command-line tool, single thread, inside Docker Desktop on Windows 10: a rough guide to relative cost only.

**Columns.** *base64* is 4 characters per 3 bytes. *1 B/char* assumes a single-byte-charset file with one byte per character, plus one extra byte for every byte that needs a backslash escape in a JS string (NUL, LF, CR, backslash, single quote). *UTF-8* is the same bytes written as characters into a UTF-8 file, where every byte of 0x80 or more takes two bytes. Both of the last two are estimates; a real packer will differ by a little.

### Reference kernel: mini-rv32ima's prebuilt Linux 6.1.14 (3,476,752 B, initramfs built in)

| Format | Size (B) | % of raw | base64 (B) | 1 B/char (B) | UTF-8 (B) | Decompress (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| raw | 3476752 | 100.0 | 4635672 | 4267533 | 5244179 | - |
| gzip -9 | 1560139 | 44.9 | 2080188 | 1587079 | 2409266 | 31 |
| xz -9e | 1142724 | 32.9 | 1523632 | 1164948 | 1736411 | 78 |
| xz+riscv -9e | 1066968 | 30.7 | 1422624 | 1087838 | 1621734 | 59 |
| cm (zpaq -m5) | 982749 | 28.3 | 1310332 | 1002297 | 1492876 | 10317 |

### QEMU-built kernel: Linux 6.18.64, Buildroot defconfig, untrimmed (6,056,252 B, initramfs separate)

| Format | Size (B) | % of raw | base64 (B) | 1 B/char (B) | UTF-8 (B) | Decompress (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| raw | 6056252 | 100.0 | 8075004 | 7494005 | 9491858 | - |
| gzip -9 | 3153251 | 52.1 | 4204336 | 3207950 | 4833592 | 45 |
| xz -9e | 2586448 | 42.7 | 3448600 | 2636800 | 3929782 | 117 |
| xz+riscv -9e | 2422332 | 40.0 | 3229776 | 2469658 | 3682469 | 111 |
| cm (zpaq -m5) | 2258474 | 37.3 | 3011300 | 2302907 | 3430427 | 21013 |

### What the numbers say

| Step | Design's estimate | Reference kernel | QEMU kernel |
| --- | --- | --- | --- |
| xz instead of gzip | about 30% smaller | 26.8% smaller | 18.0% smaller |
| RISC-V filter before xz | a further 7 to 8% | 6.6% | 6.3% |
| Context mixing instead of xz+riscv | unmeasured (up to 15% on JavaScript) | 7.9% smaller | 6.8% smaller |
| One byte per character instead of base64 | removes most of the 33% | 1,087,838 instead of 1,422,624 (xz+riscv): 23.5% smaller | 2,469,658 instead of 3,229,776: 23.5% smaller |

- **XZ's gain over gzip is below the design's 30%** on both kernels, and much lower on the 6.18 one (18%). The design quotes the 30% from the xz patch notes for kernels; I did not investigate why ours differ (neither kernel is trimmed, and the two builds differ in compiler and options). The filter's gain (6 to 7%) is close to the quoted 7 to 8%.
- **Context mixing gives 7 to 8% beyond xz+riscv with a generic model.** zpaq has no RISC-V instruction model, so this is the floor for the idea, not its ceiling; a model that knows instruction fields should do better. The price is speed: about 10 s for 3.5 MB of output as a native program, 21 s for 6 MB, against well under a tenth of a second for xz. A JavaScript decoder in the page will be slower than native, and on a cold page that wait is before the first boot message, so the speed matters as much as the size.
- **The UTF-8 column is a warning.** Writing each compressed byte as one character into a UTF-8 file costs about 1.5 bytes per byte, worse than base64's 1.33. The byte-per-character idea only pays if the file is a single-byte charset (or the page decodes the bytes some other way); that is an encoding edge case to test per browser (design, "256 KiB stretch").
- **Nothing here fits the cap yet.** The smallest reference-kernel result, 1,002,297 B with context mixing and 1 byte per character, would leave 46,279 B for everything else in the page: the emulator, a decoder, and the userland. The reference image is a kernel with a built-in root filesystem. Shrinking the kernel itself (Milestones 5 and 7) comes before any compression lever can reach 1 MiB, and the 6.18 kernel needs to lose most of its 6 MB first.
- **Container overhead is small but present.** `xz` output includes the `.xz` container (tens of bytes); zpaq's archive adds a header and index (hundreds of bytes). Neither changes the picture; a real decoder would use raw streams.
- **What a branch filter does.** RISC-V jumps and calls carry a relative offset, so identical calls to the same function look different at every call site. The filter rewrites those offsets as absolute targets, so repeated calls to one target become identical byte strings and compress better. Un-filtering is a cheap pass over the output.

## Stage 1, first full build (#38, 2026-11-22)

`make` packs the reference kernel (stand-in until Milestone 5): DTB then image, one `gzip -9n` member, base64, inside one classic `<script>`.

| Part | Bytes |
| --- | --- |
| Image (reference, initramfs inside) | 3,476,752 |
| DTB | 1,536 |
| gzip of DTB + Image | 1,561,234 |
| base64 of that, in the file | 2,081,646 |
| code in the script (emulator 4,134 + terminal, loop, glue, unpacker 175) | 5,402 |
| HTML outside the script | 200 |
| **linux.html** | **2,087,248** |
| over the 1,048,576 cap | 1,038,672 |

Notes: the gzip step is GNU `gzip -9n`, not Node's zlib: Node bundles Chromium's zlib fork and gave 1,587,997 B on the same payload (+26,763 B, +35.7 KB in the file). The earlier 1,560,139 B figure is `gzip -9` of the Image alone; the DTB adds about 1,095 B. The 1 B/char cell above (1,587,079) is a different measurement (stage-2 style) and must not be read as this gzip size. The gap to the cap is Milestone 7's job (xz with the RISC-V filter, byte-per-char).

## Change log

| Date | Change | Bytes saved |
| --- | --- | --- |
| 2026-11-23 | Baseline table (#59), see above | 0 |
| 2026-11-23 | #61: the seven `RD_*` initramfs decompressors off (with their zlib, bzip2, LZMA, XZ, LZO, LZ4 and zstd libraries). linux.html 986,316 -> 910,652; Image raw 1,913,516 -> 1,807,020 (-106,496) | 75,664 |
| 2026-11-23 | #61: `VT` off, which also drops `INPUT` (only VT selected it), serio, the PS/2 keyboard and mouse drivers, HID and the dummy console. linux.html 910,652 -> 757,574; Image raw 1,807,020 -> 1,570,756 (-236,264) | 153,078 |
| 2026-11-23 | #61: `INPUT` off named in the fragment, so a new select cannot bring it back unnoticed. Same `.config` and Image size as the line above; linux.html 757,576 (+2: the banner's build host, see `docs/notes/m7.md`) | 0 |
| 2026-11-23 | #61: `UNIX98_PTYS` and `LEGACY_PTYS` off (pty driver and devpts). linux.html 757,576 -> 752,216; Image raw 1,570,756 -> 1,562,496 (-8,260) | 5,360 |
| 2026-11-23 | #61: `BINFMT_ELF_FDPIC` off (and `ELFCORE` with it). linux.html 752,216 -> 747,592; Image raw 1,562,496 -> 1,562,432 (-64; non-zero bytes -4,211, the rest became alignment padding) | 4,624 |
| 2026-11-23 | #61: `RISCV_EFFICIENT_UNALIGNED_ACCESS` instead of the default `RISCV_PROBE_UNALIGNED_ACCESS` (no misaligned-access trap emulation or boot-time probe; no `-mstrict-align`). linux.html 747,592 -> 745,227; Image raw 1,562,432 -> 1,554,240 (-8,192) | 2,365 |
| 2026-11-23 | #61: `LOG_BUF_SHIFT=12` (printk ring 4 KiB instead of 128 KiB; its zero-filled record arrays shrink). linux.html 745,227 -> 743,484; Image raw 1,554,240 -> 1,157,440 (-396,800) | 1,743 |
| 2026-11-23 | #61: `INITRAMFS_PRESERVE_MTIME` off (unpacked files no longer take the archive's mtime, which is 0 anyway). Measured with a fixed container hostname, so no build-host noise: linux.html 743,483 -> 743,166; Image raw unchanged at 1,157,440 (non-zero bytes -522); archive byte-identical | 317 |
| 2026-11-23 | #64 (spec 0055): the payload is raw xz (RISC-V filter, LZMA2 lc0 lp2 pb2) decoded by our own 1,948 B `web/lzma.js`, in place of gzip and `DecompressionStream`. linux.html 743,460 -> 539,460 (xz 397,307 B; base64 529,743 B) | 204,000 |
| 2026-11-23 | #65 (spec 0056): payload as bytes in a windows-1252 page (`<meta charset=l1>`), not base64. Escapes cost 3,145 B (0.79%); the decoder is 192 B. linux.html 539,460 -> 410,297. **Under 524,288 (512 KiB) by 113,991 B**; `make size CAP=524288` passes | 129,163 |
| 2026-11-23 | #81 (spec 0057), version 2: `PRINTK` off, `LOG_BUF_SHIFT` with it (no boot log, message strings, log ring or `syslog`). Fixed container hostname; the banner is gone, so no build-host noise. linux.html 410,042 -> 375,899; Image raw 1,157,440 -> 1,045,920 (-111,520) | 34,143 |
| 2026-11-23 | #81 (spec 0057): `/bin/dmesg` removed (nothing left for it to read). Archive 6,144 -> 5,632 B; the Image stays 1,045,920 B raw (alignment padding takes the freed bytes). linux.html 375,899 -> 375,792 | 107 |
| 2026-11-23 | #81 (spec 0057): `INIT_STACK_NONE` instead of the default `INIT_STACK_ALL_ZERO` (no zeroing of stack variables at function entry; no MMU, so it protected nothing). linux.html 375,792 -> 372,591; Image raw 1,045,920 -> 1,037,728 (-8,192). **Under 393,216 (384 KiB) by 20,625 B**; `make size CAP=393216` passes | 3,201 |
| 2026-11-24 | #77 (spec 0058), version 3: the payload is compressed by our own context-mixing coder (web/cm.js, 2,841 B minified; 15 hashed contexts, mixers, APM, own JAL/AUIPC filter) in place of xz + web/lzma.js (1,948 B). Stream 359,902 -> 298,415 B (-61,487); page and unpacker 5,316 B. linux.html 372,591 -> 311,549. Decode about 8 s (was well under 1 s). **Under 327,680 (320 KiB) by 16,131 B** | 61,042 |
| 2026-11-24 | #77 follow-on (spec 0059), version 3: the console is mainline's LiteUART driver (polled) in place of the 8250 driver; `emulator/uart.js` answers the two LiteUART registers it needs (+0x08 RXEMPTY, +0x10 EV_PENDING) beside its 8250 ones (+20 B); the DTB lists both compatibles. Console is `ttyLXU0`. Image raw 1,037,728 -> 1,004,824 (-32,904); cm stream 298,415 -> 290,408; linux.html 311,549 -> 303,364. First prompt at 5,963,776 steps (was 6,029,312) | 8,185 |
| 2026-11-25 | #77 follow-on (spec 0061), version 3: `tools/flatcc.sh` drops the unwind tables (`-fno-asynchronous-unwind-tables -fno-unwind-tables`, the pair the kernel already uses; the six packed programs 3,992 -> 3,640 B, -109 B in the file) and zeroes the gap elf2flt leaves unwritten between the end of `.text` and the data (heap residue, so builds differed run to run; -35 B more, and `linux.html` is reproducible again). linux.html 303,364 -> 303,220. Spec 0060 (Kconfig sweep, all five candidates rejected) saved nothing | 144 |
| 2026-11-27 | #93 (spec 0063): the boot timeline records init (the first ECALL from U-mode, through the existing `cpu.t` trap hook, no emulator bytes) and the shell prompt (each marker searched for on its own, in any order) on our kernel, with no kernel text. Search -4 B, hook +40 B; page and unpacker 5,316 -> 5,352. linux.html 303,220 -> 303,256; first prompt unchanged at 5,963,776 steps (commits `cde7dd2`, `8d37b78`, `9a91f12`, `c923a96`) | -36 |
| 2026-12-01 | #95 (spec 0064): unpacking runs in slices of 65,536 bytes (model and uncm are generators, one slice per timer callback, a dot after each), so a slow phone shows progress. Owner raised the byte budget from 60 to 84 B after spike C0. Page and unpacker 5,352 -> 5,434; payload byte-identical; linux.html 303,256 -> 303,338; first prompt unchanged at 5,963,776 steps; Node decode 1.02x (commits `83542fa`, `19d1156`, `38d695e`, `698e4a3`) | +82 |

Our kernel packed (#48, 2026-11-22): linux.html 984,116 B (image 1,913,772; gzip 732,195; dtb 1,088), 64,460 B under the cap.

Initramfs packed (#52, 2026-11-23): linux.html 984,247 B (+131 B; Image raw unchanged at 1,913,772 B, gzip +73 B), 64,329 B under the cap. Archive 1,536 B (hello.flt 304 B).

Init and stub sh packed (#53, 2026-11-23): linux.html 984,792 B (+545 B vs #52; init.flt 368 B, sh.flt 448 B, CONFIG_HZ_100 raw Image -256 B, gzip +225 B), 63,784 B under the cap.

Shell packed (#54, 2026-11-23): linux.html 985,344 B (+552 B vs #53; sh.flt 1,452 B replaces the 448 B stub), 63,232 B under the cap.

Tools packed (#55, 2026-11-23): linux.html 985,996 B (+652 B vs #54), 62,580 B under the cap. Per binary: cat 440, dmesg 384, ls 504, mkdir 344, rm 344, sh 1,452, init 368 (hello 304, not packed). Packed programs 3,836 B of the 61,440 B budget.

Pipes and redirection packed (#56, 2026-11-23): linux.html 986,318 B (+322 vs #55; sh.flt 1,992 B, +540), 62,258 B under the cap. Per binary: sh 1,992, cat 440, dmesg 384, ls 504, mkdir 344, rm 344, init 368. Packed programs 4,376 B of 61,440 B.

## Milestone 7 baseline (#59, 2026-11-23)

`make size` prints this table after the report lines (method in `tools/README.md`: each part is charged what the compressed stream would lose without it; budgets are informative, only the cap fails the build). Kernel built from 6.18.64 with our config and the initramfs of #56.

| Component | Raw | Compressed alone | In file | Budget | Margin |
| --- | ---: | ---: | ---: | ---: | ---: |
| kernel | 1907372 | 731642 | 975523 | 778240 | -197283 |
| user programs | 6144 | 2210 | 2439 | 61440 | 59001 |
| dtb | 1088 | 467 | 501 | 2048 | 1547 |
| emulator | 4134 | 2152 | 4134 | 12288 | 8154 |
| inspector | 1317 | 871 | 1317 | 16384 | 15067 |
| page and unpacker | 2405 | - | 2405 | 10240 | 7835 |
| total | - | - | 986319 | 1048576 | 62257 |

The user-programs row exists only when `initramfs.cpio` sits beside the Image and its bytes occur inside it; otherwise the row is `-` and the kernel row covers the whole Image (reference kernel, test kernels). The kernel is 197,283 B over its budget (778,240 B). The cap is met because the 164 KiB reserve (167,936 B) and about 91,604 B of unused budget for the emulator, inspector, page and programs absorb it (167,936 + 91,604 - 197,283 = 62,257, the cap margin). The total is 1 B above the #56 figure (986,318) because the Image was rebuilt; `pack.js` gives identical bytes from the same Image. Cutting the kernel is the rest of Milestone 7.

## After the kernel option cuts (#61, 2026-11-23)

`make size` on the final fragment (seven cuts, change log above; details in `docs/notes/m7.md`, "#61"). Image raw 1,157,440 B.

| Component | Raw | Compressed alone | In file | Budget | Margin |
| --- | ---: | ---: | ---: | ---: | ---: |
| kernel | 1151296 | 548716 | 731622 | 778240 | 46618 |
| user programs | 6144 | 2210 | 3404 | 61440 | 58036 |
| dtb | 1088 | 467 | 604 | 2048 | 1444 |
| emulator | 4134 | 2152 | 4134 | 12288 | 8154 |
| inspector | 1317 | 871 | 1317 | 16384 | 15067 |
| page and unpacker | 2405 | - | 2405 | 10240 | 7835 |
| total | - | - | 743486 | 1048576 | 305090 |

`linux.html` 743,486 B (242,830 B less than #61's baseline, a rebuild of the #60 tree at 986,316 B; 242,833 B less than the 986,319 B of the #59 table above), 305,090 B under the cap and 256,514 B under 1,000,000. The kernel is now 46,618 B under its budget instead of over: 197,281 B over in #61's baseline rebuild (kernel row 975,521 B), 197,283 B in the #59 table (975,523 B). The two are builds of the same config and differ by a few bytes, like any two builds (the banner's build host, `docs/notes/m7.md`). The programs' and the DTB's in-file figures rose (2,440 to 3,404 and 499 to 604) although their bytes did not change: each is charged what the stream loses without it, and that depends on the rest of the stream, which changed (not investigated further).

Held-out check of the CM coder (issue #97): on kernels it was not tuned on, CM is 9.8% to 11.6% smaller than xz+RISC-V filter (16.8% on version 1, 17.1% on the tuned kernel); see `docs/research/cm/HELD-OUT.md`.
