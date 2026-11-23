// The shell, userland/sh.c and its tokeniser userland/tok.h (issues #54, #56). Two ways of looking at it:
//
// - tests/tok-check.c is built with the host's cc under ASan and UBSan and splits one line per run, so the tokeniser's
//   quoting, `;`, `|`, `<`, `>` and blank rules, and its buffer bounds, are observed as the words, the redirections and the
//   separator it returns. The harness is told nothing about how tok works: it hands over an exact-size string, an exact-size
//   word vector and an exact-size redirection vector, and prints everything in hex.
// - userland/sh.c is built as a static ELF by tools/flatcc.sh and run under qemu-riscv32 with a script on stdin: the
//   prompt, the builtins, external commands, pipes, redirections, the reported status, and the line-length bounds are read
//   from stdout, stderr, the exit code and the files left in a temp directory. /bin/<name> under qemu is the host's binary,
//   so a host `ls /proc/self/fd` shows what the shell let a child inherit, and `ls /proc/$PPID/fd` run by the host's dash
//   shows the shell's own table: the guest has no /proc, so this is the only place a leaked fd can be seen.
//
// A missing host cc, cross gcc or qemu-riscv32 fails when LHTML_IN_CONTAINER=1 (hint: make image) and is skipped on a
// host, the same rule as sys.test.mjs:
//
//   docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools node --test tests/sh.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IN_CONTAINER = process.env.LHTML_IN_CONTAINER === '1';
const TOOL = 'riscv32-buildroot-linux-uclibc-';
const TMP = mkdtempSync(join(tmpdir(), 'sh-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

function which(cmd) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, cmd);
    if (dir && existsSync(p)) return p;
  }
  return null;
}
const HOSTCC = which('cc'), CC = which(`${TOOL}gcc`), QEMU = which('qemu-riscv32');

function gated(name, needs, fn) {
  const missing = Object.keys(needs).filter((n) => !needs[n]);
  if (!missing.length) return test(name, fn);
  const why = `${missing.join(' and ')} not found; run in the container (make image)`;
  if (IN_CONTAINER) return test(name, () => assert.fail(why));
  return test(name, { skip: why }, () => {});
}
const needNative = { 'host cc': HOSTCC };
const needBuild = { 'cross gcc': CC };
const needRun = { 'cross gcc': CC, 'qemu-riscv32': QEMU };

let n = 0;
const fresh = () => { const d = join(TMP, `d${n++}`); mkdirSync(d); return d; };

const buildTokCheck = (out) => spawnSync(HOSTCC, ['-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined', '-fno-sanitize-recover=all',
  '-Iuserland', '-o', out, 'tests/tok-check.c'], { cwd: ROOT, encoding: 'utf8' });

let tokBin;
function tokCheck() {
  if (!tokBin) {
    const out = join(fresh(), 'tok-check');
    const r = buildTokCheck(out);
    assert.equal(r.status, 0, `tok-check did not build:\n${r.stderr}`);
    tokBin = out;
  }
  return tokBin;
}

// The stage list tok-check prints for `input`: per stage its words, its redirections as [op, target] pairs and its separator
// ('|', ';', or '-' for the end of the string), in the order tok returned them.
function split(input) {
  const r = spawnSync(tokCheck(), [input], { encoding: 'utf8', env: { ...process.env, ASAN_OPTIONS: 'detect_leaks=0' } });
  assert.equal(r.status, 0, `tok-check exited ${r.status} on ${JSON.stringify(input)}:\n${r.stderr}`);
  const lines = r.stdout.split('\n');
  assert.deepEqual(lines.slice(-2), ['END', ''], `tok-check output was cut short:\n${r.stdout}`);
  const fromHex = (w) => Buffer.from(w.slice(1), 'hex').toString('utf8');
  const list = (rest) => (rest === '' ? [] : rest.split(' '));
  const stages = [];
  for (let i = 0; i < lines.length - 2; i += 3) {
    const [c, rd, sp] = lines.slice(i, i + 3);
    assert.deepEqual([c[0], rd[0], sp[0]], ['C', 'R', 'S'], `unexpected tok-check lines ${JSON.stringify(lines.slice(i, i + 3))}`);
    stages.push({
      words: list(c.slice(1)).map(fromHex),
      redirs: list(rd.slice(1)).map((p) => { const k = p.indexOf(':'); return [p.slice(0, k), fromHex(p.slice(k + 1))]; }),
      sep: sp.slice(1),
    });
  }
  return stages;
}
const st = (words, redirs = [], sep = '-') => ({ words, redirs, sep });

gated('AC1: tests/tok-check.c builds with userland/tok.h under ASan and UBSan with no warnings', needNative, () => {
  const out = join(fresh(), 'tok-check');
  const r = buildTokCheck(out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

const a512 = Array(512).fill('a');
const ROWS = [
  ['T1 two plain words', 'echo ok', [['echo', 'ok']]],
  ['T2 an empty line is one empty command', '', [[]]],
  ['T3 only blanks is one empty command', '  \t ', [[]]],
  ['T4 spaces and tabs separate words and leading and trailing blanks are dropped', ' \t a \t b\t', [['a', 'b']]],
  ['T5 single quotes keep blanks and are removed', "'a  b'", [['a  b']]],
  ['T6 double quotes keep blanks and are removed', '"a  b"', [['a  b']]],
  ['T7 quoted and unquoted parts next to each other join into one word', 'x\'a b\'y"c d"z', [['xa byc dz']]],
  ['T8 empty quotes of either kind make empty words', '\'\' ""', [['', '']]],
  ['T9 an empty quote joins with the text after it', "''x", [['x']]],
  ['T10 inside one kind of quote the other kind is ordinary', '"it\'s" \'say "hi"\'', [["it's", 'say "hi"']]],
  ['T11 an unterminated quote runs to the end of the line', "'abc  def", [['abc  def']]],
  ['T12 a semicolon inside quotes is ordinary', '"a;b" \'c;d\'', [['a;b', 'c;d']]],
  ['T13 a semicolon splits commands', 'cd /tmp; pwd', [['cd', '/tmp'], ['pwd']]],
  ['T14 a semicolon needs no blanks around it', 'a;b', [['a'], ['b']]],
  ['T15 a lone semicolon gives two empty commands', ';', [[], []]],
  ['T16 a trailing semicolon gives a last empty command', 'a;', [['a'], []]],
  ['T17 a leading double semicolon gives two empty commands first', ';;a', [[], [], ['a']]],
  ['T18 a closing quote followed by a semicolon ends the command', "a'b'; c", [['ab'], ['c']]],
  ['T19 a tab inside quotes is ordinary', "'a\tb'", [['a\tb']]],
  ['T20 every control byte from 1 to 32 is a blank and 33 is not', 'a\x01b\x1fc d!e', [['a', 'b', 'c', 'd!e']]],
  ['T21 bytes 128 to 255 are ordinary characters whatever the signedness of char', 'é x', [['é', 'x']]],
  ['T22 512 words in a 1023-byte line fill the word vector exactly', a512.join(' '), [a512]],
];
for (const [name, input, want] of ROWS) {
  gated(`AC2 ${name}`, needNative, () => assert.deepEqual(split(input).map((stage) => stage.words), want));
}

const PROWS = [
  ['P1 a pipe ends a stage with no blanks around it', 'a|b', [st(['a'], [], '|'), st(['b'])]],
  ['P2 a pipe after a command with arguments', 'echo hi | cat', [st(['echo', 'hi'], [], '|'), st(['cat'])]],
  ['P3 pipes and semicolons report their own separator', 'a | b ; c|d', [st(['a'], [], '|'), st(['b'], [], ';'), st(['c'], [], '|'), st(['d'])]],
  ['P4 a pipe inside quotes of either kind is ordinary', '"a|b" \'c|d\'', [st(['a|b', 'c|d'])]],
  ['P5 a lone pipe gives two empty stages', '|', [st([], [], '|'), st([])]],
  ['P6 two pipes in a row give an empty stage between', 'a||b', [st(['a'], [], '|'), st([], [], '|'), st(['b'])]],
  ['P7 a greater-than takes the next word as its target', 'echo x > /tmp/f', [st(['echo', 'x'], [['>', '/tmp/f']])]],
  ['P8 a less-than needs no blank before its target', 'cat</tmp/f', [st(['cat'], [['<', '/tmp/f']])]],
  ['P9 two adjacent greater-thans are one append', 'echo y >>f', [st(['echo', 'y'], [['>>', 'f']])]],
  ['P10 operators end the word before them and keep source order', 'a>b<c d', [st(['a', 'd'], [['>', 'b'], ['<', 'c']])]],
  ['P11 an append then a truncate are both kept in order', 'a >> b > c', [st(['a'], [['>>', 'b'], ['>', 'c']])]],
  ['P12 quoted operators are ordinary words', 'echo \'>\' "<" \'>>\' \'a|b<c\'', [st(['echo', '>', '<', '>>', 'a|b<c'])]],
  ['P13 a target is one word of quoted and unquoted parts', 'x>\'a b\'"c"d', [st(['x'], [['>', 'a bcd']])]],
  ['P14 a target missing at the end of the string is empty', 'echo >', [st(['echo'], [['>', '']])]],
  ['P15 a target missing before a semicolon is empty', 'cat < ;ls', [st(['cat'], [['<', '']], ';'), st(['ls'])]],
  ['P16 a redirection with no command has no words', '> f', [st([], [['>', 'f']])]],
  ['P17 a digit before a greater-than is an ordinary word and targets end at | and ;', 'a>f|b 2>g;c', [st(['a'], [['>', 'f']], '|'), st(['b', '2'], [['>', 'g']], ';'), st(['c'])]],
];
for (const [name, input, want] of PROWS) {
  gated(`0051 AC2 ${name}`, needNative, () => assert.deepEqual(split(input), want));
}

gated('0051 AC2 P18 1,023 less-thans fill the redirection vector exactly, each a pair with a target inside the string', needNative, () => {
  const [only, ...rest] = split('<'.repeat(1023));
  assert.deepEqual(rest, []);
  assert.deepEqual([only.words, only.sep, only.redirs.length], [[], '-', 1023]);
  assert.ok(only.redirs.every(([op]) => op === '<'));
  assert.equal(only.redirs[1022][1], '');
});

gated('AC3: userland/sh.c builds through tools/flatcc.sh with no warnings', needBuild, () => {
  const r = shElf();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

let shBin;
function shElf() {
  const out = join(fresh(), 'sh.elf');
  const r = spawnSync('sh', ['tools/flatcc.sh', '-Os', '-Wall', '-Wextra', '-o', out, 'userland/sh.c'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FLATCC_ELF: '1' } });
  if (r.status === 0) shBin = out;
  return r;
}
function runSh(stdin, cwd) {
  if (!shBin) {
    const r = shElf();
    assert.equal(r.status, 0, `sh.elf did not build:\n${r.stderr}`);
  }
  const before = process.umask(0o22);
  try {
    const r = spawnSync(QEMU, [shBin], { input: stdin, env: { T: 'v' }, encoding: 'utf8', timeout: 10000, cwd });
    return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
  } finally { process.umask(before); }
}

const SCRIPT_A = [
  'echo ok',
  "echo  a   'b  c' \"d'e\" ''x",
  'echo',
  'cd /tmp; pwd',
  'pwd;;cd;pwd',
  'cd /nonexistent-54',
  'nosuch arg',
  "sh -c 'echo \"$0|$1|$T\"' a 'b c'",
  "sh -c 'exit 3'",
  "sh -c 'kill -9 $$'",
  "sh -c 'exit 0'",
  'exit 5',
  'echo never',
];

gated('AC4: the shell prompts on stderr, runs the builtins and /bin commands, reports the status of a failed one, and exits with its own exit', needRun, () => {
  assert.deepEqual(runSh(`${SCRIPT_A.join('\n')}\n`), {
    status: 5,
    signal: null,
    stdout: "ok\na b  c d'e x\n\n/tmp\n/tmp\n/\na|b c|v\n",
    stderr: '# # # # # # /nonexistent-54: not found\n# nosuch: not found\n# # [exit 3]\n# [exit 9]\n# # ',
  });
});

gated('AC5: a line is cut at 1023 bytes into pieces, and at end of input a partial last line is dropped and the shell exits 0', needRun, () => {
  const stdin = `echo ${'x'.repeat(1017)}\necho ${'y'.repeat(1100)}\necho ok\necho partial`;
  assert.deepEqual(runSh(stdin), {
    status: 0,
    signal: null,
    stdout: `${'x'.repeat(1017)}\n${'y'.repeat(1018)}\nok\n`,
    stderr: `# # # ${'y'.repeat(82)}: not found\n# # `,
  });
});

const SCRIPT_C = [
  'echo hi | cat',
  'echo a  b|cat|cat',
  "echo b | sh -c 'read x; echo \"<$x>\"'",
  'echo x > f; cat < f',
  'echo y >> f; cat f',
  'echo z>f;cat<f',
  "echo '|' \"<\" '>>' 'a>b'",
  'cat < nosuch-56',
  'echo q > nodir/f',
  'echo a > e < nosuch-56; cat < f < nosuch-56; echo b',
  'cat < nosuch-56 | cat',
  'echo >',
  "sh -c 'exit 4' | cat",
  "echo z | sh -c 'exit 4'",
  'echo hi | nosuch',
  '> empty',
  'cat < f > g; cat g',
  'pwd > p',
  'nosuch | echo hi',
  'echo A > g2 | cat; cat g2',
  'echo hi | cat < f',
];

gated("0051 AC3 script C: pipes, redirections, failed redirections and the last stage's status give the expected output, files and modes", needRun, () => {
  const w = fresh();
  assert.deepEqual(runSh(`${SCRIPT_C.join('\n')}\n`, w), {
    status: 0,
    signal: null,
    stdout: 'hi\na b\n<b>\nx\nx\ny\nz\n| < >> a>b\nb\nz\nhi\nA\nz\n',
    stderr: '# # # # # # # # nosuch-56: not found\n# nodir/f: not found\n# nosuch-56: not found\nnosuch-56: not found\n'
      + '# nosuch-56: not found\n# : not found\n# # [exit 4]\n# nosuch: not found\n# # # # # # # ',
  });
  assert.deepEqual(readdirSync(w).sort(), ['e', 'empty', 'f', 'g', 'g2', 'p']);
  const text = (n) => readFileSync(join(w, n), 'utf8');
  assert.deepEqual([text('f'), text('g'), text('g2'), text('e'), text('empty'), text('p')], ['z\n', 'z\n', 'A\n', '', '', `${realpathSync(w)}\n`]);
  assert.equal(statSync(join(w, 'f')).mode & 0o777, 0o644);
});

// The stage after a failed redirection restores fd 0 itself, so only a failure in the last stage of a line, with fd 0 already
// moved by a redirection or by a pipe, shows whether the failed stage put it back: the shell reads the next line from fd 0.
gated('0051 AC3 a redirection that fails in the last stage of a line, after fd 0 was moved onto a file or a pipe, still leaves the next line to be read from the script', needRun, () => {
  const script = ['echo z > f', 'cat < f < nosuch-56', 'echo hi | cat < nosuch-56', 'echo after', ''];
  assert.deepEqual(runSh(script.join('\n'), fresh()), {
    status: 0,
    signal: null,
    stdout: 'after\n',
    stderr: '# # nosuch-56: not found\n# nosuch-56: not found\n# # ',
  });
});

const SCRIPT_D = [
  'echo x > f; cat < f | cat > g',
  "sh -c 'ls /proc/$PPID/fd' > p0",
  'ls /proc/self/fd',
  'ls /proc/self/fd | cat',
  'echo x | ls /proc/self/fd | cat',
  'ls /proc/self/fd > h; cat h',
  'echo a > e < nosuch-56; cat < nosuch-56 | cat; echo q > nodir/f',
  "sh -c 'ls /proc/$PPID/fd' > p1",
];

gated("0051 AC4 script D: a child inherits only 0, 1 and 2, and the shell's own fd table is the same before and after pipelines and failed redirections", needRun, () => {
  const w = fresh();
  assert.deepEqual(runSh(`${SCRIPT_D.join('\n')}\n`, w), {
    status: 0,
    signal: null,
    stdout: '0\n1\n2\n3\n'.repeat(4),
    stderr: '# # # # # # # nosuch-56: not found\nnosuch-56: not found\nnodir/f: not found\n# # ',
  });
  const text = (n) => readFileSync(join(w, n), 'utf8');
  assert.equal(text('g'), 'x\n');
  const p0 = text('p0');
  assert.ok(['0', '1', '2'].every((fd) => p0.split('\n').includes(fd)), `the shell's fd listing lacks 0, 1 or 2: ${JSON.stringify(p0)}`);
  assert.equal(text('p1'), p0);
});

gated('0051 AC5 script E: 200,000 bytes through a pipe, a reader that exits early and a slow first stage all end, and the shell waits for every stage', needRun, () => {
  const w = fresh();
  const big = Buffer.alloc(200000);
  for (let i = 0; i < big.length; i++) big[i] = (7 * i + 3) & 255;
  writeFileSync(join(w, 'big'), big);
  const script = ['cat big | cat > out', "cat big | sh -c 'exit 0'", "sh -c 'sleep 0.5; echo late > g' | sh -c 'exit 0'; cat g", 'echo done', ''];
  const r = runSh(script.join('\n'), w);
  assert.deepEqual([r.status, r.signal], [0, null], `the run did not end by itself; stderr:\n${r.stderr}`);
  assert.equal(r.stdout, 'late\ndone\n');
  assert.ok(readFileSync(join(w, 'out')).equals(big), 'out differs from big');
  assert.ok(!r.stderr.includes('[exit') && !r.stderr.includes('not found'), `stderr reports a status or a missing command:\n${r.stderr}`);
});
