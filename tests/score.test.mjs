import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SCORES, isInside, listScores, parseScoreOptions, readScores, recordSet, score } from '../scripts/score.mjs';
import { tempDir, write } from './helpers.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve) => {
    const probe = http.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

// A cart page. `old` is the system to replace, `new` the same behavior in
// other markup, `broken` a new system that adds up wrongly.
const SYSTEM = String.raw`
const http = require('node:http');
const [port, flavor = 'old'] = process.argv.slice(2);
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const qty = Number(url.searchParams.get('qty') ?? '1');
  const html = (status, body) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); };
  if (url.pathname !== '/cart.php') return html(404, '<html><title>Not found</title></html>');
  if (!(qty > 0)) return html(200, flavor === 'old' ? '<html><title>Cart</title><body><font color="red">Quantity must be 1 or more</font></body></html>' : '<!doctype html><title>Cart</title><p class="error">Quantity must be 1 or more</p>');
  const total = flavor === 'broken' ? qty * 100 : qty * 100 + (qty >= 10 ? 0 : 50);
  html(200, flavor === 'old'
    ? '<html><title>Cart</title><body><table><tr><td>Quantity</td><td>' + qty + '</td></tr><tr><td>Total</td><td>' + total + '</td></tr></table></body></html>'
    : '<!doctype html><title>Cart</title><dl><dt>Quantity</dt><dd>' + qty + '</dd><dt>Total</dt><dd>' + total + '</dd></dl>');
}).listen(Number(port), '127.0.0.1');
`;

const INPUTS = [
  { id: 'one', input: { path: '/cart.php', query: { qty: '1' } } },
  { id: 'free-shipping', input: { path: '/cart.php', query: { qty: '10' } } },
  { id: 'zero', input: { path: '/cart.php', query: { qty: '0' } } },
].map((c) => JSON.stringify(c)).join('\n');

async function started(dir, port, flavor = 'old') {
  const child = spawn(process.execPath, [path.join(dir, 'system.cjs'), String(port), flavor], { stdio: 'ignore' });
  for (let k = 0; k < 100; k += 1) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise((r) => { setTimeout(r, 50); }); }
  }
  return () => new Promise((resolve) => { child.once('exit', resolve); child.kill(); });
}

// A set beside the folder the new system is built in, recorded from the old system.
async function recordedSet() {
  const root = tempDir();
  const work = path.join(root, 'work');
  const set = path.join(root, 'evaluation');
  write(work, 'system.cjs', SYSTEM);
  write(set, 'inputs/cart.jsonl', `${INPUTS}\n`);
  const port = await freePort();
  const stop = await started(work, port);
  try {
    const r = await recordSet({ set, http: ['--base', `http://127.0.0.1:${port}`] });
    assert.deepEqual([r.ok, r.problems, r.notes], [true, [], []]);
    assert.match(r.recorded.join(), /recorded 3 cases from http:\/\/127\.0\.0\.1:\d+ to cases\/cart\.jsonl/);
  } finally { await stop(); }
  return { root, work, set };
}

test('the options are checked before anything runs', () => {
  assert.equal(parseScoreOptions(['--driver', 'node run.js'], 'run').problem, 'no --set folder');
  assert.match(parseScoreOptions(['--set', 'e'], 'run').problem, /run needs --driver/);
  assert.match(parseScoreOptions(['--set', 'e', '--driver', 'a; b'], 'run').problem, /the driver "a; b" chains commands/);
  assert.match(parseScoreOptions(['--set', 'e', '--driver', 'spec-relay-http --start x'], 'run').problem, /spec-relay-http: no --base URL/);
  assert.match(parseScoreOptions(['--set', 'e', '--driver', 'node run.js', '--label', 'a\nb'], 'run').problem, /--label is one line/);
  assert.match(parseScoreOptions(['--set', 'e', '--driver', 'node run.js', '--timeout-minutes', 'soon'], 'run').problem, /--timeout-minutes soon is not a number of minutes/);
  assert.match(parseScoreOptions(['--set', 'e', '--driver', 'node run.js', '--cases', 'x'], 'run').problem, /unknown or incomplete option --cases/);
  assert.match(parseScoreOptions(['--set', 'e'], 'record').problem, /no --base URL/);
  assert.match(parseScoreOptions(['--set', 'e', '--base', 'http://example.com'], 'record').problem, /example\.com/);
  assert.deepEqual(parseScoreOptions(['--set', 'e', '--base', 'http://example.com', '--allow-host', 'example.com', '--charset', 'shift_jis'], 'record'), { http: ['--base', 'http://example.com', '--allow-host', 'example.com', '--charset', 'shift_jis'], set: 'e' });
  assert.deepEqual(parseScoreOptions(['--set', 'e', '--driver', 'node run.js', '--label', 'kit 0.33.0', '--note', '2 h'], 'run'), { http: [], set: 'e', driver: 'node run.js', label: 'kit 0.33.0', note: '2 h' });
  assert.equal(isInside('/a/b/c', '/a/b'), true);
  assert.equal(isInside('/a/b', '/a/b'), true);
  assert.equal(isInside('/a/bc', '/a/b'), false);
  assert.equal(isInside('/a', '/a/b'), false);
  assert.equal(isInside('/a/b/..x', '/a/b'), true);
});

test('a set recorded from the old system scores a new system from outside, and keeps every run', async () => {
  const { work, set } = await recordedSet();
  const cases = fs.readFileSync(path.join(set, 'cases/cart.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(cases.map((c) => c.expected.text), [['Quantity', '1', 'Total', '150'], ['Quantity', '10', 'Total', '1000'], ['Quantity must be 1 or more']]);
  const port = await freePort();
  const driver = (flavor) => `spec-relay-http --base http://127.0.0.1:${port} --start 'node system.cjs ${port} ${flavor}'`;

  // Other markup, the same answers: every case matches.
  let r = await score({ set, driver: driver('new'), cwd: work, label: 'kit', note: '2 h, 300 credits', now: new Date('2026-11-30T01:02:03Z') });
  assert.deepEqual([r.ok, r.exitCode], [true, 0], r.text);
  assert.equal(r.text, 'score: 3 of 3 cases match (100%), label "kit"');

  // A new system that drops the shipping fee: the cases that differ come back with their requests, nothing else of the set.
  r = await score({ set, driver: driver('broken'), cwd: work, label: 'thin', now: new Date('2026-11-30T02:00:00Z') });
  assert.deepEqual([r.ok, r.exitCode], [false, 1]);
  assert.match(r.text, /^score: 2 of 3 cases match \(66\.6%\), label "thin"\ncase one \(cases\/cart\.jsonl:1\):\n {2}request: \{"path":"\/cart\.php","query":\{"qty":"1"\}\}\n {2}\$\.text\[3\]: the old system gave "150", the new one "100"$/);
  assert.doesNotMatch(r.text, /free-shipping|zero/);
  // Where the set is stays with the person: the output names the case file inside the set only.
  assert.doesNotMatch(r.text, /evaluation/);

  const { entries, unread } = readScores(set);
  assert.equal(unread, 0);
  assert.deepEqual(entries.map((e) => [e.at, e.label, e.note, e.count, e.passed, e.differ, e.failed, e.problems, e.inside]), [
    ['2026-11-30T01:02:03.000Z', 'kit', '2 h, 300 credits', 3, 3, 0, [], 0, undefined],
    ['2026-11-30T02:00:00.000Z', 'thin', undefined, 3, 2, 1, ['one'], 0, undefined],
  ]);
  assert.match(entries[0].set, /^[0-9a-f]{64}$/);
  assert.equal(entries[0].set, entries[1].set);
  assert.equal(entries[0].kit, JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version);
  assert.equal(entries[1].driver, driver('broken'));

  let listed = listScores(set).split('\n');
  assert.equal(listed.length, 3);
  assert.match(listed[0], /^when\s+label\s+score\s+%\s+set\s+notes$/);
  assert.match(listed[1], /^\d{4}-\d\d-\d\d \d\d:\d\d\s+kit\s+3\/3\s+100%\s+[0-9a-f]{8}\s+2 h, 300 credits$/);
  assert.match(listed[2], /^\d{4}-\d\d-\d\d \d\d:\d\d\s+thin\s+2\/3\s+66\.6%\s+[0-9a-f]{8}$/);

  // The set changes (a rule loosens it): the earlier runs answered another question.
  write(set, 'cases/rules.json', '{"ignore": ["$.text[3]"]}');
  r = await score({ set, driver: driver('broken'), cwd: work });
  assert.equal(r.text, 'score: 3 of 3 cases match (100%)\nrules: ignore $.text[3]');
  fs.appendFileSync(path.join(set, SCORES), 'not json\n[1]\n');
  listed = listScores(set).split('\n');
  assert.match(listed[1], /kit\s+3\/3\s+100%\s+[0-9a-f]{8}\*\s+2 h, 300 credits$/);
  assert.match(listed[3], /\(no label\)\s+3\/3\s+100%\s+[0-9a-f]{8}\s+loosened: ignore \$\.text\[3\]$/);
  assert.deepEqual(listed.slice(4), ['* scored on other cases than the set holds now: do not compare it with the others', `2 lines of ${SCORES} could not be read`]);
});

test('a set inside the work folder is scored with a warning, and a run that could not start counts no case', async () => {
  const { work, set } = await recordedSet();
  fs.cpSync(set, path.join(work, 'evaluation'), { recursive: true });
  const port = await freePort();
  let r = await score({ set: 'evaluation', driver: `spec-relay-http --base http://127.0.0.1:${port} --start 'node system.cjs ${port} new'`, cwd: work });
  assert.equal(r.exitCode, 0);
  assert.match(r.text, /^score: 3 of 3 cases match \(100%\)\nwarning: the set is inside .+, where the new system is built: whoever builds it can read the requests and the expected answers\. Keep the set in a folder outside it$/);
  assert.equal(readScores(path.join(work, 'evaluation')).entries[0].inside, true);

  // The new system never starts: nothing matched, and the run is kept as such.
  write(work, 'dies.cjs', 'console.error("cannot bind"); process.exit(3);\n');
  r = await score({ set, driver: `spec-relay-http --base http://127.0.0.1:${port} --start 'node dies.cjs'`, cwd: work, label: 'dead' });
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /^score: 0 of 3 cases match \(0%\), label "dead"\nproblem: .*the --start command ended before/);
  assert.match(r.text, /cannot bind/);
  assert.deepEqual(readScores(set).entries.map((e) => [e.label, e.passed, e.count, e.problems]), [['dead', 0, 3, 1]]);
  assert.match(listScores(set), /dead\s+0\/3\s+0%\s+[0-9a-f]{8}\s+1 problems$/);
});

test('a set without cases scores nothing and keeps no run', async () => {
  const root = tempDir();
  write(root, 'evaluation/inputs/cart.jsonl', `${INPUTS}\n`);
  const r = await score({ set: 'evaluation', driver: 'node run.js', cwd: root });
  assert.deepEqual([r.ok, r.exitCode, r.entry], [false, 1, null]);
  assert.match(r.text, /^score: nothing to score in evaluation\/cases\nproblem: the cases folder .+ does not exist\nThe cases are what the old system answered: record them first /);
  assert.equal(fs.existsSync(path.join(root, 'evaluation', SCORES)), false);
  assert.equal(listScores('evaluation', { cwd: root }), `score: no runs yet in evaluation/${SCORES}`);
  write(root, `evaluation/${SCORES}`, '{"count":3}{"count":3}\n');
  assert.equal(listScores('evaluation', { cwd: root }), `score: no runs yet in evaluation/${SCORES} (1 lines of it could not be read)`);
});

test('a set that cannot be read whole is not scored, and a long request comes back whole', async () => {
  const root = tempDir();
  const long = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`ctl00$Main$field${i}`, 'x'.repeat(20)]));
  write(root, 'evaluation/cases/a.jsonl', `${JSON.stringify({ id: 'sign-in', input: { path: '/login', form: long }, expected: { status: 302 } })}\n`);
  write(root, 'work/echo.cjs', "let text = ''; process.stdin.on('data', (c) => { text += c; }).on('end', () => { for (const line of text.trim().split('\\n')) console.log(JSON.stringify({ id: JSON.parse(line).id, output: { status: 200 } })); });\n");
  const work = path.join(root, 'work');
  let r = await score({ set: '../evaluation', driver: 'node echo.cjs', cwd: work });
  assert.equal(r.exitCode, 1);
  assert.ok(r.text.includes(`  request: ${JSON.stringify({ path: '/login', form: long })}\n`), r.text);
  assert.match(r.text, /^score: 0 of 1 cases match \(0%\)\ncase sign-in \(cases\/a\.jsonl:1\):/);
  assert.equal(readScores(path.join(root, 'evaluation')).entries.length, 1);

  // The same id in a second file: compare could not tell the cases apart, so nothing runs and no run is kept.
  write(root, 'evaluation/cases/b.jsonl', '{"id":"sign-in","input":{"path":"/login"},"expected":{"status":302}}\n');
  let ran = false;
  r = await score({ set: '../evaluation', driver: 'node echo.cjs', cwd: work, compareWith: async () => { ran = true; return {}; } });
  assert.deepEqual([r.ok, r.exitCode, r.entry, ran], [false, 1, null, false]);
  assert.equal(r.text, 'score: the set cannot be read, so nothing was scored\nproblem: cases/b.jsonl:1: case sign-in is also at cases/a.jsonl:1');
  assert.equal(readScores(path.join(root, 'evaluation')).entries.length, 1);
});

test('recording stops at the first file that fails, and names the cases it did not make', async () => {
  const root = tempDir();
  const set = path.join(root, 'evaluation');
  write(root, 'system.cjs', SYSTEM);
  assert.match((await recordSet({ set, http: ['--base', 'http://127.0.0.1:1'] })).problems.join(), /no \*\.jsonl files in .*inputs: write the requests there first/);
  write(set, 'inputs/a-cart.jsonl', `${INPUTS}\n`);
  write(set, 'inputs/b-admin.jsonl', '{"id":"sign-in","input":{"path":"/cart.php","form":{"pass":"{{env:SR_SCORE_NO_SUCH_VARIABLE}}"}}}\n');
  write(set, 'inputs/c-later.jsonl', '{"id":"later-one","input":{"path":"/cart.php"}}\n');
  write(set, 'cases/production.jsonl', '{"id":"p1","input":1,"expected":1}\n');
  // An id is one request of the whole set: found before anything is sent (nothing listens on port 1).
  write(set, 'inputs/d-dup.jsonl', '{"id":"zero","input":{"path":"/cart.php"}}\n');
  const dup = await recordSet({ set, http: ['--base', 'http://127.0.0.1:1'] });
  assert.deepEqual([dup.ok, dup.recorded], [false, []]);
  assert.deepEqual(dup.problems, ['the id zero is in inputs/a-cart.jsonl and in inputs/d-dup.jsonl: an id names one request of the whole set (write d-dup-zero, for example)', 'no request was sent']);
  fs.rmSync(path.join(set, 'inputs/d-dup.jsonl'));
  const port = await freePort();
  const stop = await started(root, port);
  try {
    let r = await recordSet({ set, http: ['--base', `http://127.0.0.1:${port}`] }, { env: {} });
    assert.equal(r.ok, false);
    assert.equal(r.recorded.length, 1);
    assert.match(r.problems.join('\n'), /SR_SCORE_NO_SUCH_VARIABLE is not set[^]*inputs\/b-admin\.jsonl was not recorded \(0 of its requests were answered\); not tried after it: c-later\.jsonl\. Put the old system's database back/);
    assert.deepEqual(fs.readdirSync(path.join(set, 'cases')).sort(), ['a-cart.jsonl', 'production.jsonl']);
    fs.rmSync(path.join(set, 'inputs/b-admin.jsonl'));
    r = await recordSet({ set: 'evaluation', http: ['--base', `http://127.0.0.1:${port}`] }, { cwd: root });
    assert.equal(r.ok, true);
    assert.equal(r.recorded.length, 2);
    assert.deepEqual(r.notes, ['cases/production.jsonl has no inputs file: it was left as it is']);
  } finally { await stop(); }
});

test('the CLI records, scores and lists, and exits 2 on bad usage', async () => {
  const { root, work, set } = await recordedSet();
  const cli = (args, cwd = root) => spawnSync(process.execPath, [path.join(KIT, 'scripts/score.mjs'), ...args], { cwd, encoding: 'utf8' });
  assert.equal(cli([]).status, 2);
  assert.equal(cli(['run', '--set', 'evaluation']).status, 2);
  assert.match(cli(['list', '--set', 'none']).stderr, /the set folder none does not exist/);
  assert.match(cli(['run', '--set', 'evaluation', '--driver', 'node run.js', '--cwd', 'none']).stderr, /the --cwd folder none does not exist/);
  assert.match(cli(['list', '--set', 'evaluation']).stdout, /no runs yet/);
  const port = await freePort();
  const ran = cli(['run', '--set', '../evaluation', '--driver', `spec-relay-http --base http://127.0.0.1:${port} --start 'node system.cjs ${port} broken'`, '--label', 'thin'], work);
  assert.equal(ran.status, 1, ran.stderr);
  assert.match(ran.stdout, /^score: 2 of 3 cases match \(66\.6%\), label "thin"\ncase one /);
  // A driver in the target language takes the same cases on stdin.
  write(work, 'echo.cjs', "let text = ''; process.stdin.on('data', (c) => { text += c; }).on('end', () => { for (const line of text.trim().split('\\n')) { const c = JSON.parse(line); console.log(JSON.stringify({ id: c.id, output: { status: 200 } })); } });\n");
  const other = cli(['run', '--set', set, '--driver', 'node echo.cjs', '--cwd', work]);
  assert.equal(other.status, 1);
  assert.match(other.stdout, /^score: 0 of 3 cases match \(0%\)\ncase one /);
  const listed = cli(['list', '--set', 'evaluation']);
  assert.equal(listed.status, 0);
  assert.match(listed.stdout, /thin\s+2\/3\s+66\.6%/);
});

test('scoring loads neither the gates nor OpenSpec', () => {
  // The measure must stay usable for a result this kit's workflow did not make.
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = fs.readFileSync(path.join(KIT, 'scripts', file), 'utf8');
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*)['"]\.\/([\w-]+\.mjs)['"]/g)) visit(m[1]);
  };
  visit('score.mjs');
  assert.deepEqual([...seen].sort(), ['compare.mjs', 'http.mjs', 'run.mjs', 'score.mjs']);
});
