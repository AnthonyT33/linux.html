# Held-out measurement of the CM coder (issue #97)

## What a held-out test is, and why the tuned figure was optimistic

We chose the model's constants, its 15 contexts and its masks by compressing one file (our kernel's Image) over and over and
keeping whatever made that file smaller. A number measured on the data you tuned on is not a prediction: some of the gain is
the method, and some is the model having learned the quirks of that one file (its particular instruction mix and repeated
sequences). A held-out test separates the two: compress files the tuning never saw, with the model unchanged, and compare
with the same baseline. Whatever gain survives belongs to the method. Here the baseline is xz with the RISC-V branch filter
and the project's LZMA2 settings.

## Method

Nothing in the model, the filter or the packer was changed. Each payload is what `tools/pack.js` compresses: the DTB followed by the Image.
- xz: `xz --format=raw --riscv --lzma2=preset=9e,lc=0,lp=2,pb=2` (xz 5.8.1, in the `linuxhtml-tools` container). On the v1 payload this
  gives 397,307 B, the same as the stream shipped in `versions/linux-v1-410297.html`, so the settings match.
- CM: `compress` of `tools/cm-encode.js` (our forward filter, then the model of `web/cm.js`). Every stream was decoded again with
  `uncm` and matched the input byte for byte. Decode seconds are Node 24 on this PC, run one payload at a time (the page
  is estimated at 2 to 3 times slower).
- Payloads: the tuned kernel is `build/kernel/Image` with `machine.dtb` (the current 303,256 B page's payload; the 298,415 B
  figure in `docs/SIZE.md` is from the earlier Image, which is why xz is 350,111 here and was 359,902 there). Version 1 is
  decoded from `versions/linux-v1-410297.html` (raw xz extracted from the page, decoded with xz; `PRINTK` on, 6.18.64).
  The reference is `build/ref/Image` (6.1.14, built by someone else, for mini-rv32ima) with `ref.dtb`. The third is our
  own config fragment rebuilt unchanged on Linux 6.12.118 (`kernel/build.sh` with the version overridden, 102 s;
  `PRINTK` off, LiteUART). 6.12 was feasible, so no 6.18 variant was needed.

## Results

| Payload | Raw (B) | xz+RISC-V (B) | CM (B) | CM smaller than xz | CM decode (s, Node) | Filter |
|---|---:|---:|---:|---:|---:|---|
| Tuned shipped kernel (6.18.64, v3d) | 1,005,912 | 350,111 | 290,277 | 17.1% | 6.8 | applied |
| Version 1 kernel (6.18.64, `PRINTK` on) | 1,158,528 | 397,307 | 330,652 | 16.8% | 8.0 | applied |
| Our config on Linux 6.12.118 | 1,230,396 | 437,830 | 387,253 | 11.6% | 8.4 | fallback (unfiltered) |
| Reference 6.1.14 mini-rv32ima Image | 3,478,288 | 1,055,508 | 952,193 | 9.8% | 23.2 | fallback (unfiltered) |

The filter's assertion (no unpaired `auipc x2` word) fires on the 6.12 and the 6.1.14 images, so CM coded them unfiltered while
xz still had its RISC-V filter. That handicaps CM on those two rows; the filter is worth several percent, so a filter
that handles that word would likely narrow the gap. It is not fixed here (no model or filter change in this issue).

## Reading it

- Version 1 is not independent: it is the same kernel version and nearly the same code as the tuned one with the boot messages
  left in, so 16.8% mostly says the tuning is not brittle against a nearby build.
- The two kernels from other source trees give 9.8% and 11.6%. The honest held-out gain is about 10 to 12%, not 17%. The
  tuned figure was optimistic by about 5 to 7 points, part of that from the filter fallback rather than the model.
- Decode time scales with size, about 7 s per MB in Node.
- Only one reference image and one other point release were measured; the held-out range is two points.
