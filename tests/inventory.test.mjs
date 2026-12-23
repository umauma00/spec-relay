import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { init, finish, status, approvalState } from '../scripts/bdd.mjs';
import { recordState, recordSeal, sealRecord, sha, testsLock } from '../scripts/bdd-model.mjs';
import { KIT_ROOT } from '../scripts/config.mjs';
import { initInventory, scan, analysisSummary, analysisConfigDigest } from '../scripts/inventory/index.mjs';
import { copyTree, tempDir, write } from './helpers.mjs';

const local = 'migration/.local/analysis';
const config = 'migration/analysis/config.json';
const manifest = 'migration/analysis/manifest.json';
const wasm = 'node_modules/@vscode/tree-sitter-wasm';
// Root devDependency locally; the CI inventory job installs templates/analysis.
const installed = [path.join(KIT_ROOT, wasm), path.join(KIT_ROOT, 'templates/analysis', wasm)]
  .find((dir) => fs.existsSync(dir)) ?? path.join(KIT_ROOT, wasm);
if (process.env.SPEC_RELAY_REQUIRE_INVENTORY === '1' && !fs.existsSync(installed)) {
  throw new Error('SPEC_RELAY_REQUIRE_INVENTORY=1 but @vscode/tree-sitter-wasm is not installed');
}
const needsGrammar = { skip: fs.existsSync(installed) ? false : 'Missing @vscode/tree-sitter-wasm 0.3.1' };
const json = (root, file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const change = (root, values) => write(root, config, JSON.stringify({ ...json(root, config), ...values }));
const cli = (root, ...args) => spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts/bdd.mjs'), '--root', root, ...args], { encoding: 'utf8' });
const run = (root) => cli(root, 'inventory', 'scan', '--json');

function repo(fixture) {
  const root = tempDir('旧 コード ');
  if (fixture) copyTree(path.join(KIT_ROOT, 'tests/fixtures', fixture), root);
  initInventory(root);
  const target = path.join(root, local, wasm);
  copyTree(installed, target);
  // Fail here, not inside scan(), if the test copy itself is incomplete.
  const pkg = path.join(target, 'package.json');
  assert.equal(fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg, 'utf8')).version, '0.3.1',
    `copyTree failed from ${installed} to ${target}`);
  for (const file of ['tree-sitter.js', 'tree-sitter.wasm']) {
    assert.ok(fs.existsSync(path.join(target, 'wasm', file)), `missing copied wasm/${file} in ${target}`);
  }
  return root;
}

test('optional analysis, no automatic install, init preserves existing settings and packages', () => {
  const root = tempDir();
  assert.equal(cli(root, 'status', '--json').status, 0);
  assert.equal(status(root).analysis, undefined);
  write(root, 'migration/kit.json', JSON.stringify({ sourceLanguage: 'PHP 5.6' }));
  write(root, 'migration/.gitignore', 'private/\n.local/');
  init(root);
  assert.match(cli(root, 'inventory', 'init').stdout, /npm.cmd ci/);
  assert.deepEqual(json(root, config).requiredExtensions, ['.php']);
  assert.equal(status(root).analysis.state, 'missing');
  assert.equal(run(root).status, 2);
  assert.match(run(root).stdout, /npm.cmd ci/);
  assert.equal(cli(root, 'inventory', 'check', 'ORD').status, 2);
  change(root, { mode: 'required' });
  for (const file of ['package.json', 'package-lock.json']) write(root, `${local}/${file}`, '{}');
  assert.match(cli(root, 'inventory', 'init').stdout, /Move it aside/);
  assert.equal(json(root, config).mode, 'required');
  for (const file of ['package.json', 'package-lock.json']) assert.deepEqual(json(root, `${local}/${file}`), {});
  const lines = fs.readFileSync(path.join(root, 'migration/.gitignore'), 'utf8').trim().split(/\r?\n/);
  for (const line of ['private/', '.local/', '.work/']) assert.equal(lines.filter((s) => s === line).length, 1);
});

test('nine files, eight languages and TSX, guards, aliases and safe outputs', needsGrammar, async () => {
  const root = repo('inventory');
  const first = await scan(root);
  const second = await scan(root);
  assert.deepEqual(first, second);
  assert.equal(first.code, 0);
  assert.equal(first.counts.analyzed, 9);
  const expected = {
    cs: [['if_statement', 'conditional_expression'], ['db?.SaveChangesAsync']],
    java: [['if_statement', 'ternary_expression'], ['repository.save', 'cache.save', 'Files.writeString']],
    go: [['if_statement', 'for_clause'], ['http.Post']],
    js: [['ternary_expression', 'switch_case', 'switch_default'], ['fetch', 'fetch']],
    php: [['if_statement', 'else_if_clause', 'conditional_expression'], ['mail', 'file_get_contents']],
    py: [['if_statement', 'elif_clause', 'conditional_expression'], ['requests.post']],
    rb: [['if_modifier', 'unless', 'conditional'], ['send_mail', 'File.write']],
    ts: [['if_statement'], ['fetch']],
    tsx: [['ternary_expression'], ['fetch']],
  };
  const items = (ext) => first.candidates.filter((c) => c.path.endsWith(`.${ext}`));
  for (const [ext, [conditions, effects]] of Object.entries(expected)) {
    assert.deepEqual(items(ext).filter((c) => c.kind === 'condition').map((c) => c.syntax), conditions, ext);
    assert.deepEqual(items(ext).filter((c) => c.kind === 'effect').map((c) => c.callee), effects, ext);
    const codes = first.diagnostics.filter((d) => d.path?.endsWith(`.${ext}`)).map((d) => d.code);
    assert.deepEqual(codes, ['js', 'ts'].includes(ext) ? ['alias-not-resolved'] : [], ext);
  }
  const [, save, cache] = items('java');
  assert.equal(save.category, 'db.write');
  assert.equal(cache.basis, 'ambiguous-name');
  assert.equal(cache.confidence, 'low');
  assert.notEqual(cache.category, 'db.write');
  const [active, ready, ternary, label, fallback] = items('js');
  assert.deepEqual(active.guards, [{ condition: { kind: 'predicate', text: 'active' }, truthy: true }]);
  assert.equal(ready.guards[0].truthy, false);
  assert.equal(ternary.tree.kind, 'all');
  assert.equal(ternary.tree.children[1].child.kind, 'any');
  assert.equal(ternary.tree.children[1].kind, 'not');
  assert.equal(ternary.tree.children[1].child.grouped, true);
  assert.equal(label.tag, 'switch');
  assert.equal(fallback.tag, 'switch');
  assert.deepEqual(items('py')[0].comparisons.map((c) => [c.left, c.operator, c.right]), [['0', '<', 'x'], ['x', '<=', '5']]);
  const shared = json(root, manifest);
  assert.equal(recordSeal(shared), 'sealed');
  assert.doesNotMatch(JSON.stringify(shared), /callee|secret|orders|comparisons|active|writeString/);
  assert.doesNotMatch(JSON.stringify(json(root, 'migration/.work/analysis/scan.json')), /secret|orders|example.org/);
});

test('PHP shop baseline, project rules and testsLock isolation', needsGrammar, async () => {
  const root = repo('bdd-shop/old');
  init(root);
  const before = testsLock(root);
  const result = await scan(root);
  assert.deepEqual(result.counts, { targets: 4, analyzed: 4, errors: 0, conditions: 9, effects: 4, unsupported: 0, unsupportedFiles: 0 });
  assert.deepEqual(result.candidates.filter((c) => c.callee).map((c) => c.callee), ['file_put_contents', 'file_put_contents', 'mb_send_mail', 'file_get_contents']);
  assert.equal(result.candidates.at(-1).basis, 'http-context');
  assert.deepEqual(testsLock(root), before);
  const rule = { id: 'shop.warehouse', language: 'php', callee: 'tell_warehouse', category: 'warehouse.request' };
  change(root, { rules: [rule] });
  assert.equal(analysisSummary(root).state, 'stale');
  const next = await scan(root);
  assert.equal(next.counts.effects, 5);
  assert.equal(next.candidates.find((c) => c.category === rule.category).basis, 'project-rule');
  assert.deepEqual(testsLock(root), before);
  for (const bad of [{ rules: [rule, { ...rule, id: 'other' }] }, { rules: [rule, { ...rule, callee: 'other' }] },
    { include: ['../outside'] }, { exclude: ['C:/outside'] }, { encoding: 'utf-16' }, { mode: 'skip' }, { sourceRoot: '.' }]) {
    const original = json(root, config);
    change(root, bad);
    assert.equal(run(root).status, 2);
    write(root, config, JSON.stringify(original));
  }
});

test('token IDs ignore trivia, retain literals and operators, separate nested scopes and mark duplicates', needsGrammar, async () => {
  const root = repo();
  const id = async (source) => {
    write(root, 'test.js', source);
    return (await scan(root)).candidates[0].id;
  };
  const base = await id('if(x>=5000) {}');
  assert.match(base, /^[a-f0-9]{64}$/);
  assert.equal(base, await id('\n if(x /* note */ >= 5000) {}'));
  assert.notEqual(base, await id('if(x > 5000) {}'));
  assert.notEqual(await id('if(x==="a >= b") {}'), await id('if(x==="a>=b") {}'));
  write(root, 'test.js', 'if (items.some(i => i > 0) && y < 1) { fetch("hidden"); fetch("hidden"); }');
  const [branch, one, two] = (await scan(root)).candidates;
  assert.equal(branch.comparisons.length, 1);
  assert.equal(one.parent.id, branch.id);
  assert.equal(one.ambiguous, true);
  assert.equal(two.occurrence, 2);
  assert.equal(two.id, one.id);
});

test('coverage failures, decoding, exclusions, unsupported syntax and partial files', needsGrammar, async () => {
  const root = repo();
  change(root, { requiredExtensions: ['.php'] });
  const empty = run(root);
  assert.equal(empty.status, 1);
  assert.ok(JSON.parse(empty.stdout).diagnostics.some((d) => d.code === 'no-targets'));
  write(root, 'old.php', Buffer.concat([Buffer.from('<?php if ($x == "'), Buffer.from([0x82, 0xa0]), Buffer.from('") {}')]));
  assert.ok((await scan(root)).diagnostics.some((d) => d.code === 'invalid-encoding'));
  change(root, { encoding: 'shift_jis' });
  assert.equal((await scan(root)).counts.conditions, 1);
  write(root, 'old.php', '\uFEFF<?php if ($a) {}');
  write(root, 'broken.php', '<?php if ( {');
  write(root, 'empty.js', '');
  write(root, 'large.js', 'x'.repeat(200));
  write(root, 'vendor/foo.js', 'bad');
  write(root, 'plain.txt', 'text');
  write(root, 'test.py', 'match x:\n    case 1: pass\n');
  change(root, { encoding: 'utf-8', maxFileBytes: 100 });
  const result = run(root);
  assert.equal(result.status, 1);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.counts.analyzed, 1); // the match-only Python file is not fully analyzed
  assert.equal(parsed.counts.unsupportedFiles, 1);
  for (const code of ['empty-file', 'too-large', 'excluded', 'unsupported-extension', 'unsupported-syntax', 'partial', 'syntax-error']) {
    assert.ok(parsed.diagnostics.some((d) => d.code === code), code);
  }
  change(root, { exclude: ['broken.php', 'vendor', 'large.js', 'test.py'] });
  assert.equal((await scan(root)).code, 0);
  write(root, 'bad.js', 'if (');
  change(root, { mode: 'required' });
  assert.equal((await scan(root)).code, 1);
});

test('finish rechecks content, additions, removals, seals, stale and failed scans according to mode', needsGrammar, async () => {
  const root = repo();
  const held = () => finish(root).problems.some((p) => /inventory:/.test(p));
  assert.ok(finish(root).notices.some((p) => /inventory: missing/.test(p)));
  change(root, { mode: 'required' });
  assert.ok(held());
  write(root, 'a.js', 'if (ok) {}');
  assert.equal(run(root).status, 0);
  assert.equal(status(root).analysis.state, 'current');
  assert.ok(!held());
  write(root, 'b.js', 'x()');
  assert.ok(held());
  fs.unlinkSync(path.join(root, 'b.js'));
  assert.ok(!held());
  fs.unlinkSync(path.join(root, 'a.js'));
  assert.ok(held());
  write(root, 'a.js', 'if (no) {}');
  assert.ok(held());
  write(root, 'a.js', 'if (');
  await scan(root);
  assert.equal(status(root).analysis.state, 'failed');
  assert.ok(held());
  const saved = json(root, manifest);
  saved.code = 0;
  write(root, manifest, JSON.stringify(saved));
  assert.equal(status(root).analysis.state, 'broken');
  delete saved.sealed;
  write(root, manifest, JSON.stringify(saved));
  assert.ok(recordState(root).problems.some((p) => p.includes('no seal')));
  change(root, { mode: 'off' });
  assert.ok(!held());
  assert.ok(!finish(root).problems.some((p) => p.includes('manifest.json')));
  change(root, { mode: 'warn' });
  assert.ok(!finish(root).problems.some((p) => p.includes('manifest.json')));
  assert.ok(finish(root).notices.some((p) => /inventory: broken/.test(p)));
});

test('changed lock blocks loading and invalidates a previous success', needsGrammar, async () => {
  const root = repo();
  write(root, 'a.js', 'x()');
  await scan(root);
  write(root, `${local}/package-lock.json`, '{}');
  const result = run(root);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /inventory init.*npm.cmd ci/);
  assert.equal(analysisSummary(root).state, 'failed'); // recorded, not just stale
});

test('tracked modules block scan before dependency loading', { skip: spawnSync('git', ['--version']).status === 0 ? false : 'git unavailable' }, () => {
  const root = tempDir();
  initInventory(root);
  const file = `${local}/node_modules/tracked.js`;
  write(root, file, '');
  for (const args of [['init'], ['add', '-f', file]]) assert.equal(spawnSync('git', args, { cwd: root }).status, 0);
  const result = run(root);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /git rm -r --cached/);
});

test('unsupported syntax alone never reads as analyzed, current or finished', needsGrammar, async () => {
  const root = repo();
  write(root, 'only.py', 'match x:\n    case 1: pass\n');
  change(root, { mode: 'required', requiredExtensions: ['.py'] });
  const result = await scan(root);
  assert.equal(result.code, 1);
  assert.equal(result.counts.analyzed, 0);
  assert.equal(result.counts.unsupported, 1);
  assert.equal(analysisSummary(root).state, 'incomplete');
  assert.ok(finish(root).problems.some((p) => /inventory: incomplete/.test(p)));
  change(root, { mode: 'warn' });
  await scan(root);
  assert.ok(finish(root).notices.some((p) => /inventory: incomplete/.test(p)));
});

test('a syntax error fails the scan itself, whatever the mode', needsGrammar, async () => {
  const root = repo();
  write(root, 'ok.js', 'if (x) {}');
  write(root, 'bad.js', 'if (');
  const result = await scan(root); // default mode warn, no required extensions
  assert.equal(result.code, 1);
  assert.equal(result.counts.errors, 1);
  assert.equal(analysisSummary(root).state, 'failed');
});

test('raw arguments never leak through a Python line continuation', needsGrammar, async () => {
  const root = repo();
  write(root, 'a.py', 'if x == \\\n   check("db://secret") < 1:\n    print(1)\n');
  const result = await scan(root);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'migration/.work/analysis/scan.json'), 'utf8'), /secret/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, manifest), 'utf8'), /secret/);
  const ops = result.candidates.flatMap((c) => c.comparisons.map((x) => x.operator));
  assert.deepEqual(ops, ['==', '<']);
});

test('case values, switch selector and Python ternary comments keep their identity', needsGrammar, async () => {
  const root = repo();
  const ids = async (file, source) => {
    write(root, file, source);
    return (await scan(root)).candidates.filter((c) => c.kind === 'condition').map((c) => c.id);
  };
  const java = await ids('A.java', 'class A { void m(int s) { switch (s) { case 1, 2: break; } } }');
  assert.notDeepEqual(java, await ids('A.java', 'class A { void m(int s) { switch (s) { case 1, 3: break; } } }'));
  fs.unlinkSync(path.join(root, 'A.java'));
  const js = await ids('a.js', 'switch (status) { case 1: break; }');
  assert.notDeepEqual(js, await ids('a.js', 'switch (payment) { case 1: break; }'));
  fs.unlinkSync(path.join(root, 'a.js'));
  const commented = await ids('a.py', 'x = (1  # note\n     if y > 5 else 2)\n');
  assert.notDeepEqual(commented, await ids('a.py', 'x = (1  # note\n     if y < 5 else 2)\n'));
});

test('callee names: awaitfetch is not fetch, PHP notation and case', needsGrammar, async () => {
  const root = repo();
  write(root, 'a.js', 'awaitfetch("u"); fetch("u");');
  write(root, 'a.php', '<?php $x->notify(); $x?->send(); MAIL("a"); file_get_contents($u, false, $ctx);');
  change(root, { rules: [{ id: 'r.notify', language: 'php', callee: '$x->notify', category: 'notify' }] });
  const result = await scan(root);
  const callees = result.candidates.filter((c) => c.kind === 'effect').map((c) => c.callee);
  assert.deepEqual(callees.filter((c) => c.includes('fetch')), ['fetch']);
  assert.ok(callees.includes('$x->notify'));
  assert.ok(callees.includes('$x?->send'));
  assert.ok(callees.includes('MAIL'));
  assert.equal(result.candidates.find((c) => c.callee === '$x->notify').basis, 'project-rule');
  assert.ok(result.diagnostics.some((d) => d.code === 'http-context-unresolved'));
});

test('SQL calls of old PHP and C#: a writing literal, a statement built elsewhere, and reads left out', needsGrammar, async () => {
  const root = repo();
  write(root, 'old.php', `<?php
mysql_query("UPDATE orders SET status = 1");
mysql_query($sql);
mysql_query("SELECT * FROM orders");
$db->query("INSERT INTO orders VALUES (1)");
$db->query("SELECT 1");
$xpath->query($path);
$st = $pdo->prepare('DELETE FROM cart WHERE id = ?');
$st->execute(array($id));
curl_exec($ch);
`);
  write(root, 'Old.cs', `class Old { void Run() {
cmd.ExecuteNonQuery();
db.Database.ExecuteSqlCommand(@"DELETE FROM Cart");
cmd.ExecuteReader();
client.PostAsync(url, body);
} }`);
  const { candidates } = await scan(root);
  const found = (file) => candidates.filter((c) => c.path === file && c.kind === 'effect').map((c) => [c.line, c.category, c.confidence]);
  assert.deepEqual(found('old.php'), [
    [2, 'db.write', 'high'], [3, 'db.write', 'low'], [5, 'db.write', 'high'], [8, 'db.write', 'high'], [9, 'db.write', 'low'], [10, 'http.request', 'high'],
  ]);
  assert.deepEqual(found('Old.cs'), [[2, 'db.write', 'medium'], [3, 'db.write', 'high'], [5, 'http.request', 'medium']]);
  assert.doesNotMatch(JSON.stringify(candidates), /UPDATE orders|DELETE FROM/);
});

test('a deeply nested expression does not take the whole scan down', needsGrammar, async () => {
  const root = repo();
  write(root, 'deep.js', `if (${Array.from({ length: 3000 }, () => '1').join('+')} > 0) {}`);
  write(root, 'ok.js', 'if (x) {}');
  const result = await scan(root);
  assert.equal(result.counts.targets, 2);
  assert.ok(result.candidates.some((c) => c.path.endsWith('ok.js')));
});

test('output links are refused and the link target is untouched', needsGrammar, async () => {
  const root = repo();
  write(root, 'victim.txt', 'keep me');
  fs.mkdirSync(path.join(root, 'migration/.work/analysis'), { recursive: true });
  try { fs.symlinkSync(path.join(root, 'victim.txt'), path.join(root, 'migration/.work/analysis/incomplete')); }
  catch { return; } // no link permission on this machine
  write(root, 'a.js', 'if (x) {}');
  await assert.rejects(() => scan(root), /link/);
  assert.equal(fs.readFileSync(path.join(root, 'victim.txt'), 'utf8'), 'keep me');
});

test('tracked work output blocks the scan with a recovery step', { skip: spawnSync('git', ['--version']).status === 0 ? false : 'git unavailable' }, () => {
  const root = tempDir();
  initInventory(root);
  const file = 'migration/.work/analysis/scan.json';
  write(root, file, '{}');
  for (const args of [['init'], ['add', '-f', file]]) assert.equal(spawnSync('git', args, { cwd: root }).status, 0);
  const result = run(root);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /git rm -r --cached migration\/\.work\/analysis/);
});

test('a failed scan is recorded in the shared manifest, not only a local marker', needsGrammar, async () => {
  const root = repo();
  write(root, 'a.js', 'if (x) {}');
  await scan(root);
  assert.equal(analysisSummary(root).state, 'current');
  write(root, `${local}/package-lock.json`, '{}');
  assert.equal(run(root).status, 2);
  fs.rmSync(path.join(root, 'migration/.work'), { recursive: true, force: true });
  assert.equal(analysisSummary(root).state, 'failed');
});

test('the survey approval covers the analysis mode and scope, not the rules', () => {
  const root = tempDir();
  initInventory(root);
  change(root, { mode: 'required', requiredExtensions: ['.php'] });
  write(root, 'migration/plan.md', '# plan\n');
  const approve = () => write(root, 'migration/approvals.json', JSON.stringify(sealRecord({
    survey: { at: 'now', files: { 'migration/plan.md': sha(JSON.stringify([])), [config]: analysisConfigDigest(root) } },
  })));
  approve();
  assert.deepEqual(approvalState(root, 'survey').changed, []);
  // A project rule may grow without unsettling the approval.
  change(root, { rules: [{ id: 'r', language: 'php', callee: 'tell', category: 'x' }] });
  assert.deepEqual(approvalState(root, 'survey').changed, []);
  // Relaxing required, narrowing the scope and deleting the file all show.
  change(root, { mode: 'off' });
  assert.deepEqual(approvalState(root, 'survey').changed, [config]);
  change(root, { mode: 'required', include: ['shop'] });
  assert.deepEqual(approvalState(root, 'survey').changed, [config]);
  change(root, { include: ['.'] });
  assert.deepEqual(approvalState(root, 'survey').changed, []);
  fs.unlinkSync(path.join(root, config));
  assert.deepEqual(approvalState(root, 'survey').changed, [config]);
});
