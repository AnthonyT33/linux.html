# Can linux.html reach 256 KiB? An assessment (after #64, #65, #76)

Written 2026-11-23, with `linux.html` at 410,297 B (the 512 KiB stretch is met with 113,991 B to spare). The target is 262,144 B.

## Where we stand (measured)

| Part | In file |
| --- | ---: |
| kernel (xz stream + escapes) | 398,481 |
| user programs | 1,674 |
| DTB | 297 |
| emulator | 4,134 |
| inspector | 1,317 |
| page, unpacker, LZMA2 decoder | 4,397 |
| **total** | **410,297** |

Everything except the kernel is 11.8 KB. To reach 262,144 the kernel stream has to fall to about 245 KB once a context-mixing decoder (3 to 5 KB) is paid for: **about 150 KB, or 38%, off a stream that is already xz-compressed with the RISC-V filter.** Dropping the inspector (#66, 1.3 KB) is free change.

## Levers, with how sure the number is

| Lever | Issue | Estimated saving in file | Basis |
| --- | --- | ---: | --- |
| Context mixing (zpaq, generic model) in place of xz | #77 | 28 KB | **Measured offline**: zpaq -m5 368,598 B against xz+riscv 402,632 B on the same Image (-8.4%). Our tuned xz is 397,307 B. A decoder in JavaScript is not written; zpaq decodes 1.16 MB in 3.3 s natively, so expect 10 to 20 s in the page |
| A RISC-V-aware CM model (instruction fields as contexts) | #77 | 10 to 15 KB more | Estimate; the generic model knows nothing about instructions |
| No kernel messages: `PRINTK=n`, no boot output | #81 | 25 to 35 KB | printk-level strings are 10,500 B of gzip (**measured**); printk.o (38 KB pre-link) and part of vsprintf are the rest (estimate). Needs a console that does not depend on printk |
| Minimal console and terminal layer in place of 8250 + serial core + tty + n_tty | #78, #79 | 25 to 35 KB | drivers/tty is 118 KB pre-link (**measured**, upper bound). Needs kernel patches |
| Smaller scheduler | none yet | 15 to 25 KB | sched/ is 115 KB pre-link; there is no Kconfig switch for it, so a patch |
| clk, of, irqchip, driver core, time trimmed by patch | none yet | 20 to 35 KB | those subsystems are 290 KB pre-link; needs `COMMON_CLK` and PLIC/APLIC patches |
| Compressed instructions (C extension) | #62, #63 | 25 to 40 KB before CM, less after | Estimate: code is about a quarter smaller raw, but compressed code compresses worse. The emulator and every program also change |
| Link-time dead-code removal | #80 | 10 to 20 KB | Estimate; gcc LTO is not supported for the RISC-V kernel, so this means more manual `-ffunction-sections` work |

The pre-link subsystem sizes overstate what a cut buys: the linker row is -38% (`--gc-sections` and relaxation). The estimates above already shrink them, but they are estimates, not measurements, except where marked.

## Adding them up

- Everything listed adds up to about 160 to 250 KB, but the levers overlap. A patch that removes tty code also removes bytes that CM would have squeezed, and C and CM both attack code redundancy. A realistic combined saving is **110 to 150 KB**.
- That lands the file at **260 to 300 KB**: 256 KiB is at the edge of what the whole list can deliver, and the likelier result is a little above it.

Cheap, low-risk steps on the way (config and the packer only, no kernel patches): `PRINTK=n` plus a console, minimal tty, then CM. Estimated file sizes: about 350 KB after printk and the tty cut, about 320 KB after CM. A **384 KiB** (393,216 B) goal is reachable with the low-risk levers; 320 KB would need a patch or two as well.

## What 256 KiB would cost

- **Maintenance:** five or six kernel patches against 6.18.64, none upstreamable. Each is a source offer and a re-test on every kernel bump.
- **Boot time:** a CM decoder in JavaScript adds an estimated 10 to 20 s before the first message; today the whole boot is a few seconds.
- **Debuggability:** no boot messages and no printk means a failed boot shows nothing. The inspector would be the only way to see what happened, so keep it.
- **Risk to the learning goal:** the kernel stops being "Linux with options turned off" and becomes "Linux with parts cut out", which is harder to review.

## Recommendation

1. Stay at 410 KB for now; the stretch goal is met with margin.
2. If a next target is wanted, take **384 KiB** through the low-risk levers: #81/#78 (no printk), #79 (minimal tty), #66 (inspector build switch). Measure each in a build before committing to the next.
3. Treat 256 KiB as a decision to make only after the 384 KiB step shows how much the patches really give. I rate the full 256 KiB at roughly one chance in three, and it costs the most reviewable-ness.

## Gaps in this assessment

- No lever was built here; only the xz and CM figures are measured, offline.
- The C extension saving and the DCE saving are estimates with wide ranges.
- The JavaScript CM decoder's speed and size are guesses.
