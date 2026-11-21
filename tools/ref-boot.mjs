#!/usr/bin/env node
// Drive the reference machine (mini-rv32ima + its Linux image) to a shell and
// record some commands (issue #10). Started by tools/ref-boot.sh; use `make ref-boot`.
//
// mini-rv32ima wants a terminal on stdin, so it runs under `script`, which
// gives it a pseudo-terminal. We log in, run a few commands, and stop. The whole
// console log, including the command output, goes to build/ref-boot.log.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSession } from './boot-driver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.REF_DIR ?? join(root, 'build/ref');

const s = startSession({
  label: 'ref-boot',
  command: 'script',
  args: ['-qfec', `${join(dir, 'mini-rv32ima')} -f ${join(dir, 'Image')}`, '/dev/null'],
  logFile: join(root, 'build/ref-boot.log'),
});

const COMMANDS = ['ls /', 'cat /proc/cpuinfo', 'uname -a', 'cat /proc/cmdline', 'cat /proc/interrupts'];
try {
  await s.waitFor(/login: $/, 'the login prompt', 120_000);
  s.send('root\n');
  await s.waitFor(/# $/, 'the shell prompt', 60_000);
  for (const c of COMMANDS) {
    s.send(`${c}\n`);
    await s.waitFor(/# $/, `output of "${c}"`, 30_000);
  }
  s.finish(true, `shell prompt reached, ${COMMANDS.length} commands ran`);
} catch (e) {
  s.finish(false, e.message);
}
