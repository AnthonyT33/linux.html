// Offline structural checks for .github/workflows/test.yml.
//
// The workflow can only be run on GitHub, so this file reads it with a small
// YAML-subset reader and applies one rule per property that matters (T trigger,
// B image build, K riscv-tests cache, R reference-image cache, M test step, O order,
// P pinning, S secrets, W token, G no commits, L timeout). Each rule is proved to bite by the table test below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORKFLOW = fileURLToPath(new URL('../.github/workflows/test.yml', import.meta.url));

// Reader for the YAML subset the workflow is limited to: block mappings and
// sequences (including "- key: v" items), flow sequences of scalars, plain,
// single- and double-quoted scalars, "|" literal blocks, comments and CRLF.
// Every scalar is a string and an empty value is null.
function parse(text) {
  const rows = text.split(/\r?\n/);
  let i = 0;
  const indentOf = (s) => s.length - s.trimStart().length;
  const isDash = (s) => /^\s*-(\s|$)/.test(s);
  const skip = () => { while (i < rows.length && /^\s*(#.*)?$/.test(rows[i])) i++; };

  function scalar(v) {
    v = v.trim();
    if (/^[&*{>]/.test(v)) throw new Error(`unsupported YAML: ${v}`);
    if (v[0] === "'" || v[0] === '"') return v.slice(1, v.indexOf(v[0], 1));
    v = v.replace(/(^|\s)#.*$/, '').trim();
    if (v[0] === '[') {
      const inner = v.slice(1, v.lastIndexOf(']')).trim();
      return inner ? inner.split(',').map(scalar) : [];
    }
    return v === '' ? null : v;
  }

  function literal(ind) {
    const lines = [];
    let width = -1;
    while (i < rows.length && (rows[i].trim() === '' || indentOf(rows[i]) > ind)) {
      if (width < 0 && rows[i].trim() !== '') width = indentOf(rows[i]);
      lines.push(rows[i].trim() === '' ? '' : rows[i].slice(width));
      i++;
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n') + '\n';
  }

  function value(rest, ind) {
    if (rest !== undefined && !rest.startsWith('#')) {
      return /^\|\s*(#.*)?$/.test(rest) ? literal(ind) : scalar(rest);
    }
    skip();
    const next = rows[i];
    if (next !== undefined && (indentOf(next) > ind || (indentOf(next) === ind && isDash(next)))) {
      return block();
    }
    return null;
  }

  function map(ind) {
    const o = {};
    for (skip(); i < rows.length && indentOf(rows[i]) === ind && !isDash(rows[i]); skip()) {
      const m = /^\s*([\w.-]+):(?:\s+(.*))?$/.exec(rows[i]);
      if (!m) throw new Error(`unsupported YAML row: ${rows[i]}`);
      i++;
      o[m[1]] = value(m[2], ind);
    }
    return o;
  }

  function seq(ind) {
    const a = [];
    for (skip(); i < rows.length && indentOf(rows[i]) === ind && isDash(rows[i]); skip()) {
      const body = rows[i].replace(/^\s*-\s*/, '');
      if (/^[\w.-]+:(\s|$)/.test(body)) {
        rows[i] = rows[i].replace('-', ' ');
        a.push(map(indentOf(rows[i])));
      } else {
        i++;
        a.push(scalar(body));
      }
    }
    return a;
  }

  function block() {
    skip();
    return isDash(rows[i]) ? seq(indentOf(rows[i])) : map(indentOf(rows[i]));
  }

  skip();
  const doc = i < rows.length ? block() : null;
  skip();
  if (i < rows.length) throw new Error(`unsupported YAML row: ${rows[i]}`);
  return doc;
}

const walk = (node, fn) => {
  if (Array.isArray(node)) node.forEach((n) => walk(n, fn));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) { fn(k, v); walk(v, fn); }
  }
};
const collect = (doc, key) => {
  const out = [];
  walk(doc, (k, v) => { if (k === key) out.push(v); });
  return out;
};

// Returns the sorted ids of the rules the workflow fails; [] means all pass.
function check(doc, text) {
  const failed = new Set();
  const jobs = Object.values(doc.jobs ?? {});
  const isTest = (s) => typeof s?.run === 'string' && /(^|[\s;&])make test($|[\s;&])/.test(s.run);
  const job = jobs.find((j) => (j.steps ?? []).some(isTest)) ?? jobs[0] ?? {};
  const steps = job.steps ?? [];
  const uses = (p) => steps.filter((s) => typeof s.uses === 'string' && s.uses.startsWith(p));
  const testStep = steps.find(isTest);

  const on = doc.on;
  const triggers = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {});
  const filters = ['branches', 'branches-ignore', 'tags', 'tags-ignore', 'paths', 'paths-ignore'];
  const pushFiltered = on && typeof on === 'object' && !Array.isArray(on) &&
    on.push && filters.some((f) => f in on.push);
  if (!triggers.includes('push') || !triggers.includes('pull_request') || pushFiltered ||
      triggers.includes('pull_request_target') || triggers.includes('workflow_run')) failed.add('T');

  const build = uses('docker/build-push-action@').some((s) => {
    const w = s.with ?? {};
    return w.context === '.' && w.load === 'true' && String(w.tags ?? '').includes('linuxhtml-tools') &&
      w.push !== 'true' && String(w['cache-from'] ?? '').includes('type=gha') &&
      String(w['cache-to'] ?? '').includes('type=gha');
  });
  if (!uses('docker/setup-buildx-action@').length || !build) failed.add('B');

  const cacheOk = uses('actions/cache@').some((s) => {
    const w = s.with ?? {};
    const paths = String(w.path ?? '').split('\n').map((p) => p.trim());
    const key = String(w.key ?? '');
    return (paths.includes('build/riscv-tests') || paths.includes('build/riscv-tests/')) &&
      key.includes('hashFiles(') && key.includes('tools/riscv-tests/SHA256SUMS');
  });
  if (!cacheOk) failed.add('K');

  const refCacheOk = uses('actions/cache@').some((s) => {
    const w = s.with ?? {};
    const paths = String(w.path ?? '').split('\n').map((p) => p.trim());
    const key = String(w.key ?? '');
    return (paths.includes('build/ref') || paths.includes('build/ref/')) &&
      key.includes('hashFiles(') && key.includes('tools/ref/SHA256SUMS');
  });
  if (!refCacheOk) failed.add('R');

  let hasCoe = false;
  walk(doc, (k) => { if (k === 'continue-on-error') hasCoe = true; });
  if (!testStep || /\|\||set \+e/.test(testStep.run) || hasCoe) failed.add('M');

  const at = (p) => steps.findIndex((s) => typeof s.uses === 'string' && s.uses.startsWith(p));
  const pos = {
    checkout: at('actions/checkout@'), buildx: at('docker/setup-buildx-action@'),
    build: at('docker/build-push-action@'), test: steps.indexOf(testStep),
  };
  const before = [['checkout', 'buildx'], ['buildx', 'build'], ['build', 'test']];
  const caches = steps.flatMap((s, i) => (typeof s.uses === 'string' && s.uses.startsWith('actions/cache@') ? [i] : []));
  if (before.some(([a, b]) => pos[a] >= 0 && pos[b] >= 0 && pos[a] > pos[b]) ||
      caches.some((c) => (pos.checkout >= 0 && pos.checkout > c) || (pos.test >= 0 && c > pos.test))) failed.add('O');

  const pin = /^[\w.-]+\/[\w./-]+@([0-9a-f]{40}|v\d+\.\d+\.\d+)$/;
  if (collect(doc, 'uses').some((u) => typeof u !== 'string' || !pin.test(u)) ||
      collect(doc, 'runs-on').some((r) => typeof r !== 'string' || r.endsWith('-latest'))) failed.add('P');

  if (/secrets\.|secrets\[/.test(text)) failed.add('S');

  const checkout = uses('actions/checkout@')[0];
  if (JSON.stringify(doc.permissions) !== JSON.stringify({ contents: 'read' }) ||
      checkout?.with?.['persist-credentials'] !== 'false') failed.add('W');

  if (collect(doc, 'run').some((r) => /git commit|git push/.test(String(r)))) failed.add('G');

  if (!/^\d+$/.test(String(job['timeout-minutes'] ?? ''))) failed.add('L');

  return [...failed].sort();
}

const hex = (c) => c.repeat(40);
const STEP = {
  checkout: `      - uses: actions/checkout@${hex('a')} # v4.2.2
        with:
          persist-credentials: false
`,
  cache: `      - uses: actions/cache@${hex('b')} # v4.2.0
        with:
          path: build/riscv-tests
          key: riscv-tests-\${{ hashFiles('tools/riscv-tests/SHA256SUMS') }}
`,
  refcache: `      - uses: actions/cache@${hex('b')} # v4.2.0
        with:
          path: build/ref
          key: ref-\${{ hashFiles('tools/ref/SHA256SUMS') }}
`,
  buildx: `      - uses: docker/setup-buildx-action@${hex('c')} # v3.8.0
`,
  build: `      - uses: docker/build-push-action@${hex('d')} # v6.13.0
        with:
          context: .
          load: true
          tags: linuxhtml-tools
          cache-from: type=gha
          cache-to: type=gha,mode=max
`,
  test: `      - run: docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools make test
`,
};
const ORDER = ['checkout', 'cache', 'refcache', 'buildx', 'build', 'test'];
const workflow = (order = ORDER) => `# subset: block maps and lists, plain and quoted scalars, | blocks
name: test
on:
  push:
  pull_request:
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-24.04
    timeout-minutes: 180
    steps:
${order.map((k) => STEP[k]).join('')}`;

const GOOD = workflow();

function edit(from, to) {
  assert.ok(GOOD.includes(from), `fixture lacks ${JSON.stringify(from)}`);
  return GOOD.replace(from, to);
}
const without = (from) => edit(from, '');
const keyLine = (prefix) => new RegExp(`key: ${prefix}-.*\\n`).exec(GOOD)[0];

test('the YAML-subset reader turns every supported construct into the expected object', () => {
  const text = [
    '# header comment',
    'name: demo\r',
    'on: [push, pull_request]',
    "q: '#'",
    'd: "a # b"',
    "qc: 'kept' # dropped",
    'n:',
    'tag: x/y@0123 # v1.2.3',
    'perms:',
    '  contents: read',
    '  # comment between keys',
    '  more: yes',
    'list:',
    '  - plain',
    "  - 'quoted # kept'",
    '  - name: first',
    '    run: |',
    '      echo one',
    '      # not a comment',
    '',
    '      echo two',
    '    env:',
    '      A: b',
    '  - second',
    'same:',
    '- a',
    '- b',
    'last: end',
    '',
  ].join('\n');
  assert.deepStrictEqual(parse(text), {
    name: 'demo',
    on: ['push', 'pull_request'],
    q: '#',
    d: 'a # b',
    qc: 'kept',
    n: null,
    tag: 'x/y@0123',
    perms: { contents: 'read', more: 'yes' },
    list: [
      'plain',
      'quoted # kept',
      { name: 'first', run: 'echo one\n# not a comment\n\necho two\n', env: { A: 'b' } },
      'second',
    ],
    same: ['a', 'b'],
    last: 'end',
  });
  assert.throws(() => parse('anchor: &a x\n'));
});

test('the GOOD fixture passes every rule', () => {
  assert.deepStrictEqual(check(parse(GOOD), GOOD), []);
});

test('the real workflow .github/workflows/test.yml passes every rule', () => {
  assert.ok(existsSync(WORKFLOW), 'missing .github/workflows/test.yml');
  const text = readFileSync(WORKFLOW, 'utf8');
  assert.deepStrictEqual(check(parse(text), text), [], 'failed rule ids');
});

const ROWS = {
  T1: edit('on:\n  push:\n  pull_request:\n', 'on: [push]\n'),
  T2: edit('  push:\n', '  push:\n    branches: [main]\n'),
  T3: edit('  pull_request:\n', '  pull_request:\n  pull_request_target:\n'),
  B1: without('          cache-to: type=gha,mode=max\n'),
  B2: without('          load: true\n'),
  B3: without('          context: .\n'),
  B4: without(STEP.buildx),
  B5: edit('tags: linuxhtml-tools', 'tags: foo'),
  K1: edit('path: build/riscv-tests', 'path: build'),
  K2: edit(/key: .*\n/.exec(GOOD)[0], 'key: rvt\n'),
  R1: edit('path: build/ref', 'path: build'),
  R2: edit("hashFiles('tools/ref/SHA256SUMS')", "hashFiles('tools/riscv-tests/SHA256SUMS')"),
  R3: edit("key: ref-${{ hashFiles('tools/ref/SHA256SUMS') }}", 'key: ref-tools/ref/SHA256SUMS'),
  R4: GOOD.replace(keyLine('riscv-tests'), () => '\0').replace(keyLine('ref'), () => keyLine('riscv-tests')).replace('\0', () => keyLine('ref')),
  M1: edit('make test\n', 'make test || true\n'),
  M2: GOOD + '        continue-on-error: true\n',
  M3: edit('make test\n', 'make tests\n'),
  O1: workflow(['checkout', 'cache', 'refcache', 'buildx', 'test', 'build']),
  O2: workflow(['cache', 'checkout', 'refcache', 'buildx', 'build', 'test']),
  O3: workflow(['checkout', 'cache', 'buildx', 'build', 'test', 'refcache']),
  P1: edit(`actions/checkout@${hex('a')} # v4.2.2`, 'actions/checkout@v4'),
  P2: edit(`actions/cache@${hex('b')} # v4.2.0`, 'actions/cache@main'),
  P3: edit('runs-on: ubuntu-24.04', 'runs-on: ubuntu-latest'),
  S1: GOOD + '        env:\n          X: ${{ secrets.X }}\n',
  W1: edit('contents: read', 'contents: write'),
  W2: without('        with:\n          persist-credentials: false\n'),
  G1: GOOD + '      - run: git commit -am x && git push\n',
  L1: without('    timeout-minutes: 180\n'),
};

// Swapping the two keys breaks both caches at once, so R4 is the one row that expects two ids.
const EXPECTED = { R4: ['K', 'R'] };

for (const [id, text] of Object.entries(ROWS)) {
  test(`rule ${id} alone fails when the workflow is edited to break it`, () => {
    assert.deepStrictEqual(check(parse(text), text), EXPECTED[id] ?? [id[0]]);
  });
}
