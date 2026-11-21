// Shared by tools/qemu-boot.mjs and tools/ref-boot.mjs: run a machine as a
// child process, watch its console output, and type into it.
//
// A session keeps the whole console log. waitFor() resolves when output that
// arrives AFTER the call matches a pattern; a step that never matches times out
// instead of hanging. finish() writes the log, prints one summary line and
// exits (0 = ok).
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function startSession({ label, command, args, logFile, overallMs = 180_000 }) {
  const child = spawn(command, args);
  let log = '';
  let handler = null; // the step currently waiting for some output
  const start = Date.now();

  function finish(ok, message) {
    clearTimeout(timer);
    child.kill('SIGKILL');
    mkdirSync(dirname(logFile), { recursive: true });
    writeFileSync(logFile, log.replace(/\r/g, ''));
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`${label}: ${ok ? 'ok' : 'FAILED'} - ${message} (${secs}s, log: ${logFile})`);
    process.exit(ok ? 0 : 1);
  }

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

  child.stdout.on('data', (d) => { log += d.toString(); if (handler) handler(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  child.on('exit', (code) => finish(false, `process exited early (code ${code})`));
  const timer = setTimeout(() => finish(false, 'overall timeout'), overallMs);

  return { send: (text) => child.stdin.write(text), waitFor, finish, log: () => log };
}
