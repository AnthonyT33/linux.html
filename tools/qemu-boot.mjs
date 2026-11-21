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
//      in kernel/VERSION, then power off.
// The whole console log goes to build/qemu-boot.log for the notes.
//
// Overrides: BR_OUT (image directory), EXPECT_VERSION (to prove the check can fail).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const images = process.env.BR_OUT ?? '/br/out/images';
const pinned = /^KERNEL_VERSION=(.+)$/m.exec(readFileSync(join(root, 'kernel/VERSION'), 'utf8'))[1];
const expected = process.env.EXPECT_VERSION ?? pinned;

const qemu = spawn('qemu-system-riscv32', [
  '-M', 'virt', '-bios', 'none', '-cpu', 'rv32,mmu=off', '-m', '128M',
  '-nographic', '-no-reboot',
  '-kernel', join(images, 'Image'), '-initrd', join(images, 'rootfs.cpio'),
  '-append', 'console=ttyS0',
]);

let log = '';
let handler = null; // the current "wait for this text, then do that" step
const start = Date.now();

function finish(ok, message) {
  clearTimeout(timer);
  qemu.kill('SIGKILL');
  mkdirSync(join(root, 'build'), { recursive: true });
  writeFileSync(join(root, 'build/qemu-boot.log'), log.replace(/\r/g, ''));
  console.log(`${ok ? 'qemu-boot: ok' : 'qemu-boot: FAILED'} - ${message} (${((Date.now() - start) / 1000).toFixed(1)}s, log: build/qemu-boot.log)`);
  process.exit(ok ? 0 : 1);
}

// Wait until the console output (from the start of this step) matches `re`.
function waitFor(re, what, ms) {
  return new Promise((resolve, reject) => {
    const from = log.length;
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
    handler = () => {
      const m = re.exec(log.slice(from));
      if (m) { clearTimeout(t); handler = null; resolve(m); }
    };
    handler();
  });
}

qemu.stdout.on('data', (d) => { log += d.toString(); if (handler) handler(); });
qemu.stderr.on('data', (d) => { log += d.toString(); });
qemu.on('exit', (code) => finish(false, `QEMU exited early (code ${code})`));
const timer = setTimeout(() => finish(false, 'overall timeout'), 180_000);

try {
  await waitFor(/login: $/, 'the login prompt', 90_000);
  qemu.stdin.write('root\n');
  await waitFor(/# $/, 'the shell prompt', 30_000);
  qemu.stdin.write('uname -r\n');
  const m = await waitFor(/uname -r\r?\n(\S+)\r?\n[^\n]*# $/, 'uname output', 15_000);
  const banner = /Linux version (\S+)/.exec(log)?.[1];
  if (m[1] !== expected) finish(false, `uname -r says ${m[1]}, expected ${expected}`);
  if (banner !== expected) finish(false, `boot banner says ${banner}, expected ${expected}`);
  finish(true, `shell prompt reached, kernel ${m[1]} matches kernel/VERSION`);
} catch (e) {
  finish(false, e.message);
}
