#!/usr/bin/env node
// Boot the reference image (tools/qemu-build.sh) in QEMU and check it (issue #12).
// Runs INSIDE the toolchain container; use `make qemu-boot`.
//
// Steps, each with a timeout so a hang fails instead of waiting forever:
//   1. start qemu-system-riscv32 (virt machine, MMU off) with the kernel and
//      the initramfs;
//   2. wait for the "login:" prompt, type "root";
//   3. wait for the shell prompt "# ", run `uname -r`;
//   4. check that `uname -r` and the boot banner both say the version pinned
//      in kernel/VERSION.
// The whole console log goes to build/qemu-boot.log for the notes.
//
// Overrides: BR_OUT (image directory), EXPECT_VERSION (to prove the check can fail).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSession } from './boot-driver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const images = process.env.BR_OUT ?? '/br/out/images';
const pinned = /^KERNEL_VERSION=(.+)$/m.exec(readFileSync(join(root, 'kernel/VERSION'), 'utf8'))[1];
const expected = process.env.EXPECT_VERSION ?? pinned;

const s = startSession({
  label: 'qemu-boot',
  command: 'qemu-system-riscv32',
  args: [
    '-M', 'virt', '-bios', 'none', '-cpu', 'rv32,mmu=off', '-m', '128M',
    '-nographic', '-no-reboot',
    '-kernel', join(images, 'Image'), '-initrd', join(images, 'rootfs.cpio'),
    '-append', 'console=ttyS0',
  ],
  logFile: join(root, 'build/qemu-boot.log'),
});

try {
  await s.waitFor(/login: $/, 'the login prompt', 90_000);
  s.send('root\n');
  await s.waitFor(/# $/, 'the shell prompt', 30_000);
  s.send('uname -r\n');
  const m = await s.waitFor(/uname -r\r?\n(\S+)\r?\n[^\n]*# $/, 'uname output', 15_000);
  const banner = /Linux version (\S+)/.exec(s.log())?.[1];
  if (m[1] !== expected) s.finish(false, `uname -r says ${m[1]}, expected ${expected}`);
  if (banner !== expected) s.finish(false, `boot banner says ${banner}, expected ${expected}`);
  s.finish(true, `shell prompt reached, kernel ${m[1]} matches kernel/VERSION`);
} catch (e) {
  s.finish(false, e.message);
}
