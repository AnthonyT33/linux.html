# Built versions of linux.html

Each file is the finished one-file page for a size milestone, kept so they can be opened without a rebuild
(`linux.html` itself is a build output and stays untracked). Open one in a browser; it unpacks itself and boots.

| File | Bytes | What changed |
|---|---|---|
| linux-v1-410297.html | 410,297 | milestone 6 result |
| linux-v2-372591.html | 372,591 | PRINTK=n, INIT_STACK_NONE, no dmesg (spec 0057) |
| linux-v3-311549.html | 311,549 | own context-mixing payload coder replaces xz (spec 0058) |
| linux-v3b-303364.html | 303,364 | LiteUART console replaces the 8250 driver (spec 0059) |
| linux-v3c-303220.html | 303,220 | flat programs without unwind tables (spec 0061) |
| linux-v3d-303256.html | 303,256 | inspector timeline records init and the shell prompt (spec 0063) |
| linux-v3e-303338.html | 303,338 | unpacking in slices with a dot after each (spec 0064) |

Host them without `charset=utf-8` in the Content-Type (see docs/SIZE.md).
