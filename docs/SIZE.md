# Size log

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

## Change log

| Date | Change | Bytes saved |
| --- | --- | --- |
| | (none yet) | |
