// The scenarios of a migration (scripts/bdd.mjs): reading the feature files,
// the business review page, the answers, the agreement, the lock on the tests
// and the old -> new runs. The parser comes from templates/bdd/node_modules:
// run `npm ci --prefix templates/bdd --ignore-scripts` once before `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyTree, tempDir, write } from './helpers.mjs';
import { initInventory, scan, readMappings, analysisConfigDigest } from '../scripts/inventory/index.mjs';
import { accept, importResolutions, listDecisions, inventoryCheck, init, parseArgs, parseAnswers, parseAllAnswers, fnv, importAnswers, agree, check, newRunProblems, run, status, approve, reopen, readPlan, gaps, ddl, finish, oldDdlFiles, hearingQuestions, testDatabaseProblems, crossCuttingProblems, runtimeProblems, runtimeUntouched, adviceProblems, hasRecommendation, designQuestions, runningQuestions, recommendationRules, ruleProblems, KINDS } from '../scripts/bdd.mjs';
import { record as recordRun, runNode } from '../scripts/bdd-run.mjs';
import { renderCompare } from '../scripts/bdd-compare.mjs';
import { rowKey, summarizeRows, issueText, summarizeComparison, compareRuns, differenceLines, entryPattern, stepKinds, featureFlow, findGaps, flowSvg, screenFlow } from '../scripts/bdd-trail.mjs';
import { allowedChanges, compareDdl, parseDdl } from '../scripts/ddl.mjs';
import { answers as answersAt, baseUrl, startSystem } from '../scripts/system.mjs';
import { chainProblem } from '../scripts/run.mjs';
import { createProjectContext, recordState, openFiles, ownAdapter, readAnswers, readRun, readFeatures, testsLock, answerState, agreementProblems, runFile, runImages, readAgreed, recordSeal, sealRecord, shaBytes, ANSWERS_KIND, FEATURES_DIR, stepOwner, featureFileId } from '../scripts/bdd-model.mjs';
import { renderReview } from '../scripts/bdd-review.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = path.join(KIT, 'templates', 'bdd', 'node_modules');
const SHOP = path.join(KIT, 'tests', 'fixtures', 'bdd-shop');
const FEATURE = `${FEATURES_DIR}/受注/注文確定/注文確定.feature`;
const quietly = { out: () => {} };

// A migration's repository with the kit's template, the shop's feature and
// steps, and the template's installed packages linked in (not copied).
function repo() {
  if (!fs.existsSync(path.join(MODULES, 'playwright-bdd'))) throw new Error('run `npm ci --prefix templates/bdd --ignore-scripts` once first');
  const root = tempDir('spec-relay-bdd-');
  init(root);
  copyTree(path.join(SHOP, 'target'), root);
  fs.symlinkSync(MODULES, path.join(root, 'tests', 'bdd', 'node_modules'), 'junction');
  return root;
}
const features = (root) => readFeatures(root);
const ord = (root) => features(root).features.find((f) => f.id === 'ORD');
const edit = (root, from, to) => {
  const file = path.join(root, FEATURE);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `the feature file has no ${from}`);
  fs.writeFileSync(file, text.replace(from, to));
};

// 成功記録には背景を含む全ステップの回数が必要。欠落を試すときだけ上書きする。
const passingChecks = s => stepKinds(s).map(k => Number(k.kind === 'Outcome'));

// A run record as `bdd.mjs run` writes it, every scenario with the given status.
function fakeRun(root, side, { status: st = 'passed', shot = true, lock = testsLock(root), run: runId = null, pickle = {}, feature: f = ord(root) } = {}) {
  const images = runImages(root, side, f.id);
  fs.mkdirSync(images, { recursive: true });
  if (shot) fs.writeFileSync(path.join(images, 'aaaa.jpg'), Buffer.from('fake jpeg'));
  const scenarios = Object.fromEntries(f.scenarios.map((s) => [s.id, {
    name: s.name, hash: s.hash, status: st,
    pickles: s.pickles.map((p) => ({ exampleKey: p.exampleKey, line: p.line, values: p.values, checks: passingChecks(s), status: st, error: st === 'passed' ? '' : 'Error: expect(locator).toHaveText(expected) failed\nExpected: "0円"\nReceived: "500円"', evidence: shot ? [{ kind: 'shot', file: 'aaaa.jpg', caption: '注文確認の画面', step: 2, stepText: 'ならば 送料は 0円 と表示される' }] : [], ...pickle })),
  }]));
  fs.mkdirSync(path.dirname(runFile(root, side, f.id)), { recursive: true });
  const record = { kind: 'spec-relay-bdd-run', execution: { status: st }, side, feature: f.id, at: new Date().toISOString(), ...(runId ? { run: runId } : {}), base: 'http://127.0.0.1:1/', lock: lock.hash, lockFiles: lock.files, ...(side === 'new' && { open: openFiles(root, null, f) }), scenarios };
  const manifestFile = path.join(root, 'migration/analysis/manifest.json');
  if (fs.existsSync(manifestFile)) {
    if (side === 'old') {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      record.analysis = { files: manifest.files, candidateIds: manifest.candidates.map(c => c.id).sort() };
    }
    fs.writeFileSync(runFile(root, side, f.id), JSON.stringify(sealRecord(record)));
  } else {
    fs.writeFileSync(runFile(root, side, f.id), JSON.stringify(record));
  }
}

let clock = Date.parse('2026-12-17T00:00:00Z');
// An answer file as the review page writes it.
function answers(root, reviewer, choices, { feature = ord(root), lock = testsLock(root).hash } = {}) {
  clock += 1000;
  return {
    kind: ANSWERS_KIND, version: 1, feature: feature.id, name: feature.name, reviewer, exportedAt: new Date(clock).toISOString(), lock,
    answers: feature.scenarios.filter((s) => choices[s.id]).map((s) => ({ id: s.id, hash: s.hash, text: s.text, choice: choices[s.id], comment: choices[s.id] === 'keep' ? '' : 'コメント' })),
    missing: '',
  };
}
function take(root, data) {
  const file = path.join(tempDir('spec-relay-answers-'), 'a.json');
  fs.writeFileSync(file, JSON.stringify(data));
  return importAnswers(root, [file], quietly);
}
const orderIds = ['ORD-001', 'ORD-002', 'ORD-005', 'ORD-003', 'ORD-004'];
const allKeep = Object.fromEntries(orderIds.map((id) => [id, 'keep']));
const deliveries = [
  ['2026年12月28日', 'お届けは3日後です'],
  ['2026年12月29日', 'お届けは1月4日以降です'],
  ['2027年1月3日', 'お届けは1月4日以降です'],
  ['2027年1月4日', 'お届けは3日後です'],
];

// --- reading the features ---------------------------------------------------------------

test('init copies the template once and never overwrites a file', () => {
  const root = tempDir('spec-relay-bdd-');
  const first = init(root);
  for (const f of ['tests/bdd/package.json', 'tests/bdd/package-lock.json', 'tests/bdd/playwright.config.mjs', 'tests/bdd/support.mjs', 'tests/bdd/adapters/old.mjs', 'tests/bdd/adapters/new.mjs', 'tests/bdd/.gitignore', 'migration/.gitignore']) assert.ok(first.made.includes(f), f);
  assert.equal(fs.existsSync(path.join(root, FEATURES_DIR)), true);
  write(root, 'tests/bdd/support.mjs', 'mine');
  assert.deepEqual(init(root).made, []);
  assert.equal(fs.readFileSync(path.join(root, 'tests/bdd/support.mjs'), 'utf8'), 'mine');
});

test('without the installed tools the kit says what to run', () => {
  const root = tempDir('spec-relay-bdd-');
  assert.match(readFeatures(root).problems[0], /bdd\.mjs init/);
  init(root);
  assert.match(readFeatures(root).problems[0], /npm ci/);
});

test('a Japanese feature file: rules, scenario outlines, rows, notes', () => {
  const root = repo();
  const { features: list, problems } = features(root);
  assert.deepEqual(problems, []);
  assert.equal(list.length, 1);
  const f = list[0];
  assert.equal(f.id, 'ORD');
  assert.equal(f.name, '注文を確定する');
  assert.equal(f.context, '受注');
  assert.deepEqual(f.rules.map((r) => r.name), ['合計が 5,000 円以上なら送料は無料', '在庫が足りない商品があると注文確認に進めない', '確定すると注文番号が発行される', '年末年始（12月29日〜1月3日）に確定した注文は、お届けが 1月4日 以降になる']);
  assert.deepEqual(f.scenarios.map((s) => s.id), orderIds);
  assert.deepEqual(f.scenarios.map((s) => s.pickles.length), [2, 2, 1, 1, 4]);
  const [one, two, five, three, four] = f.scenarios;
  assert.deepEqual(two.pickles.map((p) => Number(p.values.個数)), [11, 12]);
  assert.equal(five.rule, two.rule);
  assert.equal(five.steps[1].text, 'カートに単価 120 円の「ボールペン 黒」が 10 個入っている');
  assert.equal(five.steps.at(-1).text, '送料は 500円 と表示される');
  assert.deepEqual(three.steps.slice(3).map((s) => s.text), [
    '「ご注文ありがとうございました。」と表示される', '「注文番号：A-000001」と表示される',
    '注文が 1 件、合計 3,700 円で残る', '確定後のカートは空である',
    '倉庫に注文番号「A-000001」、合計 3,700 円の出荷の依頼が 1 件送られる',
    '会員に件名「ご注文ありがとうございます」のメールが届く',
  ]);
  assert.deepEqual(four.pickles.map((p) => [p.values.日付, p.values.案内]), deliveries);
  assert.equal(one.outline, true);
  assert.deepEqual(one.pickles.map((p) => p.values), [{ 単価: '4,999', 送料: '500円' }, { 単価: '5,000', 送料: '0円' }]);
  assert.deepEqual(one.pickles[1].steps.map((s) => s.text), ['カートに単価 5,000 円の「コピー用紙」が 1 個入っている', '注文確認へ進む', '送料は 0円 と表示される']);
  assert.deepEqual(one.notes, ['元: old/lib.php:shipping()']);
  assert.deepEqual(two.steps.map((s) => s.kind), ['Context', 'Context', 'Context', 'Action', 'Outcome']);
  assert.equal(three.rule, '確定すると注文番号が発行される');
  assert.equal(new Set(f.scenarios.map((s) => s.hash)).size, 5);
});

test('the hash of a scenario follows what it checks, not its comments', () => {
  const root = repo();
  const before = Object.fromEntries(ord(root).scenarios.map((s) => [s.id, s.hash]));
  edit(root, '# 元: old/lib.php:shipping()', '# 元: old/lib.php:12');
  assert.deepEqual(Object.fromEntries(ord(root).scenarios.map((s) => [s.id, s.hash])), before);
  edit(root, '| 5,000 | 0円   |', '| 5,001 | 0円   |');
  let now = ord(root).scenarios;
  assert.notEqual(now[0].hash, before['ORD-001']);
  assert.equal(now[1].hash, before['ORD-002']);
  edit(root, '@id:ORD-002', '@id:ORD-002 @手動');
  now = ord(root).scenarios;
  assert.notEqual(now[1].hash, before['ORD-002']);
  // A background step counts for every scenario under it.
  edit(root, '  ルール: 合計が', '  背景:\n    前提 会員としてログインしている\n\n  ルール: 合計が');
  assert.ok(ord(root).scenarios.every((s, i) => s.hash !== now[i].hash));
});

test('a column of the example table that no step uses is part of what the reviewers agreed to', () => {
  const root = repo();
  const hash = () => ord(root).scenarios.map((s) => s.hash);
  const before = hash();
  edit(root, '| 単価  | 送料   |\n        | 4,999 | 500円 |\n        | 5,000 | 0円   |', '| 単価  | 送料   | 手数料 |\n        | 4,999 | 500円 | 0円 |\n        | 5,000 | 0円   | 0円 |');
  const added = hash();
  assert.notEqual(added[0], before[0]);
  assert.deepEqual(added.slice(1), before.slice(1));
  edit(root, '| 4,999 | 500円 | 0円 |', '| 4,999 | 500円 | 330円 |');
  assert.notEqual(hash()[0], added[0]);
});

test('what the kit cannot work with is named, file and line', () => {
  const root = repo();
  edit(root, '@id:ORD-003\n', '');
  edit(root, '@id:ORD-002', '@id:ORD-001');
  write(root, `${FEATURES_DIR}/受注/注文確定/二つ目.feature`, '# language: ja\n機能: 二つ目\n  シナリオ: 空\n');
  write(root, `${FEATURES_DIR}/受注/テンプレート/t.feature`, '# language: ja\n@id:T\n機能: t\n  @id:T-1\n  シナリオテンプレート: 行がない\n    前提 <a> がある\n\n    例:\n      | a |\n');
  const { problems } = features(root);
  const text = problems.join('\n');
  assert.match(text, /注文確定\.feature:\d+: the scenario 「注文を確定すると注文番号が表示され、注文が残る」 has no @id: tag/);
  assert.match(text, /the id @id:ORD-001 is also used at/);
  assert.match(text, /二つ目\.feature:2: the feature has no @id: tag/);
  assert.match(text, /t\.feature:5: the scenario outline 「行がない」 has no example rows/);
});

test('the tests lock leaves out what a run writes and what the new system\'s implementer writes', () => {
  const root = repo();
  const before = testsLock(root);
  assert.ok(before.files['steps/order.mjs']);
  assert.ok(before.files['adapters/old.mjs']);
  assert.equal(before.files['adapters/new.mjs'], undefined);
  assert.equal(before.files['paths.json'], undefined);
  assert.ok(!Object.keys(before.files).some((f) => f.startsWith('node_modules/')));
  write(root, 'tests/bdd/adapters/new.mjs', 'export default { changed: true };\n');
  write(root, 'tests/bdd/paths.json', '{}\n');
  write(root, 'tests/bdd/.features-gen/x.spec.js', 'x');
  write(root, 'tests/bdd/test-results/x.txt', 'x');
  assert.equal(testsLock(root).hash, before.hash);
  // Git on Windows may check the files out with CRLF.
  const steps = path.join(root, 'tests/bdd/steps/order.mjs');
  fs.writeFileSync(steps, fs.readFileSync(steps, 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(testsLock(root).hash, before.hash);
  fs.appendFileSync(steps, '// weaker\n');
  assert.notEqual(testsLock(root).hash, before.hash);
  // An adapter, open or not, may not decide what the outside systems answer.
  assert.deepEqual(testsLock(root).problems ?? [], []);
  write(root, 'tests/bdd/adapters/new.mjs', "import { outside } from '../support.mjs';\nexport default { async reset() { await outside.reply('pay', { status: 200 }); } };\n");
  assert.match((testsLock(root).problems ?? []).join('\n'), /adapters\/new\.mjs uses outside/);
  write(root, 'tests/bdd/adapters/new.mjs', 'export default { url: process.env.SPEC_RELAY_OUTSIDE };\n');
  assert.match((testsLock(root).problems ?? []).join('\n'), /adapters\/new\.mjs uses outside/);
});

test('the command line options', () => {
  assert.deepEqual(parseArgs(['run', 'old', '--base', 'http://x', '--feature', 'A', '--feature', 'B', '--allow-host', 'Test.Local', '--wait-seconds', '5']), { positional: ['run', 'old'], features: ['A', 'B'], allow: ['test.local'], old: [], new: [], base: 'http://x', waitSeconds: '5' });
  assert.deepEqual(parseArgs(['ddl', '--new', 'db/a', '--new', 'db/b', '--old', 'old.sql']).new, ['db/a', 'db/b']);
  assert.equal(parseArgs(['run', '--base']).problem, '--base needs a value');
  assert.equal(parseArgs(['--nope']).problem, 'unknown option --nope');
  assert.equal(parseArgs(['review', 'ORD', '--dev']).dev, true);
});

// --- answers and agreement --------------------------------------------------------------

test('answers come back as the file the page writes or as a copied block in a mail', () => {
  const data = { kind: ANSWERS_KIND, version: 1, feature: 'ORD', name: '注文を確定する', reviewer: '営業部 佐藤', exportedAt: '2026-12-17T01:00:00.000Z', answers: [{ id: 'ORD-001', hash: 'h', choice: 'change', comment: '5,000 円ちょうども送料を取る' }], missing: '' };
  assert.deepEqual(parseAnswers(`\uFEFF${JSON.stringify(data, null, 2)}`).answers, data);
  const json = JSON.stringify(data);
  const lines = Buffer.from(json, 'utf8').toString('base64').match(/.{1,64}/g);
  // A reply quotes the block with "> " and Outlook writes CRLF.
  const mail = ['お疲れさまです。', '', ...['-----BEGIN SPEC-RELAY ANSWERS-----', ...lines, `-----END SPEC-RELAY ANSWERS ${fnv(json)}-----`].map((l) => `> ${l}`), ''].join('\r\n');
  assert.deepEqual(parseAnswers(mail).answers, data);
  const broken = mail.replace(lines[1], `${lines[1].slice(0, 10)}A${lines[1].slice(11)}`);
  assert.match(parseAnswers(broken).problem, /checksum does not match/);
  assert.match(parseAnswers('hello').problem, /neither an answer file/);
  assert.match(parseAnswers(JSON.stringify({ ...data, kind: 'other' })).problem, /not an answer file/);
  assert.match(parseAnswers(JSON.stringify({ ...data, reviewer: ' ' })).problem, /no reviewer name/);
});

test('the latest answer of each reviewer to the scenario as it is now is what counts', () => {
  const root = repo();
  const f = ord(root);
  const first = answers(root, '佐藤', { 'ORD-001': 'keep', 'ORD-002': 'change' });
  const second = answers(root, '佐藤', { 'ORD-002': 'keep' });
  const other = answers(root, '鈴木', { 'ORD-002': 'unsure' });
  let state = answerState(f, [first, second, other]);
  assert.deepEqual(state['ORD-002'].current.map((a) => [a.reviewer, a.choice]), [['佐藤', 'keep'], ['鈴木', 'unsure']]);
  assert.deepEqual(state['ORD-003'], { current: [], earlier: null });
  // After the scenario changes, the answers to its earlier text no longer count.
  edit(root, '残り 10）', '残り 10 個）');
  state = answerState(ord(root), [first, second]);
  assert.deepEqual(state['ORD-002'].current, []);
  assert.ok(state['ORD-002'].earlier.text.some((l) => l.includes('残り 10）')));
});

test('agreement needs 「このままでよい」 for every scenario and every run scenario passed on the old system', () => {
  const root = repo();
  assert.equal(take(root, answers(root, '佐藤', { 'ORD-001': 'keep', 'ORD-002': 'change' })).code, 0);
  let r = agree(root, 'ORD', quietly);
  assert.equal(r.code, 1);
  const text = r.problems.join('\n');
  assert.match(text, /ORD-002 「在庫が足りないと理由が表示されてカートに戻る」: 佐藤 answered 「変えたい」: コメント/);
  assert.match(text, /ORD-003 .*: no reviewer has answered it as it is now/);
  assert.match(text, /ORD-001 .*: not run on the old system as it is now/);
  fakeRun(root, 'old', { status: 'failed' });
  assert.match(agree(root, 'ORD', quietly).problems.join('\n'), /ORD-001 .*: failed on the old system/);
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  r = agree(root, 'ORD', quietly);
  assert.equal(r.code, 0, r.problems?.join('\n'));
  const agreed = readAgreed(root, 'ORD');
  assert.deepEqual(agreed.reviewers, ['佐藤']);
  assert.deepEqual(Object.keys(agreed.scenarios), orderIds);
  // A scenario that does not run on the old system (@変更) is agreed on the answers alone.
  edit(root, '@id:ORD-003', '@id:ORD-003 @変更');
  assert.deepEqual(agreementProblems(root, ord(root), { answers: [answers(root, '佐藤', allKeep)] }), []);
});

test('import refuses answers for a feature nobody has and leaves out unknown scenarios', () => {
  const root = repo();
  const data = answers(root, '佐藤', allKeep);
  assert.match(take(root, { ...data, feature: 'NOPE' }).problems[0], /the answers are for NOPE, which no feature file has/);
  data.answers.push({ id: 'ORD-999', hash: 'x', choice: 'keep' }, { id: 'ORD-001', hash: 'x', choice: 'maybe' });
  const lines = [];
  assert.equal(importAnswers(root, [(() => { const f = path.join(tempDir(), 'a.json'); fs.writeFileSync(f, JSON.stringify(data)); return f; })()], { out: (l) => lines.push(l) }).code, 0);
  assert.match(lines[0], /^ORD: 佐藤 — 5 answer\(s\)$/);
});

test('the new system runs only against agreed scenarios that passed on the old system with the tests as they are now', () => {
  const root = repo();
  const lock = () => testsLock(root);
  assert.match(newRunProblems(root, ord(root), lock()).join(), /ORD: not agreed yet/);
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  agree(root, 'ORD', quietly);
  assert.deepEqual(newRunProblems(root, ord(root), lock()), []);
  // The implementer's own files may change; the steps may not.
  write(root, 'tests/bdd/adapters/new.mjs', 'export default {};\n');
  assert.deepEqual(newRunProblems(root, ord(root), lock()), []);
  fs.appendFileSync(path.join(root, 'tests/bdd/steps/order.mjs'), '// weaker\n');
  assert.match(newRunProblems(root, ord(root), lock()).join(), /tests\/bdd\/ changed after the last run on the old system \(steps\/order\.mjs\)/);
  fakeRun(root, 'old');
  assert.match(newRunProblems(root, ord(root), lock()).join(), /changed after the agreement/);
  assert.equal(agree(root, 'ORD', { ...quietly, testsChangedAfterReview: true }).code, 0);
  assert.deepEqual(newRunProblems(root, ord(root), lock()), []);
  edit(root, '残り 10）', '残り 10 個）');
  const problems = newRunProblems(root, ord(root), lock()).join('\n');
  assert.match(problems, /ORD-002: changed after the agreement; ask the reviewers about it again/);
  assert.match(problems, /ORD-002: did not pass on the old system as it is now/);
});

test('a feature is done when every scenario passed on the new system; changed tests require fresh agreement', () => {
  const root = repo();
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  agree(root, 'ORD', quietly);
  assert.match(check(root, ord(root)).problems.join(), /not run on the new system yet/);
  fakeRun(root, 'new', { status: 'failed' });
  assert.match(check(root, ord(root)).problems.join('\n'), /ORD-001: did not pass on the new system as it is now/);
  fakeRun(root, 'new');
  let r = check(root, ord(root));
  assert.equal(r.done, true, r.problems.join('\n'));
  assert.match(r.notices.join(), /written for the new system/);
  assert.equal(status(root).rows[0].done, true);
  // The steps changed after the agreement and passed on the old system again: both runs pass, but the agreement is stale.
  fs.appendFileSync(path.join(root, 'tests/bdd/steps/order.mjs'), '// changed\n');
  fakeRun(root, 'old');
  fakeRun(root, 'new');
  r = check(root, ord(root));
  assert.equal(r.done, false);
  assert.match(r.problems.join(), /changed after the agreement: steps\/order\.mjs/);
});

test('records are sealed: one changed after the kit wrote it is named and decides nothing; one from before seals is accepted', () => {
  const root = repo();
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  fakeRun(root, 'new');
  // The answers and the agreement were written by the kit just now and carry a
  // seal; the run records here stand for ones an older kit wrote (no seal).
  let st = status(root);
  assert.equal(st.records.sealed, 2);
  assert.deepEqual(st.records.legacy, ['migration/runs/old/ORD.json', 'migration/runs/new/ORD.json']);
  assert.doesNotMatch(st.problems.join('\n'), /seal/);
  assert.equal(check(root, ord(root)).done, true, 'a record from before seals does not break a done feature');
  // The agreement, edited by hand: named everywhere it would decide.
  const agreedPath = path.join(root, 'migration/review/ORD/agreed.json');
  const agreedText = fs.readFileSync(agreedPath, 'utf8');
  const agreed = JSON.parse(agreedText);
  assert.equal(recordSeal(agreed), 'sealed');
  fs.writeFileSync(agreedPath, JSON.stringify({ ...agreed, reviewers: ['別人'] }, null, 2));
  assert.match(check(root, ord(root)).problems.join('\n'), /migration\/review\/ORD\/agreed\.json was changed after the kit wrote it \(its seal does not match\)/);
  assert.equal(check(root, ord(root)).done, false);
  assert.match(newRunProblems(root, ord(root), testsLock(root)).join('\n'), /agreed\.json was changed/);
  st = status(root);
  assert.match(st.problems.join('\n'), /agreed\.json was changed/);
  assert.notEqual(st.rows[0].agreed, 'yes');
  fs.writeFileSync(agreedPath, agreedText);
  assert.equal(check(root, ord(root)).done, true);
  // The answers, edited by hand (a comment only, so the choice still reads
  // 「このままでよい」): the agreement refuses them.
  const answersDir = path.join(root, 'migration/review/ORD/answers');
  const answerName = fs.readdirSync(answersDir)[0];
  const answerPath = path.join(answersDir, answerName);
  const answerText = fs.readFileSync(answerPath, 'utf8');
  const answer = JSON.parse(answerText);
  answer.answers[0].comment = '書き換えた';
  fs.writeFileSync(answerPath, JSON.stringify(answer, null, 2));
  assert.match(agree(root, 'ORD', quietly).problems.join('\n'), /the answers of 佐藤 for ORD .*was changed after the kit wrote it/);
  assert.match(check(root, ord(root)).problems.join('\n'), /answers\/.* was changed after the kit wrote it/);
  fs.writeFileSync(answerPath, answerText);
  // A run record as the kit writes it now: sealed, with the hash of each
  // screenshot it kept. Changing only the recorded address breaks the seal;
  // changing the screenshot breaks its hash.
  const oldPath = runFile(root, 'old', 'ORD');
  const shot = path.join(runImages(root, 'old', 'ORD'), 'aaaa.jpg');
  const sealedRun = sealRecord({ ...JSON.parse(fs.readFileSync(oldPath, 'utf8')), images: { 'aaaa.jpg': shaBytes(fs.readFileSync(shot)) } });
  fs.writeFileSync(oldPath, JSON.stringify(sealedRun, null, 2));
  assert.equal(check(root, ord(root)).done, true);
  fs.writeFileSync(oldPath, JSON.stringify({ ...sealedRun, base: 'http://127.0.0.1:2/' }, null, 2));
  assert.match(check(root, ord(root)).problems.join('\n'), /migration\/runs\/old\/ORD\.json was changed after the kit wrote it/);
  assert.match(gaps(root, ord(root)).problems.join('\n'), /runs\/old\/ORD\.json was changed/);
  assert.match(renderReview(root, 'ORD', { out: 'sealed.html' }).problems.join('\n'), /runs\/old\/ORD\.json was changed/);
  fs.writeFileSync(oldPath, JSON.stringify(sealedRun, null, 2));
  fs.writeFileSync(shot, Buffer.from('another jpeg'));
  assert.match(check(root, ord(root)).problems.join('\n'), /migration\/runs\/old\/ORD\/aaaa\.jpg was changed after the run kept it/);
  fs.writeFileSync(shot, Buffer.from('fake jpeg'));
  assert.equal(check(root, ord(root)).done, true);
  // The approvals: a changed file approves nothing, and approve will not seal
  // it as it is (it keeps the other step's approval from the same file).
  documents(root);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('（まだ）', '`/export.php`'));
  assert.equal(approve(root, 'survey', quietly).code, 0);
  const approvalsPath = path.join(root, 'migration/approvals.json');
  const approvals = JSON.parse(fs.readFileSync(approvalsPath, 'utf8'));
  approvals.survey.at = '2026-01-01T00:00:00.000Z';
  fs.writeFileSync(approvalsPath, JSON.stringify(approvals, null, 2));
  st = status(root);
  assert.equal(st.steps.survey.approved, false);
  assert.match(st.problems.join('\n'), /migration\/approvals\.json was changed after the kit wrote it/);
  assert.match(approve(root, 'design', quietly).problems.join('\n'), /approvals\.json was changed/);
  // A record that is not JSON any more is named, not read as absent.
  fs.writeFileSync(agreedPath, 'not json');
  assert.match(status(root).problems.join('\n'), /migration\/review\/ORD\/agreed\.json is not the JSON the kit wrote/);
});

test('record seals refuse non-JSON or altered answers, tampered old screenshots, and non-object approvals or agreements', async () => {
  const root = repo();
  fakeRun(root, 'old');
  const oldPath = runFile(root, 'old', 'ORD');
  const shot = path.join(runImages(root, 'old', 'ORD'), 'aaaa.jpg');
  const sealedRun = sealRecord({ ...JSON.parse(fs.readFileSync(oldPath, 'utf8')), images: { 'aaaa.jpg': shaBytes(fs.readFileSync(shot)) } });
  fs.writeFileSync(oldPath, JSON.stringify(sealedRun, null, 2));
  take(root, answers(root, '佐藤', allKeep));

  // Non-JSON answer file and sealed answer files with kind or feature altered are refused by agree().
  const answersDir = path.join(root, 'migration/review/ORD/answers');
  const answerPath = path.join(answersDir, fs.readdirSync(answersDir)[0]);
  const answerText = fs.readFileSync(answerPath, 'utf8');
  const answer = JSON.parse(answerText);
  const badAnswerPath = path.join(answersDir, 'bad.json');
  fs.writeFileSync(badAnswerPath, 'not json');
  assert.match(agree(root, 'ORD', quietly).problems.join('\n'), /answers\/bad\.json is not the JSON the kit wrote/);
  fs.rmSync(badAnswerPath);
  for (const field of [{ kind: 'other' }, { feature: 'OTHER' }]) {
    fs.writeFileSync(answerPath, JSON.stringify({ ...answer, ...field }, null, 2));
    const refused = agree(root, 'ORD', quietly);
    assert.equal(refused.code, 1);
    assert.match(refused.problems.join('\n'), /answers\/.* was changed after the kit wrote it/);
  }
  fs.writeFileSync(answerPath, answerText);
  assert.equal(agree(root, 'ORD', quietly).code, 0);

  // Tampered or missing screenshots under runs/old/ stop both run new and agree().
  fs.writeFileSync(shot, Buffer.from('tampered'));
  assert.match(newRunProblems(root, ord(root), testsLock(root)).join('\n'), /migration\/runs\/old\/ORD\/aaaa\.jpg was changed after the run kept it/);
  const blocked = await run(root, 'new', parseArgs(['--base', 'http://127.0.0.1:1']), quietly);
  assert.equal(blocked.code, 1);
  assert.match(blocked.problems.join('\n'), /aaaa\.jpg was changed after the run kept it/);
  assert.match(agree(root, 'ORD', quietly).problems.join('\n'), /aaaa\.jpg was changed after the run kept it/);
  fs.rmSync(shot);
  assert.match(newRunProblems(root, ord(root), testsLock(root)).join('\n'), /migration\/runs\/old\/ORD\/aaaa\.jpg is missing/);
  fs.writeFileSync(shot, Buffer.from('fake jpeg'));

  // Non-JSON or non-object runs/old/ and agreed.json are reported without crashing.
  for (const [body, pattern] of [['not json', /is not the JSON the kit wrote/], ['null', /is not a record the kit wrote/], ['[]', /is not a record the kit wrote/]]) {
    fs.writeFileSync(oldPath, body);
    assert.match(newRunProblems(root, ord(root), testsLock(root)).join('\n'), pattern);
    assert.match(agree(root, 'ORD', quietly).problems.join('\n'), pattern);
  }
  fs.writeFileSync(oldPath, JSON.stringify(sealedRun, null, 2));
  const agreedPath = path.join(root, 'migration/review/ORD/agreed.json');
  for (const [body, pattern] of [['not json', /is not the JSON the kit wrote/], ['null', /is not a record the kit wrote/], ['[]', /is not a record the kit wrote/]]) {
    fs.writeFileSync(agreedPath, body);
    assert.match(newRunProblems(root, ord(root), testsLock(root)).join('\n'), pattern);
    const st = status(root);
    assert.match(st.problems.join('\n'), pattern);
    assert.equal(st.rows[0].agreed, 'seal broken');
  }

  // Non-object approvals.json (null / []) never crashes status() or approve(), and status clearly marks broken seals.
  for (const body of ['null', '[]']) {
    write(root, 'migration/approvals.json', body);
    const st = status(root);
    assert.equal(st.steps.survey.approved, false);
    assert.equal(st.steps.survey.broken, true);
    assert.match(st.problems.join('\n'), /migration\/approvals\.json is not a record the kit wrote/);
    const app = approve(root, 'survey', quietly);
    assert.equal(app.code, 1);
    assert.match(app.problems.join('\n'), /migration\/approvals\.json is not a record the kit wrote/);
  }
  const cli = spawnSync(process.execPath, [path.join(KIT, 'scripts', 'bdd.mjs'), 'status', '--root', root], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /survey: seal broken \(not trusted\)/);
  assert.match(cli.stdout, /agreed seal broken/);
});

test('a run refuses what it cannot do before starting anything', async () => {
  const root = repo();
  assert.match((await run(root, 'old', parseArgs([]), quietly)).problems.join(), /--base is required/);
  assert.match((await run(root, 'old', parseArgs(['--base', 'http://127.0.0.1:1', '--start', 'a; b']), quietly)).problems.join(), /--start command .*chains commands/);
  assert.match((await run(root, 'old', parseArgs(['--base', 'http://127.0.0.1:1', '--feature', 'NOPE']), quietly)).problems.join(), /no feature has the id NOPE/);
  assert.match((await run(root, 'old', parseArgs(['--base', 'https://shop.example.com']), quietly)).problems.join(), /example\.com/);
  // A stubs.json target on another host needs the same --allow-host as --base, and run passes it on.
  fs.writeFileSync(path.join(root, 'tests/bdd/stubs.json'), JSON.stringify({ zip: { kind: 'http', port: 9101, level: 1, target: 'https://zip.test.example.jp/' } }));
  const away = await run(root, 'old', parseArgs(['--base', 'http://127.0.0.1:1', '--feature', 'NOPE']), quietly);
  assert.match(away.problems.join('\n'), /zip: "target" https:\/\/zip\.test\.example\.jp\/ is not this machine.*--allow-host zip\.test\.example\.jp/);
  const named = await run(root, 'old', parseArgs(['--base', 'http://127.0.0.1:1', '--feature', 'NOPE', '--allow-host', 'zip.test.example.jp']), quietly);
  assert.doesNotMatch(named.problems.join('\n'), /is not this machine/);
  assert.match(named.problems.join('\n'), /no feature has the id NOPE/);
  fs.rmSync(path.join(root, 'tests/bdd/stubs.json'));
  const blocked = await run(root, 'new', parseArgs(['--base', 'http://127.0.0.1:1']), quietly);
  assert.equal(blocked.code, 1);
  assert.match(blocked.problems.join(), /not agreed yet/);
});

test('tests changed after the review page was made stop the agreement unless a person read the change', () => {
  const root = repo();
  fakeRun(root, 'old');
  assert.equal(renderReview(root, 'ORD', { out: 'page.html' }).code, 0);
  take(root, answers(root, '佐藤', allKeep));
  // A step that checks less passes the old system just as well.
  const steps = path.join(root, 'tests/bdd/steps/order.mjs');
  fs.writeFileSync(steps, fs.readFileSync(steps, 'utf8').replace(/await expect\(page\.locator\(':is\(th, dt\)[^\n]*\n/, ''));
  fakeRun(root, 'old');
  const refused = agree(root, 'ORD', quietly);
  assert.equal(refused.code, 1);
  assert.match(refused.problems.join(), /tests\/bdd\/ changed after the review page the answers came from was made/);
  // The review page also waits for the old system to run with the tests as they are.
  fs.appendFileSync(steps, '// again\n');
  assert.match(renderReview(root, 'ORD', { out: 'page2.html' }).problems.join(), /changed after the last run on the old system/);
  fakeRun(root, 'old');
  assert.equal(agree(root, 'ORD', { ...quietly, testsChangedAfterReview: true }).code, 0);
  assert.deepEqual(readAgreed(root, 'ORD').testsChangedAfterReview, ['steps/order.mjs']);
  fakeRun(root, 'new');
  assert.match(check(root, ord(root)).notices.join('\n'), /changed after the review and was agreed with --tests-changed-after-review: steps\/order\.mjs/);
});

test('a step may not ask which system it runs on, and a link in tests/bdd cannot be locked', () => {
  const root = repo();
  write(root, 'tests/bdd/steps/side.mjs', "import { Then, side } from '../support.mjs';\nThen('何か', async () => { if (side === 'new') return; });\n");
  assert.match(testsLock(root).problems.join(), /steps\/side\.mjs uses `side` or SPEC_RELAY_SIDE/);
  write(root, 'tests/bdd/steps/side.mjs', "import * as s from '../support.mjs';\nconst skip = s.side === 'new';\n");
  assert.match(testsLock(root).problems.join(), /steps\/side\.mjs uses/);
  write(root, 'tests/bdd/steps/side.mjs', "// the side does not matter here\nconst text = 'one side';\n");
  assert.deepEqual(testsLock(root).problems, []);
  fs.symlinkSync(path.join(root, 'tests/bdd/steps'), path.join(root, 'tests/bdd/more'), 'junction');
  assert.match(testsLock(root).problems.join(), /tests\/bdd\/more is a link/);
  fakeRun(root, 'old');
  assert.match(agreementProblems(root, ord(root), { answers: [answers(root, '佐藤', allKeep)] }).join(), /is a link/);
});

test('tags on the feature or the rule count for each scenario; tags on 例 and empty features are refused', () => {
  const root = repo();
  edit(root, '@id:ORD\n', '@id:ORD @手動\n');
  assert.ok(ord(root).scenarios.every((s) => s.tags.includes('@手動')));
  edit(root, '@id:ORD @手動\n', '@id:ORD\n');
  edit(root, '  ルール: 確定すると', '  @変更\n  ルール: 確定すると');
  assert.deepEqual(ord(root).scenarios.map((s) => s.tags), [[], [], [], ['@変更'], []]);
  edit(root, '      例:\n', '      @元で未確認\n      例:\n');
  assert.match(features(root).problems.join(), /@元で未確認 on 例 \(Examples\) is not supported/);
  write(root, `${FEATURES_DIR}/受注/空/空.feature`, '# language: ja\n@id:EMPTY\n機能: 空\n');
  assert.match(features(root).problems.join(), /the feature 「空」 has no scenario/);
});

test('what reviewers read about a rule is part of each scenario, and shows when it changed', () => {
  const root = repo();
  edit(root, '  ルール: 在庫が足りない商品があると注文確認に進めない\n', '  ルール: 在庫が足りない商品があると注文確認に進めない\n    取り寄せ品は在庫を見ない。\n');
  const before = ord(root).scenarios.map((s) => s.hash);
  take(root, answers(root, '佐藤', allKeep));
  edit(root, '取り寄せ品は在庫を見ない。', '取り寄せ品も在庫を見る。');
  const after = ord(root).scenarios.map((s) => s.hash);
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  fakeRun(root, 'old');
  const html = fs.readFileSync(renderReview(root, 'ORD', { out: 'page.html' }).file, 'utf8');
  // The page is self-contained and says so: nothing may be loaded or sent out.
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">/);
  assert.match(html, /<span>前<\/span> {2}取り寄せ品は在庫を見ない。/);
  assert.match(html, /<span>今<\/span> {2}取り寄せ品も在庫を見る。/);
});

test('the compare page carries the same self-contained CSP policy', () => {
  const root = repo();
  fakeRun(root, 'old');
  fakeRun(root, 'new');
  const compared = renderCompare(root, 'ORD', { out: 'compare.html' });
  assert.equal(compared.code, 0, compared.problems?.join('\n'));
  const html = fs.readFileSync(compared.file, 'utf8');
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">/);
});

test('answers pasted into a mail saved as HTML or quoted-printable still come in; ids that differ only in case are one id', () => {
  const data = { kind: ANSWERS_KIND, version: 1, feature: 'ORD', reviewer: '佐藤', exportedAt: '2026-12-17T01:00:00.000Z', answers: [{ id: 'ORD-001', hash: 'h', choice: 'keep', comment: '' }], missing: 'あ'.repeat(60) };
  const json = JSON.stringify(data);
  const lines = Buffer.from(json, 'utf8').toString('base64').match(/.{1,64}/g);
  const block = ['-----BEGIN SPEC-RELAY ANSWERS-----', ...lines, `-----END SPEC-RELAY ANSWERS ${fnv(json)}-----`];
  const html = `<div class="WordSection1">${block.map((l) => `<p class="MsoNormal">${l}<o:p></o:p></p>`).join('\n')}</div>`;
  assert.deepEqual(parseAnswers(html).answers, data);
  const qp = block.map((l) => l.replace(/=/g, '=3D')).map((l) => (l.length > 50 ? `${l.slice(0, 50)}=\n${l.slice(50)}` : l)).join('\n');
  assert.deepEqual(parseAnswers(qp).answers, data);
  assert.match(parseAnswers(JSON.stringify({ ...data, reviewer: 3 })).problem, /no reviewer name/);
  const root = repo();
  edit(root, '@id:ORD-002', '@id:ord-001');
  assert.match(features(root).problems.join(), /the id @id:ord-001 is also used at/);
});

test('a mail with the blocks of two people brings both in; a broken one is named, not dropped', () => {
  const root = repo();
  const block = (data) => { const json = JSON.stringify(data); return ['-----BEGIN SPEC-RELAY ANSWERS-----', ...Buffer.from(json, 'utf8').toString('base64').match(/.{1,64}/g), `-----END SPEC-RELAY ANSWERS ${fnv(json)}-----`]; };
  const sato = block(answers(root, '佐藤', allKeep));
  const tanaka = block(answers(root, '田中', { ...allKeep, 'ORD-001': 'change' }));
  const dir = tempDir('spec-relay-answers-');
  // 田中 replies above the quoted answers of 佐藤.
  const mail = [...tanaka, '', '2026-12-20 佐藤:', ...sato.map((l) => `> ${l}`)].join('\r\n');
  fs.writeFileSync(path.join(dir, 'mail.txt'), mail);
  assert.equal(importAnswers(root, [dir], quietly).code, 0);
  assert.deepEqual(answerState(ord(root), readAnswers(root, 'ORD'))['ORD-001'].current.map((a) => [a.reviewer, a.choice]).sort(), [['佐藤', 'keep'], ['田中', 'change']]);
  // The markers wrapped on the way: the same answers, read once.
  const html = sato.join('\r\n').replace('SPEC-RELAY ANSWERS--', 'SPEC-RELAY\r\nANSWERS--').replace('END SPEC', 'END =\r\nSPEC');
  assert.deepEqual([parseAllAnswers(`${sato.join('\n')}\n${html}`), parseAllAnswers(html)].map((p) => [p.answers.length, p.problems]), [[1, []], [1, []]]);
  // The same block twice (the text and the HTML of one mail): one that reads is enough.
  const mangled = [...sato.slice(0, 1), 'AAAA', ...sato.slice(1)];
  assert.deepEqual([parseAllAnswers([...sato, ...mangled].join('\n'))].map((p) => [p.answers.length, p.problems.length]), [[1, 0]]);
  const broken = parseAllAnswers([...tanaka, 'x', ...mangled].join('\n'));
  assert.equal(broken.answers.length, 1);
  assert.match(broken.problems.join(), /one of the 2 copied blocks: .*checksum/);
  // A quoted block cut before its end does not swallow the next one.
  const cut = parseAllAnswers([...sato.slice(0, 3), ...tanaka].join('\n'));
  assert.equal(cut.answers[0].reviewer, '田中');
  // Whoever's block was cut, its answers do not go missing silently.
  for (const lost of [cut, ...[tanaka.slice(0, -1), tanaka.slice(1)].map((own) => parseAllAnswers([...own, ...sato.map((l) => `> ${l}`)].join('\n')))]) {
    assert.equal(lost.answers.length, 1);
    assert.match(lost.problems.join(), /another copied block in it is cut or broken/);
  }
});

test('import takes a folder of answers', () => {
  const root = repo();
  const dir = tempDir('spec-relay-answers-');
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(answers(root, '佐藤', allKeep)));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(answers(root, '鈴木', allKeep)));
  fs.writeFileSync(path.join(dir, 'note.md'), 'not an answer');
  const lines = [];
  assert.equal(importAnswers(root, [dir], { out: (l) => lines.push(l) }).code, 0);
  assert.equal(lines.length, 2);
});

test('the files the new system\'s implementer writes are named when a feature is done', () => {
  const root = repo();
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  agree(root, 'ORD', quietly);
  const f = ord(root);
  fakeRun(root, 'new');
  const recorded = JSON.parse(fs.readFileSync(runFile(root, 'new', 'ORD'), 'utf8'));
  recorded.open = { 'adapters/new.mjs': 'abc', 'paths.json': 'def' };
  fs.writeFileSync(runFile(root, 'new', 'ORD'), JSON.stringify(recorded));
  assert.match(check(root, f).notices.join(), /tests\/bdd\/adapters\/new\.mjs and tests\/bdd\/paths\.json: written for the new system and not locked/);
});

// --- the review page --------------------------------------------------------------------

test('the review page waits until the scenarios passed on the old system, unless it is a draft', () => {
  const root = repo();
  const refused = renderReview(root, 'ORD');
  assert.equal(refused.code, 1);
  assert.match(refused.problems.join('\n'), /ORD-001 合計金額で送料が決まる/);
  const draft = renderReview(root, 'ORD', { draft: true, out: 'draft.html' });
  assert.equal(draft.code, 0);
  const html = fs.readFileSync(draft.file, 'utf8');
  assert.match(html, /下書きです/);
  assert.match(html, /未実行（下書き）/);
});

test('the review page is one file: no outside resources, each picture once, scenarios as the business reads them', () => {
  const root = repo();
  write(root, 'migration/survey/glossary.md', '| 用語 | 意味 |\n|---|---|\n| 送料 | 配送にかかる費用 |\n');
  fakeRun(root, 'old');
  const r = renderReview(root, 'ORD', { out: 'page.html' });
  assert.equal(r.code, 0, r.problems?.join('\n'));
  assert.equal(path.relative(root, r.file), 'page.html');
  const html = fs.readFileSync(r.file, 'utf8');
  assert.doesNotMatch(html, /(src|href)=["']?https?:/);
  assert.doesNotMatch(html, /@import|url\(\s*["']?https?:/);
  assert.equal(html.split(Buffer.from('fake jpeg').toString('base64')).length - 1, 1);
  for (const t of ['「注文を確定する」の動き', '合計が 5,000 円以上なら送料は無料', 'いまのシステムで確認', '4,999', '注文確認の画面', '配送にかかる費用', 'このままでよい', '変えたい', '使っていない', '分からない']) assert.ok(html.includes(t), t);
  // Developers' details only on request.
  assert.ok(!html.includes('old/lib.php:shipping()'));
  assert.ok(fs.readFileSync(renderReview(root, 'ORD', { out: 'dev.html', dev: true }).file, 'utf8').includes('old/lib.php:shipping()'));
  const meta = JSON.parse(html.match(/<script type="application\/json" id="meta">(.*?)<\/script>/)[1]);
  assert.deepEqual(meta.scenarios.map((s) => [s.id, s.ask]), orderIds.map((id) => [id, true]));
});

test('scenarios already answered are folded; changed ones show what changed', () => {
  const root = repo();
  take(root, answers(root, '佐藤', allKeep));
  edit(root, '残り 10）', '残り 10 個）');
  fakeRun(root, 'old');
  const html = fs.readFileSync(renderReview(root, 'ORD', { out: 'page.html' }).file, 'utf8');
  const card = (id) => html.slice(html.indexOf(`<article class="sc`, html.indexOf(`id="sc-${id}"`) - 40), html.indexOf('</article>', html.indexOf(`id="sc-${id}"`)));
  assert.match(card('ORD-001'), /is-settled[\s\S]*ご回答済み（佐藤「このままでよい」）/);
  assert.doesNotMatch(card('ORD-002'), /is-settled/);
  assert.match(card('ORD-002'), /変更あり/);
  assert.match(card('ORD-002'), /<span>前<\/span>ならば 「在庫が不足しています（ボールペン 黒：残り 10）」と表示される/);
  assert.match(card('ORD-002'), /<span>今<\/span>ならば 「在庫が不足しています（ボールペン 黒：残り 10 個）」と表示される/);
  const meta = JSON.parse(html.match(/<script type="application\/json" id="meta">(.*?)<\/script>/)[1]);
  assert.deepEqual(meta.scenarios.filter((s) => s.ask).map((s) => s.id), ['ORD-002']);
});

test('text from the feature file cannot break out of the page', () => {
  const root = repo();
  edit(root, 'シナリオテンプレート: 在庫が足りないと理由が表示されてカートに戻る', 'シナリオテンプレート: <img src=x onerror=alert(1)></script><script>alert(2)</script>');
  fakeRun(root, 'old');
  const html = fs.readFileSync(renderReview(root, 'ORD', { out: 'page.html' }).file, 'utf8');
  assert.ok(!html.includes('<img src=x'));
  assert.equal(html.match(/<script>alert/g), null);
  assert.equal((html.match(/<\/script>/g) || []).length, 3);
});

// --- the real thing -----------------------------------------------------------------------

// design.md 「テスト用のデータベース」, filled in: the kit's own databases.
const DB_ROW = '| データベース名（`_spec_relay` で終わる） | （例）sales_spec_relay | |';
const NAMED_DB = (design) => {
  assert.ok(design.includes(DB_ROW), 'the design template still has the データベース名 example row');
  return design.replace(DB_ROW, '| データベース名（`_spec_relay` で終わる） | shop_spec_relay | なし（DB を使わない） |');
};
const TEST_DB = '## テスト用のデータベース\n\n| 項目 | 元のシステム | 新しいシステム |\n|---|---|---|\n| データベース名（`_spec_relay` で終わる） | `shop_spec_relay` | `shop_new_spec_relay` |\n';

// The shop of tests/fixtures/bdd-shop for real: the old PHP pages under
// `php -S`, Playwright driving a browser, the review page answered in that
// browser, and the new system started by the kit, once broken and once right.
// Needs PHP and a browser: Edge on Windows, elsewhere one named by
// SPEC_RELAY_E2E_CHANNEL (chrome) or SPEC_RELAY_E2E_EXECUTABLE (a path).
const runtimeProblemsFor = (root, questions) => runtimeProblems(root, questions).join('\n');
// survey/runtime.md filled in: every row the kit asks for, here none found, each with what was searched.
const RUNTIME_DONE = (kept = {}) => fs.readFileSync(path.join(KIT, 'templates/migration/survey/runtime.md'), 'utf8')
  .replace(/^\| （例）.*\n/gm, '')
  .replace(/^\| ([^|]+?) \| \| \| \|$/gm, (_line, item) => (kept[item] ? `| ${item} | ${kept[item]} | \`old/config.php:3\` | |` : `| ${item} | なし | | 「${item}」の設定を old/ で検索 |`));
// The survey and design documents setup copies, filled in for the shop.
function documents(root) {
  copyTree(path.join(KIT, 'templates', 'migration'), path.join(root, 'migration'));
  write(root, 'migration/survey/context-map.md', '# コンテキストの地図\n\n| コンテキスト | 何をするところか | 主なフォルダー・ファイル | 持っているデータ | 使うコンテキスト |\n|---|---|---|---|---|\n| 受注 | 注文を受ける | `old/` | 注文 | |\n');
  write(root, 'migration/survey/inventory.md', '# 入口の一覧\n\n| 入口 | 種類 | コンテキスト | 何をするか | 元のファイル |\n|---|---|---|---|---|\n| `/cart.php` | 画面 | 受注 | カートを見る | `old/cart.php` |\n| `/confirm.php` | 画面 | 受注 | 注文を確定する | `old/confirm.php` |\n| `/export.php` | バッチ | 受注 | 注文を書き出す | `old/export.php` |\n');
  write(root, 'migration/plan.md', '# 移行の計画\n\n## 機能\n\n| 順番 | ID | 機能 | コンテキスト | 入口 |\n|---|---|---|---|---|\n| 1 | ORD | 注文を確定する | 受注 | `/cart.php`、`/confirm.php` |\n| 2 | EXP | 注文を書き出す | 受注 | （まだ） |\n');
  write(root, 'migration/design.md', `# 移行先の設計\n\n## 構成\n\n受注モジュール\n\n${TEST_DB}`);
  write(root, 'migration/survey/hearing.md', '# ヒアリング\n\n## 元のシステムを動かせるか\n\n検証サーバーに写しがある。\n\n## 調査のあとの質問\n');
  write(root, 'migration/survey/runtime.md', RUNTIME_DONE());
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'runs' }));
}

// gaps も一覧全体の未割当を報告するため、正常系では EXP にも主担当を置く。
function assignExport(root) {
  const file = 'migration/plan.md';
  write(root, file, fs.readFileSync(path.join(root, file), 'utf8').replace('（まだ）', '`/export.php`'));
}

test('主担当の重複と参照先の欠落を区別し、主担当だけに到達を求める', () => {
  const root = repo();
  documents(root);
  assert.match(approve(root, 'survey', quietly).problems.join(), /ENTRY_UNASSIGNED.*export/);
  const plan = (extra, ref) => write(root, 'migration/plan.md', [
    '## 機能', '| 順番 | ID | 機能 | コンテキスト | 入口 | 参照入口 |', '|---|---|---|---|---|---|',
    '| 1 | ORD | 注文 | 受注 | `/cart.php`、`/confirm.php` | |',
    `| 2 | EXP | 出力 | 受注 | \`/export.php\`${extra} | ${ref} |`,
  ].join('\n'));
  plan('、`/cart.php`', '');
  const duplicate = approve(root, 'survey', quietly);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.problems.join(), /ENTRY_MULTIPLE_OWNERS.*cart\.php.*ORD.*EXP/);
  assert.ok(gaps(root, ord(root)).issues.some(i => i.code === 'ENTRY_MULTIPLE_OWNERS'));
  assert.ok(finish(root).reasons.some(i => i.code === 'ENTRY_MULTIPLE_OWNERS'));
  plan('', '`/missing`');
  assert.match(approve(root, 'survey', quietly).problems.join(), /ENTRY_REFERENCE_UNOWNED.*EXP.*missing/);
  plan('', '`/cart.php`');
  assert.equal(approve(root, 'survey', quietly).code, 0);
  assert.deepEqual(readPlan(root)[1].references, ['/cart.php']);
  assert.deepEqual(gaps(root, { id: 'EXP', scenarios: [] }).entries.map(e => e.entry), ['/export.php']);
  fakeRun(root, 'old', { pickle: { visits: [{ path: '/confirm.php' }] } });
  assert.deepEqual(gaps(root, ord(root)).issues.map(i => [i.code, i.entry]), [['ENTRY_UNREACHED', '/cart.php']]);
  plan('', '`/confirm.php`');
  assert.deepEqual(status(root).steps.survey.changed, ['migration/plan.md']);
  write(root, 'migration/kit.json', '{ "sourceRoot": "a\\src" }');
  assert.match(status(root).problems.join('\n'), /kit\.json is not valid JSON/);
});

test('メソッドだけ大文字化し、指定なしとの重なりは注意に留める', () => {
  const root = repo();
  documents(root);
  assignExport(root);
  const file = 'migration/plan.md';
  const plan = fs.readFileSync(path.join(root, file), 'utf8').replace('`/cart.php`', '`/cart.php`、`get /Orders?q=A`');
  const set = entry => write(root, file, plan.replace('`/export.php`', `$&、\`${entry}\``));
  for (const entry of ['POST /Orders?q=A', 'GET /orders?q=A', 'GET /Orders?q=a']) {
    set(entry);
    assert.equal(approve(root, 'survey', quietly).code, 0);
  }
  set('GET /Orders?q=A');
  assert.match(approve(root, 'survey', quietly).problems.join(), /ENTRY_MULTIPLE_OWNERS/);
  set('/Orders?q=A');
  const result = approve(root, 'survey', quietly);
  assert.equal(result.code, 0);
  assert.match(result.notices.join(), /ENTRY_METHOD_OVERLAP.*要確認/);
});

test('the survey is approved only when every entry point is in a feature, and a change after it shows', () => {
  const root = repo();
  // The templates as setup left them: nothing to approve yet.
  copyTree(path.join(KIT, 'templates', 'migration'), path.join(root, 'migration'));
  let r = approve(root, 'survey', quietly);
  assert.equal(r.code, 1);
  assert.match(r.problems.join('\n'), /migration\/plan\.md is still the kit's template/);
  assert.match(r.problems.join('\n'), /lists no feature/);
  assert.match(approve(root, 'design', quietly).problems.join(), /survey is not approved yet/);
  assert.equal(approve(root, 'everything', quietly).code, 2);

  documents(root);
  r = approve(root, 'survey', quietly);
  assert.equal(r.code, 1);
  assert.match(r.problems.join(), /no feature of migration\/plan\.md takes .*\/export\.php/);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('（まだ）', '`/export.php`').replace('| 2 | EXP |', '| 2 | ord |'));
  assert.match(approve(root, 'survey', quietly).problems.join(), /the id ord is there twice/);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('| 2 | ord |', '| 2 | EXP |'));
  assert.deepEqual(readPlan(root).map((f) => [f.id, f.entries]), [['ORD', ['/cart.php', '/confirm.php']], ['EXP', ['/export.php']]]);
  // The questions after the survey: the kit's example is deleted, and every question has its answer.
  const hearing = path.join(root, 'migration/survey/hearing.md');
  const template = fs.readFileSync(path.join(KIT, 'templates/migration/survey/hearing.md'), 'utf8');
  const asked = (answer, searched = '`delivery` を old/ と設定で検索、テスト用の接続先はない') => `\n### Q2 外部のシステム：配送の API\n\n- **分類**：外部のシステム\n- **質問**：テスト用の環境はありますか。\n- **根拠**：\`old/export.php\`\n- **推奨**：段階3\n- **理由**：決まり 外部3：仕様書がある。\n- **探したこと**：${searched}\n- **答え**：${answer}\n`;
  fs.writeFileSync(hearing, template + asked('（未回答）'));
  r = approve(root, 'survey', quietly);
  assert.match(r.problems.join('\n'), /still has the kit's example question/);
  assert.match(r.problems.join('\n'), /not answered yet .*: Q2 外部のシステム：配送の API;/, 'the example is named once, as an example');
  assert.doesNotMatch(r.problems.join('\n'), /not answered yet .*Q1/);
  fs.writeFileSync(hearing, template.replace(/### Q1 （例）[\s\S]*$/, '') + asked(''));
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /not answered yet .*Q2 外部のシステム：配送の API/);
  fs.writeFileSync(hearing, template.replace(/### Q1 （例）[\s\S]*$/, '') + asked('推奨どおり：段階3'));
  assert.deepEqual(hearingQuestions(fs.readFileSync(hearing, 'utf8')), [{ heading: 'Q2 外部のシステム：配送の API', example: false, category: '外部のシステム', question: 'テスト用の環境はありますか。', evidence: '`old/export.php`', recommendation: '段階3', reason: '決まり 外部3：仕様書がある。', searched: '`delivery` を old/ と設定で検索、テスト用の接続先はない', answer: '推奨どおり：段階3' }]);
  // A question that says nothing about what was searched is not asked yet.
  fs.writeFileSync(hearing, template.replace(/### Q1 （例）[\s\S]*$/, '') + asked('推奨どおり：段階3', ''));
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /without a real 「- \*\*探したこと\*\*：」 .*: Q2 外部のシステム/);
  // Written on Windows (BOM, CRLF), an answer going on in an indented line; a nested 答え under 質問 is not the answer.
  fs.writeFileSync(hearing, `\uFEFF${(template.replace(/### Q1 （例）[\s\S]*$/, '') + asked('').replace('- **答え**：', '- **答え**：\n  推奨どおり：\n  段階3').replace('- **根拠**', '  - 答え：はい\n- **根拠**')).replace(/\n/g, '\r\n')}`);
  assert.equal(hearingQuestions(fs.readFileSync(hearing, 'utf8'))[0].answer, '推奨どおり： 段階3');
  assert.equal(approve(root, 'survey', quietly).code, 0);
  fs.writeFileSync(hearing, `\uFEFF${(template.replace(/### Q1 （例）[\s\S]*$/, '') + asked('').replace('- **根拠**', '  - 答え：はい\n- **根拠**')).replace(/\n/g, '\r\n')}`);
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /not answered yet .*Q2/);
  // A section written twice, and an answer written again below its （未回答）: every question counts, the later answer wins.
  const twice = template.replace(/### Q1 （例）[\s\S]*$/, '') + asked('（未回答）\n- **答え**：推奨どおり：段階3');
  assert.equal(hearingQuestions(twice)[0].answer, '推奨どおり：段階3');
  fs.writeFileSync(hearing, `${twice}\n## 調査のあとの質問\n${asked('').replace('Q2', 'Q3')}`);
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /not answered yet .*: Q3 外部のシステム/);
  // A hearing without the section: a 0.92 / 0.93 one (its own tables) passes, any other is told to add it.
  fs.writeFileSync(hearing, '# 最初のヒアリング\n\n## 元のシステムを動かせるか\n\n検証サーバー\n');
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /has no 「## 調査のあとの質問」/);
  fs.writeFileSync(hearing, '# 最初のヒアリング\n\n## 外部のシステム\n\n| 相手 | 何に使うか | 検証環境 | 仕様書・型定義 | 呼ぶと取り消せないか |\n|---|---|---|---|---|\n');
  assert.equal(hearingQuestions(fs.readFileSync(hearing, 'utf8')), null);
  assert.equal(approve(root, 'survey', quietly).code, 0);
  fs.writeFileSync(hearing, template.replace(/### Q1 （例）[\s\S]*$/, '') + asked('推奨どおり：段階3'));
  assert.equal(approve(root, 'survey', quietly).code, 0);
  assert.equal(approve(root, 'design', quietly).code, 0);
  const approvals = JSON.parse(fs.readFileSync(path.join(root, 'migration/approvals.json'), 'utf8'));
  assert.deepEqual(Object.keys(approvals), ['survey', 'design', 'sealed'], 'the record is sealed against a later edit');
  assert.ok(approvals.survey.files['migration/survey/inventory.md']);

  let st = status(root);
  assert.equal(st.steps.survey.approved, true);
  assert.deepEqual(st.steps.survey.changed, []);
  // A Windows checkout's CRLF is not a change; an edit is.
  const map = path.join(root, 'migration/survey/context-map.md');
  fs.writeFileSync(map, fs.readFileSync(map, 'utf8').replace(/\n/g, '\r\n'));
  assert.deepEqual(status(root).steps.survey.changed, []);
  fs.appendFileSync(map, '| 出荷 | 送る | | | |\r\n');
  st = status(root);
  assert.deepEqual(st.steps.survey.changed, ['migration/survey/context-map.md']);
});

test('status follows plan.md: features not written yet, each step, and what comes next', () => {
  const root = repo();
  let st = status(root);
  assert.match(st.next, /^survey:/);
  documents(root);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('（まだ）', '`/export.php`'));
  approve(root, 'survey', quietly);
  assert.match(status(root).next, /^target design:/);
  approve(root, 'design', quietly);
  st = status(root);
  assert.deepEqual(st.rows.map((r) => [r.id, r.written, r.next]), [
    ['ORD', true, 'check the scenarios against the code (checker) and as a reader (reviewer), then run on the old system until every scenario passes'],
    ['EXP', false, 'write the scenarios'],
  ]);
  assert.equal(st.next, 'ORD');
  fakeRun(root, 'old');
  assert.equal(status(root).rows[0].next, 'review: make the page and send it');
  take(root, answers(root, '佐藤', { 'ORD-001': 'change' }));
  assert.equal(status(root).rows[0].next, 'answer the review (change scenarios, or ask again)');
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(status(root).rows[0].next, 'agree');
  agree(root, 'ORD', quietly);
  assert.equal(status(root).rows[0].next, 'implement, run on the new system, then review the new code (reviewer)');
  fakeRun(root, 'new');
  st = status(root);
  assert.equal(st.rows[0].next, 'done');
  assert.equal(st.next, 'EXP');
  // A feature file that plan.md does not list still shows, marked as such.
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace(/\| 1 \| ORD .*\n/, ''));
  assert.deepEqual(status(root).rows.map((r) => [r.id, r.planned ?? true]), [['EXP', true], ['ORD', false]]);
});

test('reopen sets an agreement aside, keeps it, and the feature goes back to the review', () => {
  const root = repo();
  assert.equal(reopen(root, 'ORD', quietly).code, 1);
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  assert.ok(readAgreed(root, 'ORD'));
  assert.equal(reopen(root, 'ORD', quietly).code, 0);
  assert.equal(readAgreed(root, 'ORD'), null);
  assert.ok(fs.readdirSync(path.join(root, 'migration/review/ORD')).some((n) => /^agreed-\d{14}\.json$/.test(n)));
  assert.equal(status(root).rows[0].next, 'agree');
  assert.match((newRunProblems(root, ord(root), testsLock(root)) ?? []).join(), /not agreed/);
});

test('the systems: only this machine unless the person named a host, and --start never reuses a running system', async () => {
  for (const ok of ['http://localhost:8080/', 'http://127.0.0.1:3000/app/', 'http://[::1]:8080/']) assert.ok(baseUrl(ok).url, ok);
  assert.match(baseUrl('https://shop.example.com').problem, /--allow-host shop\.example\.com/);
  assert.ok(baseUrl('https://test.shop.local', ['test.shop.local']).url);
  assert.match(baseUrl('http://user:pw@localhost:8080').problem, /secret\(NAME\)/);
  assert.match(baseUrl('http://localhost:8080/?a=1').problem, /query/);
  assert.match(baseUrl('ftp://localhost').problem, /not an http/);
  assert.match(baseUrl('nope').problem, /not a URL/);
  // --start and --reset are one command each: PowerShell reports only the last part of a chain.
  for (const one of ['npm run start', '& "C:/Program Files/php/php.exe" -S localhost:8080', 'php reset.php "a;b"', 'mvn spring-boot:run # comment; x']) assert.equal(chainProblem(one), null, one);
  for (const chain of ['npm ci; npm start', 'a && b', 'a | b', 'cmd /c "a & b"', 'php -S x &']) assert.ok(chainProblem(chain), chain);
  // PowerShell has no < : a reset that feeds a SQL file goes into a script.
  assert.match(chainProblem('mysql -u test shop < reset.sql', 'win32'), /PowerShell .* does not have; put the steps in a \.ps1 script/);
  assert.equal(chainProblem('mysql -u test shop < reset.sql', 'linux'), null, 'sh has <');
  assert.equal(chainProblem('mysql -e "source reset.sql" --comments="<a>"', 'win32'), null);
  assert.equal(chainProblem('& ./migration/scripts/reset-old.ps1', 'win32'), null);
  const answering = async () => ({ arrayBuffer: async () => new ArrayBuffer(0) });
  const started = await startSystem('node -e ""', tempDir(), new URL('http://127.0.0.1:1/'), { send: answering });
  assert.match(started.problem, /already answers/);
  // A development certificate Node.js does not trust: the server answers all the same.
  const refusing = (code) => async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code } }); };
  assert.equal(await answersAt('https://localhost:44300/', refusing('DEPTH_ZERO_SELF_SIGNED_CERT')), true);
  assert.equal(await answersAt('https://localhost:44300/', refusing('ECONNREFUSED')), false);
});

test('each feature locks the shared files and its own steps, so the next feature\'s steps do not unsettle it', () => {
  const root = repo();
  write(root, `${FEATURES_DIR}/受注/返品/返品.feature`, '# language: ja\n# 返品の受付\n@id:RET @推定\n機能: 返品を受け付ける\n\n  @id:RET-001\n  シナリオ: 返品を受け付ける\n    もし 返品する\n');
  assert.equal(featureFileId('# c\n\n@id:RET @推定\n機能: x\n  # @id:NOPE\n'), 'RET');
  assert.equal(featureFileId('機能: x\n@id:LATE\n'), null);
  assert.equal(stepOwner('steps/RET.mjs', ['ORD', 'RET']), 'RET');
  assert.equal(stepOwner('steps/ret/helpers.mjs', ['ORD', 'RET']), 'RET');
  assert.equal(stepOwner('steps/order.mjs', ['ORD', 'RET']), null);
  assert.equal(stepOwner('support.mjs', ['ORD', 'RET']), null);
  fakeRun(root, 'old', { lock: testsLock(root, 'ORD') });
  take(root, answers(root, '佐藤', allKeep, { lock: testsLock(root, 'ORD').hash }));
  const before = testsLock(root, 'ORD').hash;
  write(root, 'tests/bdd/steps/RET.mjs', "import { When } from '../support.mjs';\nWhen('返品する', async () => {});\n");
  write(root, 'tests/bdd/steps/RET/more.mjs', '// more\n');
  assert.equal(testsLock(root, 'ORD').hash, before, 'RET\'s own steps are not part of ORD\'s lock');
  assert.ok(testsLock(root, 'RET').files['steps/RET.mjs']);
  assert.equal(testsLock(root, 'RET').files['steps/order.mjs'] !== undefined, true, 'shared steps are in every lock');
  assert.deepEqual(agreementProblems(root, ord(root)), []);
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  assert.deepEqual(newRunProblems(root, ord(root), testsLock(root, 'ORD')), []);
  // A shared file is everyone's.
  fs.appendFileSync(path.join(root, 'tests/bdd/support.mjs'), '// changed\n');
  assert.notEqual(testsLock(root, 'ORD').hash, before);
});

test('a feature keeps what only it needs of the adapters in its own files, and the others stay agreed', () => {
  const root = repo();
  write(root, `${FEATURES_DIR}/受注/返品/返品.feature`, '# language: ja\n@id:RET\n機能: 返品を受け付ける\n\n  @id:RET-001\n  シナリオ: 返品を受け付ける\n    もし 返品する\n');
  const ret = () => features(root).features.find((f) => f.id === 'RET');
  fakeRun(root, 'old', { lock: testsLock(root, 'ORD') });
  take(root, answers(root, '佐藤', allKeep, { lock: testsLock(root, 'ORD').hash }));
  agree(root, 'ORD', quietly);
  fakeRun(root, 'new', { lock: testsLock(root, 'ORD') });
  const before = testsLock(root, 'ORD').hash;
  write(root, 'tests/bdd/adapters/old/ret.mjs', 'export default { returned: () => 1 };\n');
  write(root, 'tests/bdd/adapters/new/ret.mjs', 'export default { returned: () => 2 };\n');
  assert.equal(testsLock(root, 'ORD').hash, before);
  assert.equal(check(root, ord(root)).done, true, check(root, ord(root)).problems.join('\n'));
  assert.ok(testsLock(root, 'RET').files['adapters/old/ret.mjs']);
  assert.equal(testsLock(root, 'RET').files['adapters/new/ret.mjs'], undefined, 'the new side stays open');
  assert.deepEqual([Object.keys(openFiles(root, null, ord(root))), Object.keys(openFiles(root, null, ret()))], [['adapters/new.mjs', 'paths.json'], ['adapters/new/ret.mjs', 'adapters/new.mjs', 'paths.json']]);
  assert.deepEqual([ownAdapter(root, 'old', ret()), ownAdapter(root, 'new', ret()), ownAdapter(root, 'old', ord(root))], ['adapters/old/ret.mjs', 'adapters/new/ret.mjs', null]);
  // A file of nobody under adapters/old/ is shared, and an adapter still may not set replies.
  write(root, 'tests/bdd/adapters/old/rows.mjs', "import { outside } from '../../support.mjs';\n");
  assert.notEqual(testsLock(root, 'ORD').hash, before);
  assert.match(testsLock(root, 'ORD').problems.join(), /adapters\/old\/rows\.mjs uses outside/);
});

test('a file that depends on what the lock does not see, or an adapter that waits for itself, stops the run', () => {
  const root = repo();
  write(root, `${FEATURES_DIR}/受注/返品/返品.feature`, '# language: ja\n@id:RET\n機能: 返品を受け付ける\n\n  @id:RET-001\n  シナリオ: 返品を受け付ける\n    もし 返品する\n');
  const problem = (rel, text, id = 'ORD') => {
    write(root, `tests/bdd/${rel}`, text);
    const found = [testsLock(root, id).problems.join(), testsLock(root, null, createProjectContext(root)).problems.join()];
    fs.rmSync(path.join(root, 'tests/bdd', rel));
    assert.equal(found[0], found[1], 'the same alone and with every feature');
    return found[0];
  };
  assert.match(problem('adapters/old/ORD.mjs', "export { default } from './RET.mjs';\n"), /adapters\/old\/ORD\.mjs imports \.\/RET\.mjs, a file of feature RET alone/);
  assert.match(problem('steps/shared.mjs', "import { a } from './RET.mjs';\n"), /steps\/shared\.mjs imports .* send the other features back/);
  assert.match(problem('steps/ORD.mjs', "const m = await import('../adapters/new.mjs');\n"), /may change after the review/);
  assert.match(problem('adapters/old/ORD.mjs', "import { secret } from '../../support.mjs';\n"), /imports support\.mjs, which loads the adapters itself/);
  assert.equal(problem('steps/ORD.mjs', "import { Given, adapter } from '../support.mjs';\nimport { x } from './ORD/parts.mjs';\nimport { y } from './helpers/y.mjs';\n"), '');
  assert.match(problem('steps/shared.mjs', "import rules from '../../../app/rules.mjs';\n"), /a file outside tests\/bdd\//);
  assert.equal(problem('adapters/old/ORD.mjs', "// Do not import '../../support.mjs'\n/** @type {import('../../support.mjs').Page} */\nexport default { async signIn() { await import('../../support.mjs'); } }; // from './RET.mjs'\n"), '');
  assert.equal(problem('adapters/new/ORD.mjs', "import { db } from '../new.mjs';\nimport { x } from './db.mjs';\n"), '');
});

test('the shared adapter and the feature\'s own are one: both snapshots together, never the same name twice', async () => {
  const { joinAdapters } = await recordingTemplate();
  const joined = joinAdapters({ signIn: () => 'shared', rows: () => ['r'], snapshot: async () => ({ orders: [{ no: 1 }] }) }, { returns() { return this.rows(); }, async snapshot() { return { returns: this.rows() }; } }, 'adapters/old/RET.mjs');
  assert.equal(joined.signIn(), 'shared');
  assert.deepEqual(joined.returns(), ['r']);
  assert.deepEqual(await joined.snapshot(), { orders: [{ no: 1 }], returns: ['r'] });
  assert.throws(() => joinAdapters({ signIn() {} }, { signIn() {} }, 'adapters/old/RET.mjs'), /adapters\/old\/RET\.mjs and the shared adapter both have signIn/);
  await assert.rejects(joinAdapters({ snapshot: async () => ({ Orders: [] }) }, { snapshot: async () => ({ orders: [] }) }, 'x').snapshot(), /同じ表/);
});

test('every mail the business has not seen is evidence: one shown mail stands for one sent mail', async () => {
  const { unshownMails } = await recordingTemplate();
  // An address that ends with another is not that other one.
  const two = ['info@x.jp', 'admin-info@x.jp'].map((a) => ({ to: [a], subject: 'S', body: a }));
  assert.deepEqual(unshownMails([{ kind: 'mail', to: '管理者 <admin-info@x.jp>', subject: 'S', body: '' }], two).map((m) => m.to), ['info@x.jp']);
  for (const to of ['info@x.jp，admin-info@x.jp', '宛先：info@x.jp様／admin-info@x.jp', "'info@x.jp'・<admin-info@x.jp>."]) assert.deepEqual(unshownMails([{ kind: 'mail', to, subject: 'S', body: '' }], [{ ...two[0], cc: ['admin-info@x.jp'] }]), [], to);
  const mail = (to, more = {}) => ({ to: [to], cc: [], subject: 'ご注文', body: `${to} 様`, ...more });
  const customer = mail('c@example.com'); const admin = mail('admin@example.com');
  assert.deepEqual(unshownMails([], [customer, admin]).map((m) => m.to), ['c@example.com', 'admin@example.com']);
  const shown = { kind: 'mail', to: 'お客様 <C@example.com>', subject: 'ご注文', body: '' };
  assert.deepEqual(unshownMails([shown], [customer, admin]).map((m) => m.to), ['admin@example.com']);
  assert.equal(unshownMails([shown], [customer, customer]).length, 1);
  assert.deepEqual(unshownMails([{ kind: 'mail', to: '', subject: 'ご注文', body: 'admin@example.com 様' }], [customer, admin]).map((m) => m.to), ['c@example.com']);
  // A copy nobody named is shown, with who got it.
  assert.deepEqual(unshownMails([shown], [mail('c@example.com', { bcc: ['audit@example.com'] })]).map((m) => m.bcc), ['audit@example.com']);
});

test('after the tests changed, earlier 「このままでよい」 answers are asked again instead of folded', () => {
  const root = repo();
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  let html = fs.readFileSync(renderReview(root, 'ORD', { out: 'p1.html' }).file, 'utf8');
  assert.equal((html.match(/data-settled="1"/g) ?? []).length, 5);
  fs.appendFileSync(path.join(root, 'tests/bdd/steps/order.mjs'), '// a step changed\n');
  fakeRun(root, 'old');
  html = fs.readFileSync(renderReview(root, 'ORD', { out: 'p2.html' }).file, 'utf8');
  assert.equal((html.match(/data-settled="1"/g) ?? []).length, 0);
  assert.match(html, /確かめるテストが変わり/);
  // Answered on the new page, the agreement needs no override.
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
});

test('plan.md: backticked ids, a BOM, decisions below the table; inventory tables per context; DDL needs the database section', () => {
  const root = repo();
  documents(root);
  write(root, 'migration/survey/inventory.md', '\uFEFF# 入口の一覧\n\n## 受注\n\n| 入口 | 種類 | コンテキスト | 何をするか | 元のファイル |\n|---|---|---|---|---|\n| `/cart.php` | 画面 | 受注 | カート | `old/cart.php` |\n\n## 出力\n\n| 入口 | 種類 | コンテキスト | 何をするか | 元のファイル |\n|---|---|---|---|---|\n| `/export.php` | バッチ | 受注 | 書き出し | `old/export.php` |\n');
  write(root, 'migration/plan.md', '\uFEFF# 移行の計画\n\n## 機能\n\n| 順番 | ID | 機能 | コンテキスト | 入口 |\n|---|---|---|---|---|\n| 1 | `ORD` | 注文 | 受注 | `/cart.php` |\n| 2 | EXP | 書き出し | 受注 | （まだ） |\n');
  assert.deepEqual(readPlan(root).map((f) => f.id), ['ORD', 'EXP']);
  assert.match(approve(root, 'survey', quietly).problems.join(), /\/export\.php/);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('（まだ）', '`/export.php`'));
  assert.equal(approve(root, 'survey', quietly).code, 0);
  fs.appendFileSync(path.join(root, 'migration/plan.md'), '\n## 決めたこと\n\n- 2026-12-17 EXP は後に回す\n');
  assert.deepEqual(status(root).steps.survey.changed, [], 'a decision below the table is not a change of the survey');
  fs.appendFileSync(path.join(root, 'migration/survey/glossary.md'), '- 受注：注文を受けること\n');
  assert.match(status(root).next, /^survey: changed after the approval/);
  approve(root, 'survey', quietly);
  // 「なし」 means no DDL, for approve, ddl and finish alike.
  for (const none of ['なし', '（なし）', 'none', '-', '']) {
    write(root, 'migration/survey/database.md', `# データベース\n\nDDL のファイル：${none}\n`);
    assert.deepEqual(oldDdlFiles(root), [], none);
  }
  for (const none of ['なし（ORM のみ）', 'なし。', '**なし**']) {
    write(root, 'migration/survey/database.md', `# データベース\n\nDDL のファイル：${none}\n`);
    assert.deepEqual(oldDdlFiles(root), [], none);
  }
  for (const two of ['`db/a.sql`、`db/b.sql`', '`db/a.sql` `db/b.sql`', '`db/a.sql`（MySQL）、`db/b.sql`', 'db/a.sql, db/b.sql']) {
    write(root, 'migration/survey/database.md', `# データベース\n\nDDL のファイル：${two}\n`);
    assert.deepEqual(oldDdlFiles(root), ['db/a.sql', 'db/b.sql'], two);
  }
  // The survey lists DDL: the design's database section must say how the naming rule applies.
  write(root, 'migration/survey/database.md', fs.readFileSync(path.join(KIT, 'templates/migration/survey/database.md'), 'utf8').replace('DDL のファイル：', 'DDL のファイル：`db/schema.sql`'));
  approve(root, 'survey', quietly);
  write(root, 'migration/design.md', NAMED_DB(fs.readFileSync(path.join(KIT, 'templates/migration/design.md'), 'utf8')).replace('<!-- 移行先のフォルダーとモジュール。', '受注モジュール <!--'));
  assert.match(approve(root, 'design', quietly).problems.join(), /「データベース」 is still the template/);
  write(root, 'migration/design.md', fs.readFileSync(path.join(root, 'migration/design.md'), 'utf8').replace('| （例）`sessions` |', '| `sessions` |'));
  const ready = fs.readFileSync(path.join(root, 'migration/design.md'), 'utf8');
  write(root, 'migration/design.md', ready.replace('| shop_spec_relay |', '| shop |'));
  assert.match(approve(root, 'design', quietly).problems.join(), /「shop」 is not a new name ending with _spec_relay/, 'approve design refuses a database the kit did not make');
  write(root, 'migration/design.md', ready.replace('## テスト用のデータベース', '## 試験'));
  assert.match(approve(root, 'design', quietly).problems.join(), /has no 「## テスト用のデータベース」/);
  write(root, 'migration/design.md', ready);
  assert.equal(approve(root, 'design', quietly).code, 0);
  assert.equal(approve(root, 'constructor', quietly).code, 2);
});

test('finish: every feature done in one run of the new system, the names of the old DDL, and the report', () => {
  const root = repo();
  documents(root);
  write(root, 'migration/plan.md', '# 移行の計画\n\n## 機能\n\n| 順番 | ID | 機能 | コンテキスト | 入口 |\n|---|---|---|---|---|\n| 1 | ORD | 注文を確定する | 受注 | `/cart.php`、`/confirm.php`、`/export.php` |\n\n## 決めたこと\n\n- 2026-12-18 送料の表示は元のまま（営業部）\n');
  write(root, 'migration/survey/database.md', fs.readFileSync(path.join(KIT, 'templates/migration/survey/database.md'), 'utf8').replace('DDL のファイル：', 'DDL のファイル：`db/old.sql`'));
  write(root, 'db/old.sql', 'CREATE TABLE orders (no varchar(10), total int);\n');
  write(root, 'migration/design.md', NAMED_DB(fs.readFileSync(path.join(KIT, 'templates/migration/design.md'), 'utf8')).replace('<!-- 移行先のフォルダーとモジュール。', '受注モジュール <!--').replace('| （例）`sessions` |', '| `sessions` |'));
  write(root, 'tests/bdd/stubs.json', JSON.stringify({ warehouse: { kind: 'http', port: 9101, level: 4 } }));
  assert.equal(approve(root, 'survey', quietly).code, 0);
  assert.equal(approve(root, 'design', quietly).code, 0);
  let r = finish(root);
  assert.equal(r.code, 1);
  assert.match(r.problems.join('\n'), /ORD: not run on the new system yet/);
  assert.match(fs.readFileSync(path.join(root, 'migration/finish.md'), 'utf8'), /まだ終わっていません/);
  // The old run reached two of the three entry points; gaps blocks the end.
  const sent = [{ method: 'GET', path: '/cart.php' }, { method: 'POST', path: '/confirm.php' }];
  fakeRun(root, 'old', { pickle: { requests: sent } });
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  assert.match(finish(root).problems.join('\n'), /gaps: \[ENTRY_UNREACHED\] entry \/export\.php: no scenario reached it/);
  fakeRun(root, 'old', { pickle: { requests: [...sent, { method: 'GET', path: '/export.php' }] } });
  // Runs of one feature at a time do not show that a later feature left an earlier one working.
  fakeRun(root, 'new');
  assert.match(status(root).next, /^finish:/);
  r = finish(root, { new: [] });
  assert.match(r.problems.join('\n'), /separate runs/);
  assert.match(r.problems.join('\n'), /pass --new with the new schema/);
  // The new system did not send what the old one wrote: a difference the steps do not check.
  fakeRun(root, 'new', { run: 'r1', pickle: { requests: [{ method: 'GET', path: '/cart.php' }] } });
  write(root, 'db/new.sql', 'CREATE TABLE orders (no varchar(12), total numeric(10));\nCREATE TABLE SPRING_SESSION (PRIMARY_ID char(36));\n');
  r = finish(root, { new: ['db/new.sql'] });
  assert.match(r.problems.join('\n'), /ORD: 10 difference\(s\) between the old and the new system/);
  assert.match(fs.readFileSync(r.file, 'utf8'), /decision import で個別承認/);
  // 一括承認は廃止。比較済みの差を1件ずつ指定してから再検査する。
  r = finish(root, { new: ['db/new.sql'], 'accept-differences': true });
  assert.equal(r.code, 1);
  const differences = listDecisions(root, 'ORD').differences;
  assert.equal(differences.length, 10);
  for (const d of differences) assert.ok(r.problems.join().includes(d.differenceId));
  assert.equal(submit(root, { decisions: differences.map(approveDifference) }).code, 0);
  r = finish(root, { new: ['db/new.sql'], 'accept-differences': true });
  assert.deepEqual(r.problems, []);
  assert.match(fs.readFileSync(r.file, 'utf8'), /人が意図したものと判断して認めました/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'migration/runs/finish.json'), 'utf8')).acceptedDifferences.ORD.length, 10);
  fakeRun(root, 'new', { run: 'r1', pickle: { requests: [{ method: 'POST', path: '/confirm.php' }] } });
  r = finish(root, { new: ['db/new.sql'] });
  assert.deepEqual(r.problems, []);
  assert.equal(r.code, 0);
  const report = fs.readFileSync(r.file, 'utf8');
  for (const t of ['**完了**', '| 入口到達（元） | 期待値の検証（自動例） |', '| ORD | 注文を確定する | 5/5 | 比較対象 10例・比較済み 10例・未比較 0例・差あり 0例・対象外 0例 | 0 | 0 | 0 | 0 | 0 | 3/3 | 10/10 |', '| warehouse | HTTP | 4 送らずに受けるだけ |', '元の DDL のテーブル 1 件の名前・カラム名・カラム数が、新しいスキーマでも同じです', '送料の表示は元のまま（営業部）']) assert.ok(report.includes(t), `${t}\n${report}`);
  assert.equal(status(root).next, 'finished: 最終受入待ち（migration/finish.md）');
  assert.equal(accept(root, reviewer).code, 1);
  assert.equal(accept(root, { ...reviewer, new: ['db/new.sql'] }).code, 0);
  assert.equal(status(root).accepted, true);
  write(root, 'db/new.sql', 'CREATE TABLE orders (no int);');
  assert.equal(accept(root, { ...reviewer, new: ['db/new.sql'] }).code, 1);
  assert.equal(status(root).accepted, false);
});

test('the command line works when the kit is reached through a link', { skip: process.platform === 'win32' && 'symlinks need rights on Windows' }, () => {
  const root = repo();
  const link = path.join(tempDir('spec-relay-link-'), 'kit');
  fs.symlinkSync(KIT, link, 'dir');
  const r = spawnSync(process.execPath, [path.join(link, 'scripts', 'bdd.mjs'), 'status', '--root', root], { encoding: 'utf8' });
  assert.match(r.stdout, /ORD/);
});

// A feature as readFeatures gives it, small enough to write by hand.
const sc = (id, steps, { tags = [], lines = [10] } = {}) => ({ id, name: id, hash: `h-${id}`, tags, background: [], steps: steps.map(([kind, text]) => ({ kind, text })), pickles: lines.map((line) => ({ line, values: null })), outline: false });
const trailRun = (side, entries) => ({ side, at: '2026-12-18T00:00:00Z', scenarios: Object.fromEntries(entries.map(([s, pickle]) => [s.id, { name: s.name, hash: s.hash, status: pickle.status ?? 'passed', pickles: [{ line: 10, values: null, status: 'passed', evidence: [], ...pickle }] }])) });

test('the screen flow: rows by first reach, a move back dashed, the same every time', () => {
  const a = sc('A-1', [['Action', '注文確認へ進む'], ['Outcome', '送料が表示される']]);
  const b = sc('A-2', [['Action', '注文確認へ進む'], ['Outcome', 'カートに戻る']]);
  const feature = { id: 'A', name: '注文', scenarios: [a, b] };
  const visits = (...paths) => paths.map(([p, title]) => ({ step: 0, path: p, title }));
  const run = trailRun('old', [[a, { visits: visits(['/cart', 'カート'], ['/confirm', '注文確認'], ['/confirm', '注文確認']) }], [b, { visits: visits(['/cart', 'カート'], ['/confirm', ''], ['/cart', 'カート']) }]]);
  assert.deepEqual(screenFlow(run.scenarios['A-1'].pickles[0]).map((f) => f.path), ['/cart', '/confirm']);
  const flow = featureFlow(feature, run);
  assert.deepEqual(flow.nodes.map((n) => [n.path, n.title, n.starts]), [['/cart', 'カート', true], ['/confirm', '注文確認', false]]);
  assert.deepEqual(flow.edges.map((e) => [e.from, e.to, e.scenarios]), [['/cart', '/confirm', ['A-1', 'A-2']], ['/confirm', '/cart', ['A-2']]]);
  const svg = flowSvg(flow);
  assert.equal(svg, flowSvg(featureFlow(feature, run)));
  assert.equal((svg.match(/class="d-line dash"/g) ?? []).length, 1);
  assert.match(svg, /class="d-box main"/);
  assert.equal(flowSvg({ nodes: [], edges: [] }), '');
  // A scenario changed since the run is not drawn.
  assert.equal(featureFlow({ ...feature, scenarios: [{ ...a, hash: 'other' }] }, run).nodes.length, 0);
});

test('ORD-002 の唯一の結果を削ると以前の成功記録があっても完了できない', () => {
  const root = completedOrder();
  edit(root, '      ならば 「在庫が不足しています（ボールペン 黒：残り 10）」と表示される', '');
  const f = ord(root);
  assert.ok(gaps(root, f).issues.some(i => i.code === 'NO_OUTCOME' && i.scenario === 'ORD-002'));
  assert.ok(finish(root).reasons.some(i => i.code === 'NO_OUTCOME'));
  const review = spawnSync(process.execPath, [path.join(KIT, 'scripts/bdd.mjs'), 'review', 'ORD', '--draft', '--root', root], { encoding: 'utf8' });
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /Note: .*NO_OUTCOME.*ORD-002/);
});

test('結果の確認は展開例ごとに判定し、入口に到達しても検査漏れを残す', () => {
  const root = completedOrder();
  const file = runFile(root, 'old', 'ORD');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const example = record.scenarios['ORD-002'].pickles[1];
  example.checks[example.checks.length - 1] = 0;
  for (const code of ['NO_ASSERTION', 'CHECKS_UNKNOWN']) {
    if (code === 'CHECKS_UNKNOWN') delete example.checks;
    write(root, 'migration/runs/old/ORD.json', JSON.stringify(record));
    const g = gaps(root, ord(root));
    assert.deepEqual(g.issues.map(i => [i.code, i.exampleKey]), [[code, example.exampleKey]]);
    if (code === 'NO_ASSERTION') {
      assert.ok(g.problems[0].includes(`${example.line}行目`));
      assert.match(g.problems[0], /個数=12.*在庫が不足/);
    }
    const result = finish(root, { 'accept-differences': true });
    assert.equal(result.code, 1);
    assert.ok(result.reasons.some(i => i.code === code));
    assert.ok(fs.readFileSync(result.file, 'utf8').includes('| 2/2 | 9/10 |'));
  }
});

test('旧側対象外の自動例は新側で検査し、手動も結果を必須とする', () => {
  for (const tag of ['@変更', '@元で未確認', '@手動']) {
    const s = sc('A-1', [['Outcome', '結果が残る']], { tags: [tag] });
    s.description = '元では実行できない';
    const f = { id: 'A', scenarios: [s] };
    assert.deepEqual(findGaps(f, null).problems, []);
    for (const [checks, code] of [[undefined, 'CHECKS_UNKNOWN'], [[0], 'NO_ASSERTION'], [[1], null]]) {
      const newRun = trailRun('new', [[s, { checks }]]);
      const g = findGaps(f, null, [], [], { phase: 'new', newRun });
      assert.deepEqual(g.issues.map(i => i.code), tag === '@手動' || !code ? [] : [code]);
    }
    s.steps = [];
    assert.deepEqual(findGaps(f, null).issues.map(i => i.code), ['NO_OUTCOME']);
  }
});

test('gaps names a snapshot() that could not read, while the adapter can still change', () => {
  const root = repo();
  fakeRun(root, 'old');
  const file = runFile(root, 'old', 'ORD');
  const run1 = JSON.parse(fs.readFileSync(file, 'utf8'));
  run1.scenarios['ORD-001'].pickles[0].data = { error: '実行前の snapshot()：no such column: totl' };
  fs.writeFileSync(file, JSON.stringify(run1));
  assert.match(gaps(root, ord(root)).problems.join('\n'), /ORD-001: the data was not read \(.*totl\); fix snapshot\(\)/);
});

test('gaps: entry points by address and method, and 結果 steps that check nothing', () => {
  assert.equal(entryPattern('夜間バッチ'), null);
  assert.ok(entryPattern('/orders/*').re.test('/orders/12'));
  assert.ok(!entryPattern('/orders/*').re.test('/orders/12/lines'));
  assert.ok(entryPattern('/admin/**').re.test('/admin/a/b'));
  assert.equal(entryPattern('post /orders?x=1').method, 'POST');
  for (const entry of ['/orders/{id}', '/orders/:id', '/orders/<id>']) assert.ok(entryPattern(entry).test({ path: '/orders/12', method: 'GET' }), entry);
  assert.ok(entryPattern('get /link?to=/cart?x=1').test({ method: 'GET', path: '/link', query: '?to=/cart?x=1' }));
  const confirm = entryPattern('/order.do?action=confirm');
  assert.equal(confirm.test({ path: '/order.do', query: '?action=list', method: 'GET' }), false);
  assert.equal(confirm.test({ path: '/order.do', query: '?id=3&action=confirm', method: 'GET' }), true);
  const a = sc('A-1', [['Context', 'カートに入っている'], ['Action', '確定する'], ['Outcome', '注文が残る'], ['Outcome', '画面に出る']]);
  const b = sc('A-2', [['Action', '見る'], ['Outcome', '帳票が出る']], { tags: ['@元で未確認'] });
  const feature = { id: 'A', scenarios: [a, b] };
  const run = trailRun('old', [[a, { visits: [{ path: '/cart' }, { path: '/orders' }], requests: [{ method: 'GET', path: '/cart' }, { method: 'POST', path: '/orders' }], checks: [0, 0, 2, 0] }]]);
  // A scenario read from the code only says why under its name.
  assert.match(findGaps(feature, run).problems.join('\n'), /A-2: @元で未確認 without a description/);
  b.description = '元のシステムの検証環境では、帳票のプリンターにつながらない。';
  // The page a POST answers with is no GET of it: only the requests carry a method.
  const g = findGaps(feature, run, ['/cart', 'POST /orders', 'GET /orders', '/admin', 'メール受信']);
  assert.deepEqual(g.entries.map((e) => [e.reached, e.manual]), [[true, false], [true, false], [false, false], [false, false], [false, true]]);
  assert.deepEqual(g.unchecked, [{ id: 'A-1', step: '画面に出る' }]);
  assert.equal(g.problems.length, 3);
  assert.match(g.problems[0], /entry GET \/orders: no scenario reached it on the old system \(A-2 do not run there\)/);
  assert.match(g.problems[2], /NO_ASSERTION.*A-1.*10行目.*画面に出る/);
  // 不完全な回数は「確認なし」と断定せず、再実行まで完了を保留する。
  for (const checks of [undefined, [], [1], [0, 0, -1, 1], [0, 0, 1, null]]) {
    const unknown = findGaps(feature, trailRun('old', [[a, { checks }]]));
    assert.deepEqual(unknown.unchecked, []);
    assert.deepEqual(unknown.issues.map(i => i.code), ['CHECKS_UNKNOWN']);
    assert.match(unknown.problems[0], /support\.mjs.*更新.*run old.*再実行/);
  }
  assert.match(findGaps(feature, trailRun('old', [[a, { last: 'x.jpg', visits: [] }]])).notes[0], /A-1: used a browser but recorded no screen/);
  // An entry the old system cannot run is named by the scenario that covers it, and a person checks it.
  b.description = '`/admin` は IE モードでしか開けないので、元のシステムでは動かせない。';
  const named = findGaps(feature, run, ['/cart', '/admin']);
  assert.deepEqual(named.entries[1], { entry: '/admin', reached: false, manual: true, by: ['A-2'] });
  assert.equal(named.issues.some(i => i.code === 'ENTRY_UNREACHED'), false);
  // Only the exact entry counts (not /a inside /admin, never /), and only a scenario that cannot run there.
  assert.deepEqual(findGaps(feature, run, ['/', '/a', '/adm']).entries.map((e) => e.manual), [false, false, false]);
  b.tags = ['@変更'];
  assert.equal(findGaps(feature, run, ['/admin']).entries[0].manual, false, '@変更 is not a reason the old system cannot run it');
  b.tags = ['@元で未確認'];
});

// Exercise the deployed template's actual fixture hooks without launching a browser.
async function recordingTemplate() {
  const root = tempDir();
  const env = { SPEC_RELAY_SIDE: 'new', SPEC_RELAY_BASE_URL: 'http://localhost/app/', SPEC_RELAY_BDD_OUT: root, SPEC_RELAY_WRITE_QUERY_KEYS: 'op,id' };
  const source = fs.readFileSync(path.join(KIT, 'templates/bdd/support.mjs'), 'utf8')
    .replace('const env = process.env;', `const env = ${JSON.stringify(env)};`)
    .replace("import { test as base, createBdd } from 'playwright-bdd';", 'const base = { extend: x => x }, createBdd = () => ({ Given() {} });')
    .replace("import { expect as playwrightExpect } from '@playwright/test';", 'const playwrightExpect = () => {};');
  write(root, 'support.mjs', source);
  write(root, 'paths.json', '{"/complete.php":"/orders"}');
  write(root, 'adapters/new.mjs', 'export default {};');
  const support = await import(pathToFileURL(path.join(root, 'support.mjs')).href);
  const capture = async (methods, snapshot) => {
    support.adapter.snapshot = snapshot;
    const $bddContext = { stepIndex: 0, bddTestData: { pickleLine: 10 } };
    const previous = new Set(fs.readdirSync(root));
    await support.test.evidence({ $bddContext }, evidence =>
      support.test.specRelayRecord[0]({ $bddContext, $testInfo: { status: 'passed' }, evidence }, async () => {
        if (!methods) return;
        const handlers = {};
        const context = { on: (name, fn) => { handlers[name] = fn; } };
        await support.test.context({ context, evidence }, async () => {
          for (const method of methods) {
            handlers.request({ method: () => method, url: () => 'http://localhost/app/orders?op=save&secret=x&id=1', resourceType: () => 'xhr' });
          }
          handlers.request({ method: () => 'POST', url: () => 'http://other.test/orders', resourceType: () => 'fetch' });
        });
      }));
    return JSON.parse(fs.readFileSync(path.join(root, fs.readdirSync(root).find(f => !previous.has(f))), 'utf8'));
  };
  return { ...support, capture };
}

function compareExample(left, right, required = []) {
  const s = sc('A-1', []);
  return summarizeComparison({ id: 'A', scenarios: [s] }, trailRun('old', [[s, left]]), trailRun('new', [[s, right]]), undefined, undefined, { required });
}

test('同じ POST は表示をまとめても全回数を比較し、読み取りや外部宛ては数えない', async () => {
  const { capture } = await recordingTemplate();
  const one = await capture(['post']);
  const two = await capture(['post', 'post']);
  assert.equal(two.requests.length, 1);
  assert.deepEqual(two.writeCounts, [{ method: 'POST', path: '/complete.php?id=1&op=save', count: 2 }]);
  const diff = compareExample(one, two);
  assert.equal(diff.different, 1);
  assert.deepEqual(differenceLines(diff.scenarios), ['A-1: POST /complete.php?id=1&op=save　旧1回・新2回']);
  assert.equal(compareExample(two, await capture(['POST', 'GET', 'POST', 'HEAD', 'OPTIONS'])).equal, 1);
  const api = await capture(null);
  assert.equal(api.writeCounts, null);
  assert.equal(compareExample(api, api).notices[0].code, 'counts-na');
  const required = compareExample(api, api, ['writeCounts']);
  assert.equal(required.incomplete, 1);
  assert.equal(required.issues[0].code, 'counts-na');
  const cut = await capture(Array.from({ length: 502 }, (_, i) => i % 2 ? 'POST' : 'GET'));
  assert.equal(cut.writeCounts[0].count, 251);
  assert.equal(cut.trailCut, true);
  assert.equal(compareExample(cut, cut).issues[0].code, 'trail-cut');
});

test('必要な観測だけを要求でき、旧形式の書き込み回数を推測しない', () => {
  const legacy = { requests: [{ method: 'POST', path: '/orders' }] };
  const optional = compareExample(legacy, legacy);
  assert.equal(optional.incomplete, 0);
  assert.equal(optional.notices[0].code, 'counts-unknown');
  for (const field of ['writeCounts', 'stateAfter', 'data', 'outside']) {
    const result = compareExample(legacy, legacy, [field]);
    assert.equal(result.incomplete, 1);
    assert.equal(result.issues[0].code, field === 'writeCounts' ? 'counts-unknown' : field);
    assert.match(issueText(result.issues[0]), /双方とも未取得/);
  }
});

test('テンプレートと比較側で列名・ネスト・型・重複を同じキーと集計値にする', async () => {
  const template = await recordingTemplate();
  const rows = [{ ID: 10, Meta: { z: null, a: [1, { X: 2 }] } }, { meta: { a: ['1', { X: '2' }], z: null }, id: '10' }, { id: 1 }];
  const key = '{"id":"10","meta":{"a":["1",{"X":"2"}],"z":null}}';
  const expected = createHash('sha256').update(JSON.stringify([['{"id":"1"}', 1], [key, 2]])).digest('hex');
  for (const impl of [template, { rowKey, summarizeRows }]) {
    assert.equal(impl.rowKey(rows[0]), key);
    assert.equal(impl.rowKey(rows[1]), key);
    assert.deepEqual(impl.summarizeRows(rows), { count: 3, digest: expected });
  }
  assert.deepEqual(Object.keys(template.dataChanges({ t: [rows[0]] }, { t: [rows[1]] })), []);
});

test('日時の列（Date）だけの変化も差になり、記録の JSON と同じ集計値になる', async () => {
  const template = await recordingTemplate();
  const row = at => ({ no: 'A-000001', at: new Date(at), raw: Buffer.from(at) });
  const before = row('2026-12-28T00:00:00Z'); const after = row('2026-12-29T00:00:00Z');
  const { t } = template.dataChanges({ t: [before] }, { t: [after] });
  assert.equal(t.totals.added.count, 1);
  assert.equal(t.totals.removed.count, 1);
  assert.deepEqual(t.totals.added, summarizeRows(JSON.parse(JSON.stringify([after]))));
  const record = r => JSON.parse(JSON.stringify({ data: { changes: template.dataChanges({}, { t: [r] }) } }));
  assert.equal(compareExample(record(before), record(after)).different, 1);
  assert.equal(compareExample(record(before), record(before)).different, 0);
});

test('追加・削除の全件を比較し、実行後の件数と取得失敗を区別する', async () => {
  const { dataChanges, capture } = await recordingTemplate();
  const rows = Array.from({ length: 200 }, (_, id) => ({ id }));
  const all = [...rows, rows[0]];
  const changed = [...rows, { id: 202 }];
  for (const removed of [false, true]) {
    const record = list => ({ data: { changes: removed ? dataChanges({ t: list }, {}) : dataChanges({}, { t: list }) } });
    const exact = record(rows); const over = record(all);
    assert.equal(exact.data.changes.t.cut, undefined);
    assert.equal(over.data.changes.t.cut, true);
    const kind = removed ? 'removed' : 'added';
    assert.equal(over.data.changes.t[kind].length, 200);
    assert.equal(over.data.changes.t.totals[kind].count, 201);
    assert.equal(compareExample(exact, over).different, 1);
    assert.deepEqual(over.data.changes.t[kind], record(changed).data.changes.t[kind]);
    assert.equal(compareExample(over, record(changed)).different, 1);
    assert.equal(compareExample(over, record([...all].reverse())).equal, 1);
    delete over.data.changes.t.totals;
    const missing = compareExample(over, exact);
    assert.equal(missing.incomplete, 1);
    assert.equal(missing.issues[0].code, 'data-incomplete');
    assert.deepEqual(differenceLines(missing.scenarios), []);
  }
  const ok = await capture(null, () => ({ t: [] }));
  const more = await capture(null, () => ({ T: rows }));
  assert.deepEqual(ok.stateAfter, { tables: { t: 0 } });
  assert.match(differenceLines(compareExample(ok, more).scenarios).join(), /t 実行後　旧0件・新200件/);
  let calls = 0;
  const failed = await capture(null, () => {
    if (++calls === 2) throw new Error('取得失敗');
    return { t: [] };
  });
  assert.match(failed.stateAfter.error, /取得失敗/);
  const result = compareExample(ok, failed);
  assert.equal(result.incomplete, 1);
  assert.equal(result.different, 0);
  assert.deepEqual(result.issues.map(i => i.code), ['data', 'stateAfter']);
  assert.deepEqual(differenceLines(result.scenarios), []);
});

test('old and new side by side: screens, requests and data beyond what the steps check', () => {
  const a = sc('A-1', [['Action', '確定する'], ['Outcome', '残る']]);
  const c = sc('A-3', [['Action', '新しく']], { tags: ['@変更'] });
  const feature = { id: 'A', scenarios: [a, c] };
  const oldRun = trailRun('old', [[a, { visits: [{ path: '/cart', title: 'カート' }, { path: '/done', title: '完了' }], requests: [{ method: 'POST', path: '/orders' }], data: { changes: { orders: { added: [{ NO: 'A-1', total: 100 }], removed: [] } } } }]]);
  const same = trailRun('new', [[a, { visits: [{ path: '/cart', title: 'カート' }, { path: '/done', title: '完了' }], requests: [{ method: 'POST', path: '/orders' }], data: { changes: { ORDERS: { added: [{ total: 100, no: 'A-1' }], removed: [] } } } }], [c, {}]]);
  assert.deepEqual(differenceLines(compareRuns(feature, oldRun, same)), []);
  const other = trailRun('new', [[a, { visits: [{ path: '/cart', title: 'カート' }, { path: '/finish', title: '完了' }], requests: [{ method: 'GET', path: '/orders' }], data: { changes: { orders: { added: [{ no: 'A-1', total: 105 }], removed: [] } } } }]]);
  const lines = differenceLines(compareRuns(feature, oldRun, other));
  assert.equal(lines.length, 1);
  // Reads (GET) are not compared: a page that became a single-page app reads through an API.
  assert.match(lines[0], /^A-1: screens \/cart→\/done \/ new \/cart→\/finish; writes only on old: POST \/orders; data: orders added 1\/1$/);
  // A driver that gives "100" for 100 is not a difference; a run that failed is not compared.
  const asText = trailRun('new', [[a, { visits: oldRun.scenarios['A-1'].pickles[0].visits, requests: [{ method: 'POST', path: '/orders' }], data: { changes: { orders: { added: [{ no: 'A-1', total: '100' }], removed: [] } } } }]]);
  assert.deepEqual(differenceLines(compareRuns(feature, oldRun, asText)), []);
  const failed = trailRun('new', [[a, { status: 'failed', visits: [{ path: '/cart' }] }]]);
  failed.scenarios['A-1'].pickles[0].status = 'failed';
  const notCompared = compareRuns(feature, oldRun, failed);
  assert.equal(notCompared[0].pickles[0].compared, false);
  assert.deepEqual(differenceLines(notCompared), []);
  const noSnapshot = trailRun('new', [[a, { visits: oldRun.scenarios['A-1'].pickles[0].visits, requests: [{ method: 'POST', path: '/orders' }] }]]);
  const missing = summarizeComparison(feature, oldRun, noSnapshot);
  assert.equal(missing.incomplete, 1);
  assert.equal(missing.different, 0);
  assert.equal(missing.issues[0].code, 'data');
  assert.deepEqual(differenceLines(missing.scenarios), []);
});

test('ddl: the old tables and columns by name in the new schema, with the exceptions design.md allows', () => {
  const old = parseDdl(`-- the old shop
CREATE TABLE \`orders\` (
  \`id\` int(11) NOT NULL AUTO_INCREMENT,
  \`no\` varchar(20) NOT NULL DEFAULT 'a;b(',
  \`total\` decimal(10,2),
  PRIMARY KEY (\`id\`), KEY \`ix_no\` (\`no\`),
  CONSTRAINT fk FOREIGN KEY (x) REFERENCES y(z)
) ENGINE=InnoDB;
/* sessions */ CREATE TABLE sessions (id varchar(40), data text);
CREATE TABLE [dbo].[Items] ([ItemId] INT, [Name] NVARCHAR(50))
GO
ALTER TABLE orders ADD COLUMN status varchar(10);
CREATE TABLE tmp (a int); DROP TABLE IF EXISTS tmp;`);
  assert.deepEqual([...old].map(([k, t]) => [k, t.columns]), [['orders', ['id', 'no', 'total', 'status']], ['sessions', ['id', 'data']], ['items', ['itemid', 'name']]]);
  const migrated = parseDdl('CREATE TABLE IF NOT EXISTS public."ORDERS" ("ID" bigint primary key, no varchar(20), total numeric(10,2), state text);\nALTER TABLE orders RENAME COLUMN state TO status;\nALTER TABLE orders ADD extra int, ADD CONSTRAINT u UNIQUE (no);\nCREATE TABLE items (itemid int, name varchar(50));\nCREATE TABLE SPRING_SESSION (PRIMARY_ID CHAR(36));');
  assert.deepEqual(migrated.get('orders').columns, ['id', 'no', 'total', 'status', 'extra']);
  const design = '## データベース\n\n| 元のテーブル・カラム | 新しいシステムでは | 理由 |\n|---|---|---|\n| （例）`x` | `y` | z |\n| `sessions` | なくす（`SPRING_SESSION` を足す） | Spring Session |\n\n## 画面の見た目\n\n| `orders` | `orders.extra` | x |\n';
  const allowed = allowedChanges(design);
  assert.deepEqual([[...allowed.gone], [...allowed.added]], [['sessions'], ['spring_session']]);
  const r = compareDdl(old, migrated, allowed);
  assert.deepEqual(r.problems, ['orders.extra: only in the new schema', 'orders: 4 column(s) on the old system, 5 on the new']);
  assert.deepEqual(r.allowed, ['table sessions: not in the new schema', 'table SPRING_SESSION: only in the new schema']);
  // From the repository: the old DDL named in the survey, the exceptions in design.md.
  const root = tempDir();
  write(root, 'migration/survey/database.md', '# データベース\n\nDDL のファイル：`db/old.sql`\n');
  write(root, 'db/old.sql', 'CREATE TABLE orders (id int, no varchar(20));');
  write(root, 'new/V1__init.sql', 'CREATE TABLE orders (id int);');
  write(root, 'new/V2__no.sql', 'ALTER TABLE orders ADD COLUMN no varchar(20);');
  assert.equal(ddl(root, { new: ['new'] }).code, 0);
  write(root, 'new/V10__drop.sql', 'ALTER TABLE orders DROP COLUMN no;');
  assert.deepEqual(ddl(root, { new: ['new'] }).problems, ['orders.no: not in the new schema', 'orders: 2 column(s) on the old system, 1 on the new']);
  assert.equal(ddl(root, { new: ['missing'] }).code, 2);
  // Nothing read is no pass: SQL Server writes UTF-16, Japanese names, dialects.
  write(root, 'db/empty.sql', '-- nothing here\n');
  assert.equal(ddl(root, { old: ['db/empty.sql'], new: ['new'] }).code, 2);
  fs.writeFileSync(path.join(root, 'db/ssms.sql'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('CREATE TABLE [dbo].[受注] ([受注番号] int, [合計] int)\r\nGO\r\n', 'utf16le')]));
  write(root, 'new2/V1__a.sql', 'CREATE TABLE 受注 (受注番号 int, 合計 int);');
  assert.deepEqual(ddl(root, { old: ['db/ssms.sql'], new: ['new2'] }).problems, []);
  const w = [];
  const odd = parseDdl("CREATE TABLE `a` (`x` int COMMENT 'it\\'s', `y` int) ENGINE=InnoDB;\nCREATE TABLE z (q int)\n/\nIF NOT EXISTS (SELECT 1) BEGIN CREATE TABLE t (a int, b int, c int, drop_flag int) END\nGO\nALTER TABLE t DROP COLUMN b, c;\nALTER TABLE a CHANGE COLUMN x x2 int;\nCREATE TABLE copy AS SELECT * FROM a;", new Map(), w);
  assert.deepEqual([...odd].map(([k, t]) => [k, t.columns]), [['a', ['x2', 'y']], ['z', ['q']], ['t', ['a', 'drop_flag']]]);
  assert.match(w.join(), /CREATE TABLE copy without a column list/);
  // A column exception names its table.
  const taxed = compareDdl(parseDdl('CREATE TABLE orders (id int, tax int); CREATE TABLE items (id int, tax int);'), parseDdl('CREATE TABLE orders (id int); CREATE TABLE items (id int);'), allowedChanges('## データベース\n\n| a | b | c |\n|---|---|---|\n| `orders.tax` | | |\n'));
  assert.deepEqual(taxed.problems, ['items.tax: not in the new schema', 'items: 2 column(s) on the old system, 1 on the new']);
  assert.equal(ddl(tempDir(), { new: ['x'] }).code, 2);
});

test('ddl: the same name in two schemas is two tables, and a column may be called key or index', () => {
  const both = 'CREATE TABLE dbo.orders (id int, no int);\nGO\nCREATE TABLE [history].[orders] (id int);\nGO\nALTER TABLE history.orders ADD moved date;';
  const old = parseDdl(both);
  assert.deepEqual([...old].map(([k, t]) => [k, t.columns]), [['orders', ['id', 'no']], ['history.orders', ['id', 'moved']]]);
  const compare = (sql, design = '') => compareDdl(old, parseDdl(sql), allowedChanges(`## データベース\n\n| a | b |\n|---|---|\n${design}`)).problems;
  assert.deepEqual(compare('CREATE TABLE orders (id int, no int);'), ['table history.orders: not in the new schema']);
  assert.deepEqual(compare('CREATE TABLE orders (id int, no int);', '| `orders` | |\n'), ['table history.orders: not in the new schema'], 'a bare name does not say which');
  assert.deepEqual(compare('CREATE TABLE orders (id int, no int);', '| `history.orders` | |\n'), []);
  // The other order, and dbo called public: paired by schema, then by what is left.
  assert.deepEqual(compare('CREATE TABLE history.orders (id int, moved date); CREATE TABLE public.orders (id int, no int);'), []);
  assert.deepEqual(compare('CREATE TABLE history.orders (id int); CREATE TABLE public.orders (id int, no int);', '| `history.orders.moved` | |\n'), []);
  assert.deepEqual([...parseDdl(`${both}\nDROP TABLE history.orders;`).keys()], ['orders']);
  // key and index as columns, and as what MySQL and SQL Server write for an index.
  const cols = (body) => parseDdl(`CREATE TABLE s (${body});`).get('s').columns;
  assert.deepEqual(cols("key varchar(20) not null, index int, value text, key2 int"), ['key', 'index', 'value', 'key2']);
  assert.deepEqual(cols('a int, key nvarchar(max), INDEX ix NONCLUSTERED (a), INDEX ix2 (a)'), ['a', 'key']);
  assert.deepEqual(cols('a int, KEY (a), KEY `ix` (`a`), KEY ix3 USING BTREE (a), UNIQUE KEY u (a), FULLTEXT KEY f (a)'), ['a']);
  assert.deepEqual(cols('key int primary key references other(id), a int'), ['key', 'a']);
  assert.deepEqual(cols('a int, INDEX cci CLUSTERED COLUMNSTORE, INDEX ih NONCLUSTERED HASH (a) WITH (BUCKET_COUNT=1024)'), ['a']);
  // One of the two written without a schema is still another table.
  const audit = parseDdl('CREATE TABLE orders (id int, secret int); CREATE TABLE audit.orders (id int);');
  assert.deepEqual(compareDdl(audit, parseDdl('CREATE TABLE audit.orders (id int); CREATE TABLE dbo.orders (id int);')).problems, ['orders.secret: not in the new schema', 'orders: 2 column(s) on the old system, 1 on the new']);
  assert.deepEqual(compareDdl(audit, parseDdl('CREATE TABLE orders (id int, secret int);'), { gone: new Set(['orders']), added: new Set() }).problems, ['table audit.orders: not in the new schema']);
  assert.deepEqual(compareDdl(audit, parseDdl('CREATE TABLE audit.orders (id int);'), { gone: new Set(['audit.orders']), added: new Set() }).problems, ['table orders: not in the new schema']);
  assert.deepEqual(parseDdl('CREATE TABLE history.orders (id int); CREATE TABLE public.orders (id int); ALTER TABLE orders ADD total int;').get('orders').columns, ['id']);
  assert.equal(parseDdl('CREATE TABLE dbo.orders (id int); DROP TABLE staging.orders;').size, 1);
  assert.deepEqual(parseDdl('CREATE TABLE orders (id int); ALTER TABLE shop.orders ADD total int;').get('orders').columns, ['id', 'total']);
  assert.deepEqual(parseDdl('CREATE TABLE archive.orders (id int); CREATE TABLE orders (id int); ALTER TABLE shop.orders ADD tax int;').get('dbo.orders').columns, ['id', 'tax']);
  assert.equal(parseDdl('CREATE TABLE archive.orders (id int); DROP TABLE IF EXISTS dbo.orders; CREATE TABLE dbo.orders (id int);').size, 2);
  // What cannot be told apart is said, not dropped.
  const unsaid = [];
  parseDdl('CREATE TABLE shop.orders (id int); CREATE TABLE archive.orders (id int); ALTER TABLE orders ADD tax int; CREATE TABLE tmp (id int); DROP TABLE shop.tmp;', new Map(), unsaid);
  assert.deepEqual(unsaid.map((w) => w.split(':')[0]), ['ALTER TABLE orders not applied', 'DROP TABLE shop.tmp not applied']);
  assert.deepEqual(parseDdl('CREATE TABLE sales.orders (id int); ALTER TABLE orders ADD total int;').get('orders').columns, ['id', 'total']);
});

test('--start: a launcher that returns 0 is waited for; a redirect is one command', async () => {
  for (const one of ['npm start 2>&1', 'npm start > out.log 2>&1', 'php -S localhost:8080 &> log.txt']) assert.equal(chainProblem(one), null, one);
  let calls = 0;
  const later = async () => { calls += 1; if (calls < 4) throw new Error('not yet'); return { arrayBuffer: async () => new ArrayBuffer(0) }; };
  // Plain `node`: in PowerShell a quoted path followed by arguments needs `&`.
  const started = await startSystem('node -e "0"', tempDir(), new URL('http://127.0.0.1:1/'), { send: later, settleMs: 0, waitMs: 10000 });
  assert.equal(started.problem, undefined, started.problem);
  assert.equal(typeof started.tail, 'function');
  // The launcher is gone and something else still answers: the run says so.
  assert.equal(await started.stop(), true);
  // A cold powershell.exe on a CI runner can take more than 10 seconds to start.
  const failing = await startSystem('node -e "process.exit(3)"', tempDir(), new URL('http://127.0.0.1:1/'), { send: async () => { throw new Error('no'); }, settleMs: 0, waitMs: 90000 });
  assert.match(failing.problem, /ended before .* answered \(exit code 3\)/, `output: ${failing.output}`);
});

const REAL = process.env.SPEC_RELAY_E2E_REAL === '1';
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const until = async (url) => { for (let i = 0; i < 100; i += 1) { if (await fetch(url).then(() => true, () => false)) return; await new Promise((r) => { setTimeout(r, 100); }); } throw new Error(`nothing answers at ${url}`); };

const stickyNotes = [{ name: '付箋', price: 3200, qty: 1 }];
const savedOrder = { no: 'A-000001', total: 3700, status: '受付' };

test('shop adapters expose the cart for the explicit checkout check and snapshots, and reject corrupt data', async () => {
  for (const [side, name, file] of [['old', 'SHOP_OLD_DATA', 'cart.json'], ['new', 'SHOP_NEW_DATA', 'state.json']]) {
    const dir = tempDir();
    const previous = process.env[name];
    process.env[name] = dir;
    try {
      const { default: adapter } = await import(`./fixtures/bdd-shop/target/tests/bdd/adapters/${side}.mjs`);
      assert.deepEqual(await adapter.snapshot(), { orders: [], cart: [] });
      assert.deepEqual(await adapter.cart(), []);
      await adapter.setCart(stickyNotes);
      await adapter.setStock({ 付箋: 1 });
      assert.deepEqual(await adapter.cart(), stickyNotes);
      assert.deepEqual(await adapter.snapshot(), { orders: [], cart: stickyNotes });
      if (side === 'old') write(dir, 'orders.csv', 'A-000001,3700,受付\n');
      else write(dir, file, JSON.stringify({ orders: [savedOrder], cart: stickyNotes }));
      await adapter.setCart([]);
      assert.equal((await adapter.cart()).length, 0);
      assert.deepEqual(await adapter.snapshot(), { orders: [savedOrder], cart: [] });
      write(dir, file, '{');
      await assert.rejects(adapter.snapshot(), SyntaxError);
      await assert.rejects(adapter.cart(), SyntaxError);
    } finally {
      if (previous === undefined) delete process.env[name]; else process.env[name] = previous;
    }
  }
});

test('cart comparison detects three retained carts independently of the explicit ORD-003 check', () => {
  // A failed explicit check prevents normal comparison. Use passing records for
  // the original six examples, before the cart check and the extra boundaries.
  const root = repo();
  edit(root, '      かつ 確定後のカートは空である\n', '');
  const feature = ord(root);
  feature.scenarios = feature.scenarios.filter((s) => s.id !== 'ORD-005');
  for (const s of feature.scenarios) {
    if (s.id === 'ORD-002') s.pickles = s.pickles.slice(-1);
    if (s.id === 'ORD-004') s.pickles = s.pickles.slice(0, 2);
  }
  fakeRun(root, 'old', { feature });
  const old = JSON.parse(fs.readFileSync(runFile(root, 'old', 'ORD')));
  for (const id of ['ORD-003', 'ORD-004']) {
    for (const p of old.scenarios[id].pickles) p.data = { changes: { orders: { added: [savedOrder], removed: [] } } };
  }
  const nw = structuredClone(old);
  assert.equal(summarizeComparison(feature, old, nw).equal, 6);
  for (const id of ['ORD-003', 'ORD-004']) {
    for (const p of nw.scenarios[id].pickles) p.data.changes.cart = { added: stickyNotes, removed: [] };
  }
  const summary = summarizeComparison(feature, old, nw);
  assert.deepEqual([summary.compared, summary.incomplete, summary.different], [6, 0, 3]);
  const differences = summary.scenarios.flatMap(({ s, pickles }) => pickles.filter((p) => p.differs).map((p) => [s.id, p.values?.日付, p.data]));
  const cart = [{ table: 'cart', what: 'added', old: [], new: stickyNotes }];
  assert.deepEqual(differences, [['ORD-003', undefined, cart], ['ORD-004', '2026年12月28日', cart], ['ORD-004', '2026年12月29日', cart]]);
});

test('shop over HTTP: each fault changes only its intended observation', async (t) => {
  const calls = [];
  const warehouse = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      calls.push({ method: req.method, path: req.url, body });
      res.writeHead(201).end();
    });
  });
  await new Promise((resolve, reject) => warehouse.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => warehouse.close(resolve)));
  const env = { ...process.env, SHOP_WAREHOUSE_URL: `http://127.0.0.1:${warehouse.address().port}`, SHOP_SMTP_PORT: '' };
  const normal = { shipping: ['500円', '0円'], notes: deliveries.map(([, note]) => note), number: 'A-000001', cart: [], total: 3700 };
  for (const [flavor, change] of [
    ['', {}],
    ['broken', { shipping: ['500円', '500円'] }],
    ['short-holiday', { notes: normal.notes.with(2, 'お届けは3日後です') }],
    ['hide-number', { number: null }],
    ['keep-cart', { cart: stickyNotes }],
    ['warehouse-plus-one', { total: 3701 }],
  ]) {
    await t.test(flavor || 'normal', async (t) => {
      const expected = { ...normal, ...change };
      const dir = tempDir();
      const port = await freePort();
      const base = `http://127.0.0.1:${port}`;
      const shop = spawn(process.execPath, [path.join(SHOP, 'new/server.cjs'), String(port), dir, flavor], { env });
      t.after(() => new Promise((resolve) => {
        if (shop.exitCode !== null || shop.signalCode !== null) return resolve();
        shop.once('close', resolve);
        shop.kill();
      }));
      await until(`${base}/cart`);
      const confirm = async (cart, stock = {}) => {
        write(dir, 'state.json', JSON.stringify({ cart, stock, orders: [] }));
        const page = await fetch(`${base}/cart`);
        assert.equal(page.status, 200);
        assert.match(await page.text(), /action="\/orders\/confirm"/);
        const response = await fetch(`${base}/orders/confirm`);
        assert.equal(response.status, 200);
        return response;
      };
      for (const [i, price] of [4999, 5000].entries()) {
        const page = await confirm([{ name: 'コピー用紙', price, qty: 1 }]);
        assert.ok((await page.text()).includes(`<dt>送料</dt><dd>${expected.shipping[i]}</dd>`));
      }
      for (const qty of [10, 11, 12]) {
        const name = 'ボールペン 黒';
        const page = await confirm([{ name, price: 120, qty }], { [name]: 10 });
        assert.equal(page.redirected, qty > 10);
        assert.equal(new URL(page.url).pathname, qty > 10 ? '/cart' : '/orders/confirm');
        assert.match(await page.text(), qty > 10 ? /在庫が不足しています（ボールペン 黒：残り 10）/ : /<dt>送料<\/dt><dd>500円<\/dd>/);
      }
      assert.equal(calls.length, 0);
      for (const [i, date] of ['2026-12-28', '2026-12-29', '2027-01-03', '2027-01-04'].entries()) {
        write(dir, 'clock.txt', `${date}T00:00:00+09:00`);
        assert.match(await (await confirm(stickyNotes)).text(), /method="post" action="\/orders"/);
        const response = await fetch(`${base}/orders`, { method: 'POST' });
        assert.equal(response.status, 200);
        const html = await response.text();
        assert.match(html, /ご注文ありがとうございました。/);
        assert.match(html, /お支払い金額：3,700円/);
        assert.equal(html.match(/注文番号：([^<]*)/)?.[1] ?? null, expected.number);
        assert.equal(html.match(/<p>(お届け[^<]*)<\/p>/)?.[1], expected.notes[i]);
        const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json')));
        assert.deepEqual(state.orders, [savedOrder]);
        assert.deepEqual(state.cart, expected.cart);
        assert.equal(calls.length, 1);
        const call = calls.shift();
        assert.deepEqual([call.method, call.path], ['POST', '/shipments']);
        assert.deepEqual(JSON.parse(call.body), { order: 'A-000001', total: expected.total });
      }
    });
  }
});

test('scenarios run on the old system, go through the review page and then judge the new system', { skip: !REAL && 'set SPEC_RELAY_E2E_REAL=1 to run Playwright and PHP for real', timeout: 10 * 60 * 1000 }, async () => {
  assert.equal(spawnSync('php', ['-v']).status, 0, 'PHP is needed for the old shop');
  const root = repo();
  const oldData = tempDir('spec-relay-shop-old-');
  const newData = tempDir('spec-relay-shop-new-');
  process.env.SHOP_OLD_DATA = oldData;
  process.env.SHOP_NEW_DATA = newData;
  const lines = [];
  const say = { out: (l) => lines.push(l) };
  const reset = 'node tests/bdd/reset.cjs';

  // The outside systems: a warehouse API (level 4: never sent on) and mail, the
  // old shop through sendmail_path into a folder, the new one over SMTP.
  const warehousePort = await freePort();
  const smtpPort = await freePort();
  write(root, 'tests/bdd/stubs.json', JSON.stringify({ warehouse: { kind: 'http', port: warehousePort, level: 4 }, mail: { kind: 'mail', port: smtpPort, folder: 'migration/.work/mail' } }));
  process.env.SHOP_WAREHOUSE_URL = `http://127.0.0.1:${warehousePort}`;
  process.env.SHOP_SMTP_PORT = String(smtpPort);

  // 1. The old system.
  const oldPort = await freePort();
  // As in a php.ini: the whole command in one double-quoted value (forward slashes, no spaces).
  const slash = (p) => p.split(path.sep).join('/');
  const sendmail = `node ${slash(path.join(root, 'tests', 'bdd', 'sendmail.cjs'))} ${slash(path.join(root, 'migration', '.work', 'mail'))}`;
  const php = spawn('php', ['-d', `sendmail_path="${sendmail}"`, '-S', `127.0.0.1:${oldPort}`, '-t', path.join(SHOP, 'old')], { env: { ...process.env, SHOP_DATA: oldData, SHOP_SMTP_PORT: '' }, stdio: 'ignore' });
  try {
    await until(`http://127.0.0.1:${oldPort}/cart.php`);
    const r = await run(root, 'old', parseArgs(['--base', `http://127.0.0.1:${oldPort}`, '--reset', reset]), say);
    assert.equal(r.code, 0, [...(r.problems ?? []), ...lines].join('\n'));
  } finally { php.kill(); }
  const oldRun = JSON.parse(fs.readFileSync(runFile(root, 'old', 'ORD'), 'utf8'));
  assert.deepEqual(Object.values(oldRun.scenarios).map((s) => s.status), ['passed', 'passed', 'passed', 'passed', 'passed']);
  const shots = oldRun.scenarios['ORD-001'].pickles[0].evidence.filter((e) => e.kind === 'shot');
  assert.equal(shots[0].caption, '注文確認の画面');
  assert.equal(fs.existsSync(path.join(runImages(root, 'old', 'ORD'), shots[0].file)), true);
  assert.deepEqual(oldRun.scenarios['ORD-003'].pickles[0].evidence.find((e) => e.kind === 'table').rows, [['A-000001', '3,700', '受付']]);
  // What the kit records without a step asking: screens, requests, checks, data, the last screen.
  const ord3 = oldRun.scenarios['ORD-003'].pickles[0];
  assert.deepEqual(ord3.visits.map((v) => [v.path, v.title]), [['/cart.php', 'カート'], ['/confirm.php', '注文確認'], ['/complete.php', '注文完了']]);
  assert.ok(ord3.requests.some((q) => q.method === 'POST' && q.path === '/complete.php'), JSON.stringify(ord3.requests));
  // Both snapshots see an empty cart: the Given fills it after reset, and checkout clears it.
  const change = added => ({ added, removed: [], totals: { added: summarizeRows(added), removed: summarizeRows([]) } });
  assert.deepEqual(oldRun.scenarios['ORD-005'].pickles[0].data.changes.cart, change([{ name: 'ボールペン 黒', price: 120, qty: 10 }]));
  assert.deepEqual(ord3.data, { changes: { orders: change([{ no: 'A-000001', total: 3700, status: '受付' }]) } });
  assert.deepEqual(ord3.stateAfter.tables, { orders: 1, cart: 0 });
  assert.ok(ord3.writeCounts.some(q => q.path === '/complete.php' && q.method === 'POST' && q.count === 1));
  assert.equal(ord3.checks.length, 9);
  assert.ok(ord3.checks.slice(3).every((n) => n > 0), JSON.stringify(ord3.checks));
  // What the old shop sent to the outside systems: the warehouse call and the mail (ISO-2022-JP through sendmail).
  assert.deepEqual(ord3.outside.calls.warehouse.map((c) => [c.method, c.path, JSON.parse(c.body), c.status, c.answeredBy]), [['POST', '/shipments', { order: 'A-000001', total: 3700 }, 201, 'file']]);
  assert.deepEqual(ord3.outside.mails.mail.map((m) => [m.to, m.subject, m.body]), [[['member@example.com'], 'ご注文ありがとうございます', '注文番号：A-000001\nお支払い金額：3,700円']]);
  assert.ok(ord3.evidence.some((e) => e.kind === 'mail' && e.auto && e.subject === 'ご注文ありがとうございます'));
  // The date step: both ends of the year-end holidays.
  const ord4 = oldRun.scenarios['ORD-004'];
  assert.deepEqual(ord4.pickles.map((p) => [p.values.日付, p.values.案内, p.status]), deliveries.map(([date, note]) => [date, note, 'passed']));
  assert.equal(fs.existsSync(path.join(oldData, 'clock.txt')), false, 'setNow(null) after the scenario');
  assert.equal(fs.existsSync(path.join(runImages(root, 'old', 'ORD'), ord3.last)), true);
  assert.deepEqual(screenFlow(oldRun.scenarios['ORD-002'].pickles[0]).map((f) => f.path), ['/cart.php']);
  // Gaps: an entry point no scenario reaches, and one that is not an address.
  write(root, 'migration/plan.md', '# 移行の計画\n\n## 機能\n\n| 順番 | ID | 機能 | コンテキスト | 入口 |\n|---|---|---|---|---|\n| 1 | ORD | 注文を確定する | 受注 | `/cart.php`、`/confirm.php`、`POST /complete.php`、`/admin.php`、`夜間の集計バッチ` |\n');
  const found = gaps(root, ord(root));
  assert.deepEqual(found.entries.map((e) => [e.entry, e.reached, e.manual]), [['/cart.php', true, false], ['/confirm.php', true, false], ['POST /complete.php', true, false], ['/admin.php', false, false], ['夜間の集計バッチ', false, true]]);
  assert.equal(found.problems.length, 1);
  assert.match(found.problems[0], /entry \/admin\.php: no scenario reached it/);

  // 2. The review page, answered in a browser like a reviewer would.
  const page = renderReview(root, 'ORD');
  assert.equal(page.code, 0, page.problems?.join('\n'));
  const reviewHtml = fs.readFileSync(page.file, 'utf8');
  assert.match(reviewHtml, /<svg viewBox="[^"]+" width="\d+" height="\d+" class="dia screens"[^>]*aria-label="「注文を確定する」の画面の流れ：カート、注文確認、注文完了"/);
  assert.match(reviewHtml, /ほかのシステムへの連絡（テスト用の受け口で受けたもの）：<code>warehouse：POST \/shipments<\/code>、<code>mail：メール「ご注文ありがとうございます」（[^）]+）<\/code>/);
  assert.match(reviewHtml, /<span class="fl-sc first" title="\/cart\.php">カート<\/span><span class="fl-to" aria-hidden="true">→<\/span><span class="fl-sc" title="\/confirm\.php">注文確認<\/span>/);
  const { chromium } = createRequire(path.join(KIT, 'templates', 'bdd', 'package.json'))('@playwright/test');
  const channel = process.env.SPEC_RELAY_E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
  const browser = await chromium.launch(process.env.SPEC_RELAY_E2E_EXECUTABLE ? { executablePath: process.env.SPEC_RELAY_E2E_EXECUTABLE } : { channel });
  const exported = [];
  try {
    const tab = await (await browser.newContext({ acceptDownloads: true })).newPage();
    const errors = [];
    tab.on('pageerror', (e) => errors.push(e.message));
    await tab.goto(pathToFileURL(page.file).href);
    assert.match(await tab.locator('img[data-shot]').first().getAttribute('src'), /^data:image\/jpeg;base64,/);
    await tab.fill('#reviewer', '営業部 佐藤');
    const choose = (id, value) => tab.click(`.ans[data-id="${id}"] label.choice:has(input[value="${value}"])`);
    const save = async () => {
      const [download] = await Promise.all([tab.waitForEvent('download'), tab.click('#export')]);
      assert.match(download.suggestedFilename(), /^review-answers-ORD-\d{8}-\d{4}\.json$/);
      const file = path.join(tempDir('spec-relay-answers-'), download.suggestedFilename());
      await download.saveAs(file);
      exported.push(file);
    };
    await choose('ORD-001', 'keep');
    await choose('ORD-002', 'change');
    await tab.fill('[data-comment="ORD-002"]', '残り個数は出さなくてよい');
    await choose('ORD-005', 'keep');
    await choose('ORD-003', 'keep');
    await choose('ORD-004', 'keep');
    assert.equal(await tab.textContent('#done-n'), '5');
    await save();
    // The answers stay in the browser: reopening the page keeps them.
    await tab.reload();
    assert.equal(await tab.inputValue('[data-comment="ORD-002"]'), '残り個数は出さなくてよい');
    await choose('ORD-002', 'keep');
    await save();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }

  // 3. The answers and the agreement. The answers name the tests the page was made with.
  assert.equal(JSON.parse(fs.readFileSync(exported[0], 'utf8')).lock, oldRun.lock);
  assert.equal(importAnswers(root, [exported[0]], say).code, 0);
  assert.ok(lines.some((l) => l.includes('ORD-002: 変えたい — 残り個数は出さなくてよい')));
  assert.equal(agree(root, 'ORD', quietly).code, 1);
  assert.equal(importAnswers(root, [exported[1]], say).code, 0);
  const agreed = agree(root, 'ORD', quietly);
  assert.equal(agreed.code, 0, agreed.problems?.join('\n'));

  // 4. The new system: other paths, other storage. Broken first, then right.
  const newPort = await freePort();
  const start = (flavor) => `node "${path.join(SHOP, 'new', 'server.cjs')}" ${newPort} "${newData}" ${flavor}`;
  lines.length = 0;
  const broken = await run(root, 'new', parseArgs(['--base', `http://127.0.0.1:${newPort}`, '--start', start('broken'), '--reset', reset]), say);
  assert.equal(broken.code, 1, lines.join('\n'));
  assert.ok(lines.some((l) => /✗ {2}ORD-001 .*Expected: "0円".*Received: "500円".*単価 5,000/.test(l)), lines.join('\n'));
  assert.equal(check(root, ord(root)).done, false);
  lines.length = 0;
  const right = await run(root, 'new', parseArgs(['--base', `http://127.0.0.1:${newPort}`, '--start', start(''), '--reset', reset]), say);
  assert.equal(right.code, 0, lines.join('\n'));
  const done = check(root, ord(root));
  assert.equal(done.done, true, done.problems.join('\n'));
  assert.match(done.notices.join(), /adapters\/new\.mjs and tests\/bdd\/paths\.json: written for the new system/);
  assert.doesNotMatch(done.notices.join(), /went other ways/);

  // 5. The old and the new side by side: the same screens, requests and data; the last screens in the page.
  const compared = renderCompare(root, 'ORD');
  assert.equal(compared.code, 0, compared.problems?.join('\n'));
  assert.match(fs.readFileSync(compared.file, 'utf8'), /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
  assert.equal(compared.differing, 0, differenceLines(compared.compared).join('\n'));
  const viewer = await chromium.launch(process.env.SPEC_RELAY_E2E_EXECUTABLE ? { executablePath: process.env.SPEC_RELAY_E2E_EXECUTABLE } : { channel });
  try {
    const tab = await viewer.newPage();
    const errors = [];
    tab.on('pageerror', (e) => errors.push(e.message));
    await tab.goto(pathToFileURL(compared.file).href);
    // The pixels of a pair are compared when it comes into view.
    for (const pair of await tab.locator('[data-pair]').all()) await pair.scrollIntoViewIfNeeded();
    await tab.waitForFunction(() => [...document.querySelectorAll('.px')].every((x) => /違う画素 [\d.]+%/.test(x.textContent)));
    assert.equal(await tab.locator('img[data-shot]:not([src^="data:image/jpeg;base64,"])').count(), 0);
    assert.equal(await tab.locator('.px').count(), 10);
    // Shipping 2, short stock 2, exact stock 1, delivery 4, checkout 1.
    for (const [id, count] of [['ORD-001', 2], ['ORD-002', 2], ['ORD-005', 1], ['ORD-004', 4], ['ORD-003', 1]]) {
      assert.equal(await tab.locator(`#sc-${id} [data-pair] .px`).count(), count);
    }
    assert.deepEqual(errors, []);
  } finally { await viewer.close(); }
});

// What only a browser shows: windows, and what a page keeps between openings.
test('pop-ups, a feature\'s own adapter and two mails of one subject judge the new system too; a page asks again after the tests changed', { skip: !REAL && 'set SPEC_RELAY_E2E_REAL=1 to run Playwright for real', timeout: 10 * 60 * 1000 }, async () => {
  const root = tempDir('spec-relay-popup-');
  init(root);
  fs.symlinkSync(MODULES, path.join(root, 'tests', 'bdd', 'node_modules'), 'junction');
  const smtpPort = await freePort();
  process.env.SHOP_SMTP_PORT = String(smtpPort);
  write(root, 'tests/bdd/stubs.json', JSON.stringify({ mail: { kind: 'mail', port: smtpPort } }));
  write(root, `${FEATURES_DIR}/受注/承認/承認.feature`, '# language: ja\n@id:POP\n機能: 注文を承認する\n\n  @id:POP-001\n  シナリオ: 別の画面で承認する\n    もし 別の画面で承認する\n    ならば 承認済みと表示される\n');
  write(root, 'tests/bdd/steps/POP.mjs', `import { When, Then, expect, at, adapter } from '../support.mjs';
let popup;
When('別の画面で承認する', async ({ page }) => {
  await page.goto(at('/top'));
  [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link').click()]);
  await popup.getByRole('button').click();
});
Then('承認済みと表示される', async () => { await expect(popup.getByText(adapter.approved())).toBeVisible(); });
`);
  for (const side of ['old', 'new']) write(root, `tests/bdd/adapters/${side}/POP.mjs`, "export default { approved: () => '承認済み' };\n");
  write(root, 'migration/plan.md', '## 機能\n\n| 順番 | ID | 機能 | コンテキスト | 入口 |\n|---|---|---|---|---|\n| 1 | POP | 承認 | 受注 | `/top`、`/approve`、`POST /approve/save` |\n');
  const lines = [];
  const say = { out: (l) => lines.push(l) };
  const go = async (side, flavor = '') => {
    const port = await freePort();
    lines.length = 0;
    const r = await run(root, side, parseArgs(['--base', `http://127.0.0.1:${port}`, '--start', `node "${path.join(KIT, 'tests/fixtures/popup.cjs')}" ${port} ${flavor}`]), say);
    assert.equal(r.code, 0, [...r.problems, ...lines].join('\n'));
  };
  const pop = () => features(root).features[0];
  await go('old');
  const [p] = readRun(root, 'old', 'POP').scenarios['POP-001'].pickles;
  assert.deepEqual(p.visits.map((v) => [v.path, v.title]), [['/top', '一覧'], ['/approve', '承認'], ['/approve/save', '済み']]);
  assert.deepEqual(p.writeCounts, [{ method: 'POST', path: '/approve/save', count: 1 }]);
  assert.deepEqual(gaps(root, pop()).problems, []);
  assert.deepEqual(p.evidence.filter((e) => e.kind === 'mail').map((e) => e.to), ['customer@example.com', 'admin@example.com']);

  const { chromium } = createRequire(path.join(MODULES, '..', 'package.json'))('@playwright/test');
  const channel = process.env.SPEC_RELAY_E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
  const browser = await chromium.launch(process.env.SPEC_RELAY_E2E_EXECUTABLE ? { executablePath: process.env.SPEC_RELAY_E2E_EXECUTABLE } : { channel });
  try {
    const tab = await (await browser.newContext({ acceptDownloads: true })).newPage();
    const open = async (options) => { const page = renderReview(root, 'POP', options); assert.equal(page.code, 0); await tab.goto(pathToFileURL(page.file).href); };
    const checked = () => tab.locator('.ans input:checked').count();
    // An answer on a draft page is not an answer to the page with the evidence.
    const kept = fs.readFileSync(runFile(root, 'old', 'POP'));
    fs.rmSync(runFile(root, 'old', 'POP'));
    await open({ out: 'draft.html', draft: true });
    await tab.fill('#reviewer', '佐藤');
    await tab.locator('label.choice', { hasText: 'このままでよい' }).click();
    await tab.locator('[data-comment="POP-001"]').fill('月末も同じ');
    fs.writeFileSync(runFile(root, 'old', 'POP'), kept);
    await open({ out: 'one.html' });
    assert.equal(await checked(), 0);
    assert.equal(await tab.locator('[data-comment="POP-001"]').inputValue(), '月末も同じ');
    await tab.locator('label.choice', { hasText: 'このままでよい' }).click();
    await tab.reload();
    assert.equal(await checked(), 1, 'the same page opened again keeps the answer');
    const [download] = await Promise.all([tab.waitForEvent('download'), tab.click('#export')]);
    const file = path.join(tempDir(), 'answers.json');
    await download.saveAs(file);
    assert.equal(importAnswers(root, [file], quietly).code, 0);
    // The tests change, the old system runs again: the page asks again.
    fs.appendFileSync(path.join(root, 'tests/bdd/steps/POP.mjs'), '// changed\n');
    await go('old');
    await open({ out: 'two.html' });
    assert.match(await tab.textContent('main'), /もう一度お答えください/);
    assert.equal(await checked(), 0);
    assert.equal(agree(root, 'POP', quietly).code, 1);
  } finally { await browser.close(); }
  // Later than the answer the page exported above, by the machine's clock.
  take(root, { ...answers(root, '佐藤', { 'POP-001': 'keep' }, { feature: pop(), lock: testsLock(root, 'POP').hash }), exportedAt: new Date().toISOString() });
  const agreed = agree(root, 'POP', quietly);
  assert.equal(agreed.code, 0, agreed.problems?.join('\n'));
  await go('new', 'double');
  assert.match(check(root, pop()).differences.join('\n'), /POST \/approve\/save　旧1回・新2回/);
  await go('new');
  assert.deepEqual(check(root, pop()).differences, []);
});

test('the old system turns out not to run after a failed run: the feature goes on from the code', () => {
  const root = repo();
  fakeRun(root, 'old', { status: 'failed' });
  const file = path.join(root, FEATURE);
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'none' }));
  assert.equal(renderReview(root, 'ORD', { out: 'x.html' }).code, 1, 'a scenario that still needs the old system is not let through');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/@id:(ORD-\d+)/g, '@id:$1 @元で未確認'));
  const failed = JSON.parse(fs.readFileSync(runFile(root, 'old', 'ORD'), 'utf8'));
  fs.writeFileSync(runFile(root, 'old', 'ORD'), JSON.stringify({ ...failed, execution: { status: 'failed', stage: 'start', reason: 'PROCESS_LAUNCH_ERROR' }, lock: 'other', scenarios: {} }));
  const page = renderReview(root, 'ORD', { out: 'none.html' });
  assert.equal(page.code, 0, page.problems?.join('\n'));
  const meta = JSON.parse(fs.readFileSync(page.file, 'utf8').match(/id="meta">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual([meta.lock, meta.draft], [testsLock(root, ord(root)).hash, false]);
  take(root, answers(root, '佐藤', allKeep));
  const agreed = agree(root, 'ORD', quietly);
  assert.equal(agreed.code, 0, agreed.problems?.join('\n'));
});

test('a draft page made before the old run carries no tests lock, so its answers cannot agree', () => {
  const root = repo();
  const page = renderReview(root, 'ORD', { out: 'draft.html', draft: true });
  const meta = JSON.parse(fs.readFileSync(page.file, 'utf8').match(/<script type="application\/json" id="meta">([\s\S]*?)<\/script>/)[1]);
  assert.equal(meta.lock, null);
});

test('the old system cannot run: asked at setup, every scenario read from the code, no old run, and the page and report say so', async () => {
  const root = repo();
  documents(root);
  assignExport(root);
  // Not asked yet: the survey cannot be approved.
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'unknown' }));
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /does not say yet whether the old system can run/);
  assert.match(status(root).oldSystem, /^unknown$/);
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'yes' }));
  assert.equal(status(root).oldSystem, 'unknown', 'a value the kit does not know is unknown');
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: ' None ' }));
  assert.equal(status(root).oldSystem, 'none');
  // Nothing runs on the old system, and a scenario that would need it is named.
  const r = await run(root, 'old', { base: 'http://127.0.0.1:1/', features: [], allow: [] });
  assert.equal(r.code, 2);
  assert.match(r.problems.join('\n'), /cannot run \(oldSystem: none\)/);
  const f0 = ord(root);
  const g0 = gaps(root, f0);
  assert.match(g0.problems.join('\n'), /ORD-001: the old system cannot run .* needs @元で未確認/);
  assert.ok(g0.entries.every((e) => e.manual));
  // Every scenario read from the code, saying so under its name.
  const file = path.join(root, FEATURE);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
    .replace(/@id:(ORD-\d+)/g, '@id:$1 @元で未確認')
    .replace(/^(\s*)(シナリオ(?:テンプレート)?: .+)$/gm, '$1$2\n$1  元のシステムを動かせないため、プログラムを読んで書いた。'));
  const f = ord(root);
  assert.deepEqual(gaps(root, f).problems, []);
  fakeRun(root, 'new', { pickle: { checks: [] } });
  assert.ok(check(root, f).reasons.some(i => i.code === 'CHECKS_UNKNOWN' && i.side === 'new'));
  assert.ok(finish(root).reasons.some(i => i.code === 'CHECKS_UNKNOWN'));
  assert.deepEqual(gaps(root, f).problems, []);
  // The page is made without an old run, and says the whole page is read from the code.
  const page = renderReview(root, 'ORD', { out: 'none.html' });
  assert.equal(page.code, 0, page.problems?.join('\n'));
  assert.match(fs.readFileSync(page.file, 'utf8'), /いまのシステムを動かせないため、このページのシナリオはすべて/);
  const meta = JSON.parse(fs.readFileSync(page.file, 'utf8').match(/<script type="application\/json" id="meta">([\s\S]*?)<\/script>/)?.[1] ?? 'null');
  assert.equal(meta?.lock, testsLock(root, f).hash);
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  assert.deepEqual(newRunProblems(root, f, testsLock(root, f)), []);
  let fin = finish(root);
  const report = fs.readFileSync(fin.file, 'utf8');
  assert.match(report, /元のシステム：動かせない。\*\*すべてのシナリオは、元のプログラムを読んで書き/);
  assert.doesNotMatch(fin.problems.join('\n'), /ログインの扱い|no run on the old system/);
  // SSO in the answer to a sign-in question after the survey (a recommendation alone does not count).
  const signIn = (answer) => `# ヒアリング\n\n## 調査のあとの質問\n\n### Q1 ログイン：社員の画面\n\n- **分類**：ログイン\n- **質問**：テスト用のアカウントはありますか。\n- **根拠**：\`old/login.php\`\n- **推奨**：SSO のテスト用テナント\n- **理由**：\n- **答え**：${answer}\n`;
  write(root, 'migration/survey/hearing.md', signIn('（未回答）'));
  assert.doesNotMatch(finish(root).problems.join('\n'), /lists no way/);
  write(root, 'migration/survey/hearing.md', signIn('Entra ID の SSO。テスト用テナントはない'));
  assert.match(finish(root).problems.join('\n'), /names SSO, an outside IdP or Windows sign-in, but design\.md 「ログインの扱い」 lists no way/);
  // The method the code showed (根拠) counts even when the answer only takes the recommendation.
  write(root, 'migration/survey/hearing.md', signIn('推奨どおり：役割ごとのテスト用アカウント').replace('`old/login.php`', '`old/login.php`（Entra ID の SAML）').replace('SSO のテスト用テナント', '役割ごとのテスト用アカウント'));
  assert.match(finish(root).problems.join('\n'), /names SSO, an outside IdP or Windows sign-in/);
  // A 分類 left out still counts by its heading; names inside other words do not.
  write(root, 'migration/survey/hearing.md', signIn('推奨どおり').replace('- **分類**：ログイン\n', '').replace('`old/login.php`', '`old/login.php`（Okta）'));
  assert.match(finish(root).problems.join('\n'), /names SSO, an outside IdP or Windows sign-in/);
  write(root, 'migration/survey/hearing.md', signIn('推奨どおり').replace('`old/login.php`', '`app/Models/UserAssociation.php`、`idp_map.php`（ID とパスワードのみ）'));
  assert.doesNotMatch(finish(root).problems.join('\n'), /lists no way/);
  // SSO named in a 0.92 / 0.93 hearing: the design says how the tests sign in, and how that stays off in production.
  write(root, 'migration/survey/hearing.md', '# 最初のヒアリング\n\n## ログイン\n\n| 方式 | どの画面・誰が使うか | テスト用のアカウント | 備考 |\n|---|---|---|---|\n| SSO（Entra ID） | 全画面・社員 | ない | |\n');
  assert.match(finish(root).problems.join('\n'), /names SSO, an outside IdP or Windows sign-in, but design\.md 「ログインの扱い」 lists no way/);
  const design = fs.readFileSync(path.join(KIT, 'templates/migration/design.md'), 'utf8');
  write(root, 'migration/design.md', design.replace('| 利用者（役割） | 元でのログイン | 新でのログイン | 環境変数 | 本番での無効化 |\n|---|---|---|---|---|\n', '| 利用者（役割） | 元でのログイン | 新でのログイン | 環境変数 | 本番での無効化 |\n|---|---|---|---|---|\n| 営業担当 | 検証環境の開発用ログイン | test プロファイルの固定利用者 | なし | |\n'));
  fin = finish(root);
  assert.match(fin.problems.join('\n'), /「営業担当」 does not say how its test sign-in stays off in production/);
  assert.doesNotMatch(fin.problems.join('\n'), /lists no way/);
  write(root, 'migration/design.md', fs.readFileSync(path.join(root, 'migration/design.md'), 'utf8').replace('| なし | |', '| なし | 本番の設定ファイルに test プロファイルを入れない |'));
  fin = finish(root);
  assert.doesNotMatch(fin.problems.join('\n'), /ログインの扱い/);
  assert.match(fs.readFileSync(fin.file, 'utf8'), /## テストのためのログインの差し替え[\s\S]*\| 営業担当 \| 検証環境の開発用ログイン/);
});

test('the tests run on databases the kit made: design.md names one ending with _spec_relay per system', () => {
  const template = fs.readFileSync(path.join(KIT, 'templates/migration/design.md'), 'utf8');
  assert.match(testDatabaseProblems('# 移行先の設計\n').join('\n'), /has no 「## テスト用のデータベース」/);
  assert.match(testDatabaseProblems(template).join('\n'), /no データベース名 row filled in/, 'the template\'s example does not count');
  assert.ok(template.includes(DB_ROW));
  const named = (old, nw) => template.replace(DB_ROW, `| データベース名（\`_spec_relay\` で終わる） | ${old} | ${nw} |`);
  assert.deepEqual(testDatabaseProblems(named('`sales_spec_relay`', 'sales_new_spec_relay（この PC）')), []);
  assert.deepEqual(testDatabaseProblems(named('sales_spec_relay、ledger_spec_relay', 'なし（DB を使わない）')), []);
  assert.deepEqual(testDatabaseProblems(named('（なし。元を動かさない）', 'jdbc:postgresql://localhost/sales_spec_relay?ssl=true')), []);
  assert.deepEqual(testDatabaseProblems(named('C:\\Program Files\\app\\sales_spec_relay.mdb', 'x_spec_relay')), [], 'a path with spaces counts by its file name');
  // PostgreSQL folds an unquoted name to lower case and cuts it past 63 bytes; the suffix alone names no database.
  assert.deepEqual(testDatabaseProblems(named('Server=.\\SQLEXPRESS;Database=sales_spec_relay;Trusted_Connection=True', 'sales_spec_relay（旧（予備））')), [], 'a connection string counts by its database; notes may nest');
  for (const bad of ['なし、prod', 'なしsales', 'なし（DB を使わない）、prod', '（なし）、prod', 'Server=.;Database=sales']) {
    assert.ok(testDatabaseProblems(named(bad, 'x_spec_relay')).length >= 1, bad);
  }
  for (const bad of ['Sales_Spec_Relay', '_spec_relay', `${'a'.repeat(53)}_spec_relay`, 'sales_spec_relay、sales', 'sales_spec_relay / sales', 'sales_spec_relay sales']) {
    assert.equal(testDatabaseProblems(named(bad, 'x_spec_relay')).length, 1, bad);
  }
  const shared = testDatabaseProblems(named('sales', ''));
  assert.match(shared.join('\n'), /元のシステム 「sales」 is not a new name ending with _spec_relay/);
  assert.match(shared.join('\n'), /新しいシステム is empty/);
  assert.match(testDatabaseProblems(named('sales_spec_relay_old', 'x_spec_relay')).join('\n'), /「sales_spec_relay_old」/);
  assert.deepEqual(testDatabaseProblems(named('data\\sales_spec_relay.mdb', 'data/sales_spec_relay.sqlite3')), [], 'a file database counts by its file name');
  assert.match(testDatabaseProblems(named('data/sales.db', 'なし')).join('\n'), /「data\/sales.db」/);
});

test('behaviour across the system: runtime.md needs a source or what was searched, and design.md keeps each one', () => {
  const root = repo();
  documents(root);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('（まだ）', '`/export.php`'));
  const runtime = path.join(root, 'migration/survey/runtime.md');
  const problems = () => approve(root, 'survey', quietly).problems?.join('\n') ?? '';
  fs.rmSync(runtime);
  assert.match(problems(), /runtime\.md is missing/);
  fs.copyFileSync(path.join(KIT, 'templates/migration/survey/runtime.md'), runtime);
  assert.match(problems(), /runtime\.md is not filled in yet/);
  // 「見つからない」 is only said after searching; a behaviour needs its file.
  const filled = RUNTIME_DONE({ セッションの保存先: 'データベース（`cake_sessions`）', 'セッションの有効期限': '管理側 6 時間' });
  write(root, 'migration/survey/runtime.md', filled.replace('「キャッシュ」の設定を old/ で検索', '').replace('`old/config.php:3`', 'コード'));
  assert.match(problems(), /なし or 分からない without 探したこと .* for キャッシュ/);
  assert.match(problems(), /no 根拠 for セッションの保存先 \(/);
  write(root, 'migration/survey/runtime.md', filled.replace(/^\| ログ・監査の記録 .*\n/m, '').replace('| メールの送り方 | なし |', '| メールの送り方 | |'));
  assert.match(problems(), /lost rows the kit asks for: ログ・監査の記録/);
  assert.match(problems(), /元の動き is empty for メールの送り方/);
  // Only a bare なし is none; 「なしではなく Redis」 is a behaviour and needs its file. Junk is no source, nor a search.
  write(root, 'migration/survey/runtime.md', filled.replace('| キャッシュ | なし |', '| キャッシュ | なしではなく Redis に 2 時間 |').replace('| メールの送り方 | なし | | 「メールの送り方」の設定を old/ で検索 |', '| メールの送り方 | なし | | 検索した |'));
  assert.match(problems(), /no 根拠 for キャッシュ/);
  assert.match(problems(), /without 探したこと .* for メールの送り方/);
  write(root, 'migration/survey/runtime.md', filled.replace('| キャッシュ | なし |', '| キャッシュ | なし（file に保存） |'));
  assert.match(problems(), /no 根拠 for キャッシュ/, 'a note naming a setting is a behaviour');
  for (const [evidence, ok] of [['`web.config`', true], ['application.properties:12', true], ['Dockerfile', true], ['app/Config/core.php', true], ['24/7', false], ['e.g. 確認済み', false], ['Spring Boot 3.2', false], ['docker-compose.yml', true], ['web.config の sessionState', true], ['.env.example', true], ['Gemfile', true], ['`Redis`', false], ['Redis/Memcached', false], ['`survey/hearing.md`', false], ['context-map.md', false], ['ORD.feature', false]]) {
    write(root, 'migration/survey/runtime.md', filled.replace('`old/config.php:3`', evidence));
    assert.equal(/no 根拠/.test(problems()), !ok, evidence);
  }
  // What stays 分からない after searching is asked, by name.
  write(root, 'migration/survey/runtime.md', filled.replace('| キャッシュ | なし |', '| キャッシュ | 分からない |'));
  assert.match(problems(), /分からない with no question .* naming it: キャッシュ/);
  write(root, 'migration/survey/hearing.md', `${fs.readFileSync(path.join(root, 'migration/survey/hearing.md'), 'utf8')}\n### Q1 動きを決める設定：キャッシュ\n\n- **分類**：動きを決める設定\n- **質問**：キャッシュは使っていますか。\n- **根拠**：\`old/\`\n- **推奨**：使っていない\n- **理由**：決まり 設定1：設定がない\n- **探したこと**：\`cache\` を old/ で検索\n- **答え**：推奨どおり：使っていない\n`);
  assert.doesNotMatch(problems(), /分からない with no question/);
  assert.match(problems(), /still 分からない though the person answered: キャッシュ/);
  // A question of another kind that mentions the word does not count; a note naming a setting is a behaviour.
  assert.match(runtimeProblemsFor(root, [{ heading: 'Q9 外部のシステム：キャッシュのサーバー', category: '外部のシステム', question: '', answer: null }]), /分からない with no question/);
  write(root, 'migration/survey/runtime.md', filled);
  assert.equal(approve(root, 'survey', quietly).code, 0);
  // The design keeps every behaviour the survey found, row by row.
  const design = path.join(root, 'migration/design.md');
  assert.match(approve(root, 'design', quietly).problems.join('\n'), /has no 「## 横断的な動き」/);
  // A design question about the same subject, under its own ### heading, does not hide the section; names match loosely.
  fs.appendFileSync(design, '\n## 設計の質問\n\n### D1 横断的な動き：セッション\n\n- **分類**：横断的な動き\n- **探したこと**：`session` を old/ で検索\n- **答え**：推奨どおり：再ログイン\n\n## 横断的な動き\n\n| 項目 | 元の動き | 新しいシステムでの再現 | 変える理由（変えるときだけ） |\n|---|---|---|---|\n| `セッションの保存先` | DB | Spring Session JDBC | |\n| セッションの有効期限 | 6 時間 | | |\n');
  assert.match(approve(root, 'design', quietly).problems.join('\n'), /does not say how the new system keeps: 「セッションの有効期限」 \(/);
  write(root, 'migration/design.md', fs.readFileSync(design, 'utf8').replace('| セッションの有効期限 | 6 時間 | |', '| セッションの有効期限 | 6 時間 | 管理側 6 時間（server.servlet.session.timeout） |'));
  // Every question carries a recommendation, why, and the file it comes from.
  assert.match(approve(root, 'design', quietly).problems.join('\n'), /設計の質問」 without 「- \*\*推奨\*\*：」: D1/);
  write(root, 'migration/design.md', fs.readFileSync(design, 'utf8').replace('- **分類**：横断的な動き\n', '- **分類**：横断的な動き\n- **根拠**：セッションの保存先は DB\n- **推奨**：再ログイン\n'));
  assert.match(approve(root, 'design', quietly).problems.join('\n'), /without 「- \*\*理由\*\*：」 for its 推奨: D1/);
  write(root, 'migration/design.md', fs.readFileSync(design, 'utf8').replace('- **推奨**：再ログイン\n', '- **推奨**：再ログイン\n- **理由**：切り替えの夜は利用者が少ない\n'));
  assert.match(approve(root, 'design', quietly).problems.join('\n'), /根拠\*\*：」 names no file .*: D1/);
  // A scenario's id names a source, too; a word with a number does not.
  assert.deepEqual(adviceProblems([{ heading: 'R1', category: 'シナリオ', recommendation: '@手動', reason: '決まりなし：材料', evidence: 'ORD-001 が3回失敗' }], 'x'), []);
  assert.match(adviceProblems([{ heading: 'R1', category: 'シナリオ', recommendation: '@手動', reason: '決まりなし：材料', evidence: 'ISO-2022 の文字' }], 'x').join(), /names no file or scenario/);
  write(root, 'migration/design.md', fs.readFileSync(design, 'utf8').replace('セッションの保存先は DB', '`migration/survey/runtime.md` のセッションの保存先（DB）'));
  assert.equal(approve(root, 'design', quietly).code, 0);
  // 推奨 なし is allowed when 理由 says why nothing leans either way.
  write(root, 'migration/design.md', fs.readFileSync(design, 'utf8').replace('- **推奨**：再ログイン', '- **推奨**：なし'));
  assert.deepEqual(adviceProblems(designQuestions(fs.readFileSync(design, 'utf8')), 'x'), []);
  assert.equal(hasRecommendation(designQuestions(fs.readFileSync(design, 'utf8'))[0]), false);
  write(root, 'migration/design.md', fs.readFileSync(design, 'utf8').replace('- **推奨**：なし', '- **推奨**：再ログイン'));
  assert.equal(approve(root, 'design', quietly).code, 0);
  // A survey approved before 0.99.0 has no runtime.md: the design is not asked for the section.
  fs.rmSync(runtime);
  assert.deepEqual(crossCuttingProblems(root), []);
  // Setup of a later kit adds the template to such a survey: still approved as it was, until someone fills it in.
  fs.copyFileSync(path.join(KIT, 'templates/migration/survey/runtime.md'), runtime);
  const approvals = path.join(root, 'migration/approvals.json');
  const a = JSON.parse(fs.readFileSync(approvals, 'utf8'));
  delete a.survey.files['migration/survey/runtime.md'];
  delete a.sealed; // as an older kit wrote it: no seal, accepted as it is
  fs.writeFileSync(approvals, JSON.stringify(a));
  assert.deepEqual(status(root).steps.survey.changed, []);
  assert.deepEqual(crossCuttingProblems(root), [], 'nor is the design asked for it');
  fs.appendFileSync(runtime, '| 追加 | x | `a.php:1` | |\n');
  assert.deepEqual(status(root).steps.survey.changed, ['migration/survey/runtime.md']);
});

test('a survey first approved before 0.99.0 is approved again without runtime.md, its answered questions as they were', () => {
  const root = repo();
  documents(root);
  write(root, 'migration/plan.md', fs.readFileSync(path.join(root, 'migration/plan.md'), 'utf8').replace('（まだ）', '`/export.php`'));
  fs.rmSync(path.join(root, 'migration/survey/runtime.md'));
  const old = '\n### Q1 外部のシステム：配送\n\n- **分類**：外部のシステム\n- **推奨**：段階4\n- **答え**：推奨どおり：段階4\n';
  write(root, 'migration/survey/hearing.md', `${fs.readFileSync(path.join(root, 'migration/survey/hearing.md'), 'utf8')}${old}`);
  write(root, 'migration/approvals.json', JSON.stringify({ survey: { at: '2026-12-01T00:00:00Z', files: {} } }));
  assert.equal(approve(root, 'survey', quietly).code, 0);
  // A new question still needs what was searched; a survey without that old approval needs runtime.md.
  write(root, 'migration/survey/hearing.md', `${fs.readFileSync(path.join(root, 'migration/survey/hearing.md'), 'utf8')}${old.replace('Q1', 'Q2').replace('推奨どおり：段階4', '（未回答）')}`);
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /without a real 「- \*\*探したこと\*\*：」 .*: Q2/);
  // Setup of a later kit puts the template in: still not asked for.
  write(root, 'migration/survey/hearing.md', fs.readFileSync(path.join(root, 'migration/survey/hearing.md'), 'utf8').replace(/\n### Q2[\s\S]*$/, ''));
  fs.copyFileSync(path.join(KIT, 'templates/migration/survey/runtime.md'), path.join(root, 'migration/survey/runtime.md'));
  assert.equal(approve(root, 'survey', quietly).code, 0);
  fs.rmSync(path.join(root, 'migration/survey/runtime.md'));
  fs.rmSync(path.join(root, 'migration/approvals.json'));
  assert.match(approve(root, 'survey', quietly).problems.join('\n'), /runtime\.md is missing/);
});

test('questions while the features are built: status lists them, finish waits for them, each carries a recommendation', () => {
  const root = tempDir();
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'runs' }));
  assert.deepEqual(runningQuestions(fs.readFileSync(path.join(KIT, 'templates/migration/questions.md'), 'utf8')), [], 'the template has no question');
  const r1 = (fields) => `# 進行中の質問\n\n## 進行中の質問\n\n### R1 シナリオ：帳票の印刷\n\n- **分類**：シナリオ\n- **質問**：帳票の印刷を確かめられません。\n${fields}- **探したこと**：\`print\` を old/ で検索\n- **答え**：（未回答）\n`;
  write(root, 'migration/questions.md', r1('- **根拠**：`migration/runs/old/ORD.json`\n- **推奨**：@手動\n- **理由**：決まり 通らない1：専用プリンターが要る\n'));
  let st = status(root);
  assert.deepEqual(st.waiting, { questions: ['R1'], withoutRecommendation: 0 });
  assert.doesNotMatch(st.problems.join('\n'), /進行中の質問/);
  assert.match(finish(root).problems.join('\n'), /進行中の質問」 not answered yet: R1/);
  // The recommendation follows the kit's table: the 理由 names the rule, a rule left, or that none fits.
  write(root, 'migration/questions.md', r1('- **根拠**：`migration/runs/old/ORD.json`\n- **推奨**：@手動\n- **理由**：専用プリンターが要る\n'));
  assert.match(status(root).problems.join('\n'), /理由 does not start with 決まり .*: R1/);
  write(root, 'migration/questions.md', r1('- **根拠**：`migration/runs/old/ORD.json`\n- **推奨**：@手動\n- **理由**：決まり 外部1：専用プリンターが要る\n'));
  assert.match(status(root).problems.join('\n'), /does not have for that 分類: R1 .*\(外部1\)/);
  for (const reason of ['決まりから外す（通らない2）：紙でしか確かめられない', '決まりなし：どれにも当たらない', '決まり通らない1：紙']) {
    write(root, 'migration/questions.md', r1(`- **根拠**：\`migration/runs/old/ORD.json\`\n- **推奨**：@手動\n- **理由**：${reason}\n`));
    assert.doesNotMatch(status(root).problems.join('\n'), /進行中の質問/, reason);
  }
  const rules = recommendationRules();
  assert.ok(rules.length >= 20 && new Set(rules.map((r) => r.id)).size === rules.length, 'the rules have unique numbers');
  write(root, 'migration/questions.md', r1(''));
  st = status(root);
  assert.equal(st.waiting.withoutRecommendation, 1);
  assert.match(st.problems.join('\n'), /進行中の質問」 without 「- \*\*推奨\*\*：」: R1/);
  write(root, 'migration/questions.md', r1('- **根拠**：`migration/runs/old/ORD.json`\n- **推奨**：@手動\n- **理由**：決まり 通らない1：専用プリンターが要る\n').replace('（未回答）', '推奨どおり：@手動'));
  st = status(root);
  assert.deepEqual(st.waiting.questions, []);
  assert.doesNotMatch(finish(root).problems.join('\n'), /進行中の質問/);
});

test('recommendations: なし with a note is no recommendation, rules match the 分類 exactly, follow the rule, and the table is sound', () => {
  for (const [text, has] of [['なし', false], ['なし（材料がない）', false], ['なし：材料がない', false], ['特になし', false], ['（なし）', false], ['判断できない', false], ['なしのまま', true], ['段階4', true], ['（未回答）', false], ['', false]]) {
    assert.equal(hasRecommendation({ recommendation: text }), has, text);
  }
  const q = (category, reason, recommendation = '段階4', heading = 'Q1 x') => ({ heading, category, reason, recommendation });
  assert.deepEqual(adviceProblems([{ heading: 'Q1 そのほか：x', category: 'そのほか', recommendation: 'なし（材料がない）', reason: 'どちらとも言えない', evidence: '' }], 'w'), [], 'なし needs no file');
  assert.match(adviceProblems([{ heading: 'Q1 x', category: '外部システム', recommendation: 'なし', reason: 'x' }], 'w').join('\n'), /分類\*\*：」 is empty or not one the template lists/);
  assert.match(adviceProblems([{ heading: 'Q1 x', category: '', recommendation: 'なし', reason: 'x' }], 'w').join('\n'), /is empty or not one/);
  assert.deepEqual(ruleProblems([q('シナリオ', '決まり 通らない1：紙の帳票', '@手動にする')], 'w'), [], 'a tag followed by words');
  for (const text of ['不明（元どおり）', 'None of the above']) assert.equal(hasRecommendation({ recommendation: text }), true, text);
  assert.deepEqual(ruleProblems([q('システム構成', 'x'), q('実行の順番', 'x'), q('そのほか', 'x')], 'w'), [], 'a 分類 that only contains a rule\'s name is not covered');
  assert.deepEqual(ruleProblems([q('外部のシステム（ログイン）', '決まり ログイン3：SSO', '差し替える')], 'w'), [], 'a 分類 may name two');
  assert.match(ruleProblems([q('', 'x', '段階4', 'Q4 外部のシステム：配送')], 'w').join('\n'), /does not start with 決まり .*Q4/, 'the heading gives the 分類 when the line is empty');
  assert.deepEqual(ruleProblems([q('外部のシステム', '決まり　外部１：取り消せない')], 'w'), [], 'full-width space and digit');
  assert.deepEqual(ruleProblems([q('外部のシステム', '決まり 外部1、外部3：取り消せず、仕様書もある')], 'w'), [], 'two rules');
  assert.match(ruleProblems([q('外部のシステム', '決まり 外部1：取り消せない', '段階2')], 'w').join('\n'), /does not follow the rule .*外部1: 段階4/);
  assert.deepEqual(ruleProblems([q('外部のシステム', '決まりから外す（外部1）：相手が検証用の口を用意した', '段階2')], 'w'), []);
  assert.match(ruleProblems([q('外部のシステム', '決まり DB1：x')], 'w').join('\n'), /does not have for that 分類: Q1 x \(DB1\)/);
  assert.match(ruleProblems([q('外部のシステム', 'x')], 'w', null).join('\n'), /recommendations\.md is missing/);
  // The table: unique numbers, every 分類 one the templates list, every outside rule a 段階.
  const rules = recommendationRules();
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
  // The 分類 lines of the templates list exactly the kit's 分類, and every rule uses one of them.
  const listed = new Set(['templates/migration/survey/hearing.md', 'templates/migration/design.md', 'templates/migration/questions.md']
    .flatMap((f) => [...fs.readFileSync(path.join(KIT, f), 'utf8').matchAll(/分類(?:\*\*)?：[（(]?([^\n]*?)(?:[)）]|\s*のどれか|$)/gm)].filter((m) => m[1].includes('、')).flatMap((m) => m[1].split('、').map((k) => k.trim()))));
  assert.deepEqual([...listed].sort(), [...KINDS].sort());
  for (const r of rules) {
    assert.match(r.id, /^\S+\d+$/, r.id);
    assert.ok(KINDS.includes(r.category), `${r.category} is a 分類 of the templates`);
    if (r.category === '外部のシステム') assert.match(r.recommendation, /段階[1-4]/, r.id);
  }
});

test('status checks the questions still waiting, of a survey changed after its approval too', () => {
  const root = tempDir();
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'runs' }));
  write(root, 'migration/survey/hearing.md', '# ヒアリング\n\n## 調査のあとの質問\n\n### Q1 外部のシステム：配送\n\n- **分類**：外部のシステム\n- **質問**：検証環境はありますか。\n- **根拠**：`old/ship.php`\n- **推奨**：段階4\n- **理由**：決まり 外部1：出荷の登録は取り消せない\n- **探したこと**：`ship` を old/ で検索\n- **答え**：（未回答）\n');
  let st = status(root);
  assert.deepEqual(st.waiting, { questions: ['Q1'], withoutRecommendation: 0 });
  assert.deepEqual(st.problems, []);
  write(root, 'migration/survey/hearing.md', fs.readFileSync(path.join(root, 'migration/survey/hearing.md'), 'utf8').replace('決まり 外部1：', ''));
  assert.match(status(root).problems.join('\n'), /hearing\.md 「調査のあとの質問」: 理由 does not start with 決まり/);
  // Approved and then changed: its new questions still wait.
  write(root, 'migration/approvals.json', JSON.stringify({ survey: { at: 'x', kit: '0.99.0', first: '0.99.0', files: { 'migration/survey/hearing.md': 'old' } } }));
  st = status(root);
  assert.ok(st.steps.survey.approved && st.steps.survey.changed.length, 'changed since the approval');
  assert.deepEqual(st.waiting.questions, ['Q1']);
});

test('bdd.mjs CLI dispatches init, review, gaps, agree, check, compare and rejects unknown commands', async () => {
  const bdd = path.join(KIT, 'scripts', 'bdd.mjs');
  const cli = (args, cwd) => spawnSync(process.execPath, [bdd, ...args], { cwd, encoding: 'utf8' });

  // Unknown command exits 2.
  const unknown = cli(['nope'], tempDir('spec-relay-cli-'));
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /^usage: bdd\.mjs/m);

  // init creates the template and features directory.
  const fresh = tempDir('spec-relay-cli-');
  const inited = cli(['init', '--root', fresh], fresh);
  assert.equal(inited.status, 0, inited.stderr);
  assert.match(inited.stdout, /Made:/);
  assert.ok(fs.existsSync(path.join(fresh, 'tests/bdd/support.mjs')));
  assert.ok(fs.existsSync(path.join(fresh, FEATURES_DIR)));

  // Re-exported main() loads bdd-cli.mjs dynamically without a circular import error.
  const { main } = await import('../scripts/bdd.mjs');
  const origError = console.error;
  console.error = () => {};
  try {
    assert.equal(await main(['nope']), 2);
  } finally {
    console.error = origError;
  }

  // Full dispatch on a repo with fake old/new runs.
  const root = repo();
  documents(root);
  assignExport(root);
  const draft = cli(['review', 'ORD', '--draft', '--out', 'draft-cli.html', '--root', root], root);
  assert.equal(draft.status, 0, `${draft.stdout}\n${draft.stderr}`);
  assert.match(draft.stdout, /Wrote draft-cli\.html/);
  const draftHtml = fs.readFileSync(path.join(root, 'draft-cli.html'), 'utf8');
  assert.match(draftHtml, /<!DOCTYPE html>/);
  assert.match(draftHtml, /「注文を確定する」の動き/);

  fakeRun(root, 'old', {
    pickle: {
      requests: [{ method: 'GET', path: '/cart.php' }, { method: 'GET', path: '/confirm.php' }],
    },
  });
  const g = cli(['gaps', 'ORD', '--root', root], root);
  assert.equal(g.status, 0, `${g.stdout}\n${g.stderr}`);
  assert.match(g.stdout, /旧側で期待値を検証した自動例 10\/10/);

  take(root, answers(root, '佐藤', allKeep));
  const agreed = cli(['agree', 'ORD', '--root', root], root);
  assert.equal(agreed.status, 0, `${agreed.stdout}\n${agreed.stderr}`);
  assert.match(agreed.stdout, /ORD: agreed/);
  assert.ok(readAgreed(root, 'ORD'));

  fakeRun(root, 'new');
  const checked = cli(['check', 'ORD', '--root', root], root);
  assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
  assert.match(checked.stdout, /ORD: done\./);

  const cmp = cli(['compare', 'ORD', '--out', 'compare-cli.html', '--root', root], root);
  assert.equal(cmp.status, 0, `${cmp.stdout}\n${cmp.stderr}`);
  assert.match(cmp.stdout, /Wrote compare-cli\.html/);
  const cmpHtml = fs.readFileSync(path.join(root, 'compare-cli.html'), 'utf8');
  assert.match(cmpHtml, /<!DOCTYPE html>/);
  assert.match(cmpHtml, /新旧の比較：注文を確定する/);
});

test('review page marks slots containing apostrophes and runtimeUntouched returns strict booleans', () => {
  const root = repo();
  assert.strictEqual(runtimeUntouched(root), false);
  copyTree(path.join(KIT, 'templates/migration/survey/runtime.md'), path.join(root, 'migration/survey/runtime.md'));
  assert.strictEqual(runtimeUntouched(root), true);
  edit(root, '送料は <送料> と表示される', "送料は <customer's送料> と表示される");
  const draft = renderReview(root, 'ORD', { draft: true, out: 'slot.html' });
  assert.equal(draft.code, 0, draft.problems?.join('\n'));
  const html = fs.readFileSync(draft.file, 'utf8');
  assert.ok(html.includes('<span class="slot">customer&#39;s送料</span>'));
});

test('record binds one result per source location and fails on missing, duplicate or moved evidence', () => {
  const root = repo();
  const f = ord(root);
  const uri = path.relative('tests/bdd', f.file);
  const records = f.scenarios.flatMap((s) => s.pickles.map((p) => ({ uri, line: p.line, status: 'passed', evidence: [] })));
  const save = (rows) => recordRun(root, 'old', f, rows, { lock: testsLock(root), runId: 'old' }).scenarios['ORD-001'].pickles[0];
  assert.equal(save(records).exampleKey, f.scenarios[0].pickles[0].exampleKey);
  assert.equal(save(records).status, 'passed');
  const saved = save(records.map(r => ({ ...r, trailCut: true, writeCounts: null })));
  assert.equal(saved.trailCut, true);
  assert.equal(saved.writeCounts, null);
  const s = sc('A-1', [['Outcome', '完了する']]);
  assert.equal(findGaps({ id: 'A', scenarios: [s] }, trailRun('old', [[s, saved]])).issues[0].code, 'trail-cut');
  assert.match(save(records.slice(1)).error, /0件/);
  assert.match(save([...records, records[0]]).error, /2件/);
  edit(root, '# language: ja', '# language: ja\n# 移動');
  assert.match(save(records).error, /実行中/);
});

test('all ten examples remain comparable with the original difference after a comment shift', () => {
  const root = repo();
  fakeRun(root, 'old');
  const old = JSON.parse(fs.readFileSync(runFile(root, 'old', 'ORD')));
  const nw = structuredClone(old);
  nw.scenarios['ORD-003'].pickles[0].requests = [{ method: 'POST', path: '/orders' }];
  edit(root, '# language: ja', '# language: ja\n# 受注\n# 配送\n# 金額\n# 注文');
  const summary = summarizeComparison(ord(root), old, nw);
  assert.deepEqual([summary.required, summary.compared, summary.incomplete, summary.different], [10, 10, 0, 1]);
  assert.match(differenceLines(summary.scenarios).join(), /ORD-003: writes only on new: POST \/orders/);
});

test('example keys distinguish tables and identical rows, retain differences and respect versions', () => {
  const root = repo();
  const row = '        | 5,000 | 0円   |';
  edit(root, row, [row, row, '      例: 別表', '        | 単価 | 送料 |', row].join('\n'));
  const f = ord(root);
  const examples = f.scenarios.flatMap((s) => s.pickles);
  assert.equal(new Set(examples.map((p) => p.exampleKey)).size, 12);
  assert.ok(examples.every((p) => /^[0-9a-f]{64}$/.test(p.exampleKey)));
  assert.equal(examples[3].exampleTableIndex, 1);
  assert.equal(examples[3].exampleTableName, '別表');
  assert.equal(examples[6].values, null);
  fakeRun(root, 'old');
  const old = JSON.parse(fs.readFileSync(runFile(root, 'old', 'ORD')));
  const nw = structuredClone(old);
  nw.scenarios['ORD-001'].pickles[2].requests = [{ method: 'POST', path: '/extra' }];
  edit(root, '# language: ja', '# language: ja\n# 受注\n# 配送\n# 金額\n# 注文');
  const moved = summarizeComparison(ord(root), old, nw);
  assert.equal(moved.compared, 12);
  assert.equal(moved.different, 1);
  assert.equal(moved.scenarios[0].pickles[2].state, 'different');
  assert.equal(renderReview(root, 'ORD').code, 0);
  assert.equal(summarizeComparison(f, old, nw, 'other').compared, 0);
  for (const s of Object.values(old.scenarios)) for (const p of s.pickles) delete p.exampleKey;
  assert.equal(summarizeComparison(f, old, nw).compared, 12);
  assert.equal(summarizeComparison(ord(root), old, nw).incomplete, 12);
  old.scenarios['ORD-001'].pickles[0].values.送料 = '別の値';
  assert.equal(summarizeComparison(f, old, nw).incomplete, 1);
  const first = '        | 4,999 | 500円 |';
  edit(root, `${first}\n${row}`, `${row}\n${first}`);
  const reordered = summarizeComparison(ord(root), nw, nw);
  assert.equal(reordered.incomplete, 4);
  assert.equal(reordered.issues[0].code, 'scenario-version');
  edit(root, '| 単価  | 送料   |', '| 単価 | 単価 |');
  assert.match(readFeatures(root).problems.join(), /列名が重複/);
});

test('excluded examples retain their tags even without an old run', () => {
  const f = ord(repo());
  const tags = ['@変更', '@元で未確認', '@手動'];
  f.scenarios.forEach((s, i) => { s.tags.push(tags[i % tags.length]); });
  const summary = summarizeComparison(f, null, null);
  assert.equal(summary.required, 0);
  assert.equal(summary.incomplete, 0);
  assert.equal(summary.excluded, 10);
  assert.deepEqual(new Set(summary.exclusions.map((x) => x.reason)), new Set(tags));
});

test('incomplete examples block both finish modes and counts agree across outputs', async (t) => {
  const root = repo();
  documents(root);
  for (const [file, drop] of [['migration/plan.md', '| EXP |'], ['migration/survey/inventory.md', '/export.php']]) {
    write(root, file, fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter((line) => !line.includes(drop)).join('\n'));
  }
  for (const step of ['survey', 'design']) assert.equal(approve(root, step, quietly).code, 0);
  const requests = ['/cart.php', '/confirm.php'].map((path) => ({ method: 'GET', path }));
  fakeRun(root, 'old', { run: 'old', pickle: { requests } });
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  fakeRun(root, 'new', { run: 'new', pickle: { requests } });
  assert.equal(finish(root).code, 0);
  const file = runFile(root, 'new', 'ORD');
  const original = fs.readFileSync(file, 'utf8');
  const blocked = (count) => {
    const c = check(root, ord(root));
    assert.equal(c.done, false);
    assert.equal(c.comparison.incomplete, count);
    for (const accept of [false, true]) assert.equal(finish(root, { 'accept-differences': accept }).code, 1);
  };
  fs.unlinkSync(file);
  blocked(10);
  for (const change of [
    (ps) => ps.push(ps[0]),
    (ps) => { ps[0].status = 'failed'; },
    (ps) => { ps[0].data = { changes: {} }; },
    (ps) => { ps[0].outside = { calls: {} }; },
    (ps) => { ps[0].outside = { error: '失敗' }; },
    (ps) => { ps[0].data = { error: '失敗' }; ps[0].requests.push({ method: 'POST', path: '/extra' }); },
    (ps) => ps.pop(),
  ]) {
    const record = JSON.parse(original);
    const ps = record.scenarios['ORD-001'].pickles;
    change(ps);
    fs.writeFileSync(file, JSON.stringify(sealRecord(record)));
    blocked(1);
    if (ps[0].data?.error) assert.match(check(root, ord(root)).differences.join(), /extra/);
  }
  const expected = /比較対象 10例・比較済み 9例・未比較 1例/;
  assert.match(fs.readFileSync(renderCompare(root, 'ORD').file, 'utf8'), expected);
  assert.match(fs.readFileSync(path.join(root, 'migration/finish.md'), 'utf8'), expected);
  const { main } = await import('../scripts/bdd-cli.mjs');
  const output = [];
  t.mock.method(console, 'log', (line) => output.push(line));
  t.mock.method(console, 'error', () => {});
  assert.equal(await main(['check', 'ORD', '--root', root]), 1);
  assert.match(output.join(), expected);
  await main(['status', '--json', '--root', root]);
  assert.deepEqual(JSON.parse(output.at(-1)).rows[0].comparison, check(root, ord(root)).comparison);
  // The same into a file, only in the work folder.
  const printed = output.at(-1);
  const code = await main(['status', '--json', '--root', root]);
  assert.equal(await main(['status', '--json', '--out', 'migration/.work/a/status.json', '--root', root]), code);
  assert.equal(output.at(-1), 'Wrote migration/.work/a/status.json');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'migration/.work/a/status.json'), 'utf8')).rows[0].id, JSON.parse(printed).rows[0].id);
  assert.equal(await main(['status', '--out', 'migration/.work/b.json', '--root', root]), code, '--out alone means --json');
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'migration/.work/b.json'), 'utf8')).rows);
  fs.symlinkSync(path.join(root, 'migration'), path.join(root, 'migration/.work/link'), 'junction');
  fs.symlinkSync(path.join(root, 'migration/gone'), path.join(root, 'migration/.work/dangling'), 'junction');
  for (const out of ['migration/.work/a', 'migration/.work/dangling', 'migration/.work/link/kit.json', 'migration/kit.json', 'migration/.work/../kit.json', 'migration/.work']) assert.equal(await main(['status', '--json', '--out', out, '--root', root]), 2, out);
});

test('finish must not lose an order difference after comments move the examples', () => {
  const root = repo();
  documents(root);
  for (const [file, drop] of [
    ['migration/plan.md', '| EXP |'],
    ['migration/survey/inventory.md', '/export.php'],
  ]) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    write(root, file, lines.filter(line => !line.includes(drop)).join('\n'));
  }
  assert.equal(approve(root, 'survey', quietly).code, 0);
  assert.equal(approve(root, 'design', quietly).code, 0);
  const requests = ['/cart.php', '/confirm.php'].map(path => ({ method: 'GET', path }));
  fakeRun(root, 'old', { run: 'r-old', pickle: { requests } });
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  fakeRun(root, 'new', { run: 'r-new', pickle: { requests } });
  assert.deepEqual(finish(root).problems, []);

  const file = runFile(root, 'new', 'ORD');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const example = record.scenarios['ORD-003'].pickles[0];
  example.requests.push({ method: 'POST', path: '/orders' });
  fs.writeFileSync(file, JSON.stringify(sealRecord(record)));
  assert.equal(finish(root).code, 1);

  const lang = '# language: ja';
  edit(root, lang, `${lang}\n# 受注\n# 配送\n# 金額\n# 注文`);
  assert.equal(finish(root).code, 1, '差分あり、または未比較のため停止する');
});

async function responseServer(t) {
  const server = http.createServer((_req, res) => res.end('注文済み'));
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('HTTP の検査が通っても globalTeardown が失敗したら CLI・正式レビュー・完了を止める', async (t) => {
  const root = repo();
  const base = await responseServer(t);
  write(root, FEATURE, `# language: ja
@id:ORD
機能: 受注
  @id:ORD-001
  シナリオ: 注文を確認する
    ならば 注文済みと返る
`);
  const config = path.join(root, 'tests/bdd/playwright.config.mjs');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('  testDir,', "  testDir, globalTeardown: './teardown.mjs',"));
  write(root, 'tests/bdd/teardown.mjs', "export default async () => { throw new Error('後処理の失敗'); };");
  write(root, 'tests/bdd/support.mjs', "export { test } from 'playwright-bdd';");
  write(root, 'tests/bdd/steps/order.mjs', `
    import fs from 'node:fs';
import { createHash } from 'node:crypto';
    import path from 'node:path';
    import { createBdd } from 'playwright-bdd';
    import { expect } from '@playwright/test';
    const { Then } = createBdd();
    Then('注文済みと返る', async ({ request }) => {
      expect(await (await request.get('/')).text()).toBe('注文済み');
      const uri = JSON.parse(process.env.SPEC_RELAY_BDD_FEATURES)[0];
      fs.writeFileSync(path.join(process.env.SPEC_RELAY_BDD_OUT, 'result.json'), JSON.stringify({ uri, line: 5, status: 'passed', evidence: [] }));
    });
  `);
  const cli = spawn(process.execPath, [path.join(KIT, 'scripts/bdd.mjs'), 'run', 'old', '--root', root, '--base', base]);
  let log = '';
  for (const stream of [cli.stdout, cli.stderr]) stream.on('data', (chunk) => { log += chunk; });
  const code = await new Promise((resolve, reject) => cli.once('error', reject).once('close', resolve));
  assert.equal(code, 1, log);
  assert.match(log, /後処理の失敗/);
  const r = JSON.parse(fs.readFileSync(runFile(root, 'old', 'ORD')));
  assert.equal(r.scenarios['ORD-001'].pickles[0].status, 'passed');
  assert.deepEqual(r.execution, { status: 'failed', stage: 'playwright', code: 1, signal: null, timedOut: false, reason: 'PROCESS_EXIT_NONZERO', expectedExamples: 1, recordedExamples: 1 });
  assert.match(renderReview(root, 'ORD').problems.join(), /PROCESS_EXIT_NONZERO/);
  assert.match(finish(root).problems.join(), /PROCESS_EXIT_NONZERO/);
});

test('runNode は起動失敗とタイムアウトを区別する', async () => {
  const cwd = tempDir();
  const launch = await runNode('-v', [], { cwd: path.join(cwd, 'missing'), timeoutMs: 10000 });
  assert.ok(launch.launchError);
  assert.equal(launch.code, null);
  const timeout = await runNode('-e', ['setInterval(() => {}, 1000)'], { cwd, timeoutMs: 100 });
  assert.equal(timeout.timedOut, true);
  assert.equal(timeout.launchError, null);
});

function writeEvidence(root, env) {
  const [uri] = JSON.parse(env.SPEC_RELAY_BDD_FEATURES);
  for (const s of ord(root).scenarios) for (const p of s.pickles) {
    write(env.SPEC_RELAY_BDD_OUT, `${p.line}.json`, JSON.stringify({ uri, line: p.line, status: 'passed', checks: passingChecks(s), evidence: [] }));
  }
}

test('起動失敗・生成失敗・時間切れ・証拠不足・実行中の版変更を記録し、再実行で解除する', async (t) => {
  const root = repo();
  t.mock.method(globalThis, 'fetch', async () => new Response('注文済み'));
  const base = 'http://127.0.0.1:1';
  const opts = parseArgs(['--base', base]);
  const file = runFile(root, 'old', 'ORD');
  const read = () => JSON.parse(fs.readFileSync(file));
  const ok = { code: 0, signal: null, timedOut: false, launchError: null };
  const play = (action) => {
    return run(root, 'old', opts, { ...quietly, execute: async (_bin, args, options) => {
      const running = read();
      assert.equal(recordSeal(running), 'sealed');
      assert.deepEqual(running.execution, { status: 'running', run: running.run });
      if (args[0] !== 'test') return ok;
      const { env } = options;
      writeEvidence(root, env);
      return action ? action(options) : ok;
    } });
  };
  assert.equal((await play()).code, 0);
  const failed = await play(() => ({ ...ok, code: 1 }));
  assert.equal(failed.code, 1);
  assert.equal(read().scenarios['ORD-001'].status, 'passed');
  assert.equal(read().execution.reason, 'PROCESS_EXIT_NONZERO');
  assert.match(renderReview(root, 'ORD').problems.join(), /PROCESS_EXIT_NONZERO/);
  assert.equal((await play()).code, 0);
  const first = read().run;
  const launch = await play(() => ({ ...ok, code: null, launchError: '起動失敗' }));
  assert.equal(launch.code, 1);
  assert.notEqual(read().run, first);
  assert.equal(read().execution.reason, 'PROCESS_LAUNCH_ERROR');
  assert.equal(renderReview(root, 'ORD').code, 1);
  assert.equal((await run(root, 'old', opts, { ...quietly, execute: async () => ({ ...ok, code: 2 }) })).code, 1);
  assert.equal(read().execution.stage, 'bddgen');
  assert.equal(read().execution.code, 2);
  const timeout = await play(() => ({ ...ok, code: null, signal: 'SIGKILL', timedOut: true }));
  assert.equal(timeout.code, 1);
  assert.equal(timeout.timedOut, true);
  assert.equal(read().execution.reason, 'PROCESS_TIMEOUT');
  assert.equal((await run(root, 'old', opts, { ...quietly, execute: async () => ok })).code, 1);
  assert.equal(read().execution.status, 'missing-evidence');
  assert.equal(read().execution.recordedExamples, 0);
  for (const change of [() => edit(root, '# language: ja', '# language: ja\n# 変更'), () => write(root, 'tests/bdd/extra.mjs', '// 変更')]) {
    assert.equal((await play(() => { change(); return ok; })).code, 1);
    assert.equal(read().execution.reason, 'TESTS_CHANGED');
  }
  assert.equal((await play()).code, 0);
  assert.equal(renderReview(root, 'ORD').code, 0);
});

test('中断時の running と旧記録は全体終了未確認。旧側も新側も再実行が必要', async () => {
  const root = repo();
  fakeRun(root, 'old');
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  fakeRun(root, 'new');
  for (const side of ['new', 'old']) {
    const file = runFile(root, side, 'ORD');
    const original = JSON.parse(fs.readFileSync(file));
    for (const execution of [undefined, { status: 'running', run: 'interrupted' }]) {
      const record = { ...original, run: 'interrupted', execution };
      if (execution) record.scenarios = {};
      fs.writeFileSync(file, JSON.stringify(sealRecord(record)));
      assert.match(status(root).rows[0][side], /全体終了未確認/);
      assert.match(check(root, ord(root)).problems.join(), /全体終了未確認/);
      assert.match(finish(root).problems.join(), /全体終了未確認/);
      if (side === 'old') {
        assert.match(renderReview(root, 'ORD').problems.join(), /全体終了未確認/);
        assert.equal(renderReview(root, 'ORD', { draft: true }).code, 0);
        assert.match(agree(root, 'ORD', quietly).problems.join(), /全体終了未確認/);
        assert.match((await run(root, 'new', parseArgs(['--base', 'http://127.0.0.1:1']), quietly)).problems.join(), /全体終了未確認/);
      }
    }
    fakeRun(root, side);
    assert.equal(check(root, ord(root)).done, true);
  }
});

test('全例が手動ならサーバーを起動せず実行 ID と除外理由を残す', async () => {
  const root = repo();
  edit(root, '@id:ORD\n', '@id:ORD @手動\n');
  const opts = parseArgs(['--base', 'http://127.0.0.1:1', '--build-id', 'b27']);
  for (const side of ['old', 'new']) {
    if (side === 'new') {
      take(root, answers(root, '佐藤', allKeep));
      assert.equal(agree(root, 'ORD', quietly).code, 0);
    }
    const result = await run(root, side, opts, quietly);
    assert.equal(result.code, 0);
    const [r] = result.results;
    assert.ok(r.run);
    assert.equal(r.execution.status, 'not-required');
    assert.equal(r.scenarios['ORD-001'].tag, '@手動');
    assert.equal(JSON.parse(fs.readFileSync(runFile(root, side, 'ORD'))).buildId, 'b27');
    assert.match(check(root, ord(root)).notices.join(), /@手動/);
  }
});

test('--record 自身によるロック変更は実行失敗にしない', async (t) => {
  const root = repo();
  const base = await responseServer(t);
  const port = await freePort();
  write(root, 'tests/bdd/stubs.json', JSON.stringify({ zip: { kind: 'http', port, level: 2, target: base } }));
  const opts = parseArgs(['--base', base, '--record']);
  const result = await run(root, 'old', opts, { ...quietly, execute: async (_bin, args, { env }) => {
    if (args[0] === 'test') {
      const post = (url) => fetch(env.SPEC_RELAY_OUTSIDE + url, { method: 'POST', body: JSON.stringify({ feature: 'ORD', scenario: 'ORD-001' }) });
      await post('/begin');
      await fetch(`http://127.0.0.1:${port}/zip`);
      await post('/end');
      writeEvidence(root, env);
    }
    return { code: 0 };
  } });
  assert.equal(result.code, 0, result.problems.join());
  assert.notEqual(result.results[0].lock, testsLock(root).hash);
  assert.ok(fs.existsSync(path.join(root, 'tests/bdd/stubs/zip/ORD.recorded.json')));
  assert.equal(renderReview(root, 'ORD').code, 1);
});

test('同じ実行で生成が中断した機能、成功した機能、手動の機能を別々に記録する', async (t) => {
  const root = repo();
  t.mock.method(globalThis, 'fetch', async () => new Response('応答'));
  for (const id of ['EXP', 'MAN']) {
    write(root, `${FEATURES_DIR}/受注/${id}/${id}.feature`, `# language: ja
@id:${id}${id === 'MAN' ? ' @手動' : ''}
機能: ${id}
  @id:${id}-001
  シナリオ: 出力
    ならば 注文が出力される
`);
  }
  const opts = parseArgs(['--base', 'http://127.0.0.1:1']);
  const result = await run(root, 'old', opts, { ...quietly, execute: async (_bin, args, { env }) => {
    if (env.SPEC_RELAY_BDD_FEATURES.includes('EXP.feature')) return { code: null, signal: 'SIGTERM' };
    if (args[0] === 'test') writeEvidence(root, env);
    return { code: 0 };
  } });
  assert.equal(result.code, 1);
  const runs = Object.fromEntries(result.results.map((r) => [r.feature, r]));
  assert.match(result.problems.join('\n'), /bddgen.*EXP.*未定義.*二重定義.*steps\/EXP\.mjs.*steps\/EXP\//);
  assert.equal(runs.EXP.execution.stage, 'bddgen');
  assert.equal(runs.EXP.execution.reason, 'PROCESS_SIGNAL');
  assert.equal(runs.ORD.execution.status, 'passed');
  assert.equal(runs.MAN.execution.status, 'not-required');
  assert.equal(runs.MAN.run, runs.ORD.run);
  assert.equal(runs.EXP.run, runs.ORD.run);
  assert.equal(renderReview(root, 'ORD').code, 0);
});

function completedOrder(without) {
  const root = repo();
  if (without) fs.unlinkSync(path.join(root, 'tests/bdd', without));
  documents(root);
  for (const [file, drop] of [['migration/plan.md', '| EXP |'], ['migration/survey/inventory.md', '/export.php']]) {
    write(root, file, fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter(line => !line.includes(drop)).join('\n'));
  }
  for (const step of ['survey', 'design']) assert.equal(approve(root, step, quietly).code, 0);
  const requests = ['/cart.php', '/confirm.php'].map(path => ({ method: 'GET', path }));
  fakeRun(root, 'old', { run: 'old', pickle: { requests } });
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(status(root).rows[0].canAgree, true);
  assert.equal(status(root).rows[0].agreementValid, false);
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  fakeRun(root, 'new', { run: 'new', pickle: { requests } });
  assert.equal(finish(root).code, 0);
  return root;
}

test('変更の範囲と理由が各コマンドと Canvas で一致する', async t => {
  const { main } = await import('../scripts/bdd-cli.mjs');
  const { state } = await import('../scripts/canvas.mjs');
  const output = [];
  t.mock.method(console, 'log', line => output.push(line));
  t.mock.method(globalThis, 'fetch', async () => new Response('注文済み'));
  const cases = [
    ...['change', 'unused', 'unsure'].map(choice => [choice, root => take(root, answers(root, '鈴木', { 'ORD-001': choice })), 'answer-objection']),
    ['不足', root => take(root, { ...answers(root, '鈴木', allKeep), missing: '休日の処理' }), 'missing-unresolved'],
    ...['steps/ORD.mjs', 'adapters/old.mjs', 'steps/order.mjs'].map(file => [file, root => write(root, `tests/bdd/${file}`, '// 変更'), 'old-tests-changed']),
    ...['paths.json', 'adapters/new.mjs'].flatMap(file => ['追加', '変更', '削除'].map(op => [`${file} ${op}`, root => {
      const target = path.join(root, 'tests/bdd', file);
      if (op === '削除') fs.unlinkSync(target);
      else fs.writeFileSync(target, '{}');
    }, 'new-files-changed', op === '追加' ? file : null])),
    ...[['500円 |', '501円 |'], ['@id:ORD-001', '@id:ORD-001 @配送'], ['もし 注文確認へ進む', 'もし 注文確認へ戻る']].map(([a, b]) => [b, root => edit(root, a, b), 'old-stale']),
    ['コメント', root => edit(root, '# language: ja', '# language: ja\n# 移動'), undefined],
  ];
  for (const [name, mutate, code, without] of cases) {
    const root = completedOrder(without);
    mutate(root);
    const feature = ord(root);
    const c = check(root, feature);
    const canAgree = !code || code === 'new-files-changed';
    assert.equal(c.canAgree, canAgree, name);
    assert.equal(c.agreementValid, canAgree, name);
    assert.equal(c.done, !code, name);
    assert.equal(newRunProblems(root, feature, testsLock(root)).length === 0, canAgree, name);
    assert.equal(await main(['status', '--json', '--root', root]), 0);
    const st = JSON.parse(output.at(-1));
    assert.equal(st.next.startsWith('finished:'), !code, name);
    assert.equal(st.nextReason?.code, code, name);
    const fin = finish(root);
    assert.equal(fin.code, code ? 1 : 0, name);
    for (const result of [c, st.rows[0], fin, state(root, { fresh: true }).rows[0]]) assert.equal(result.reasons[0]?.code, code, name);
    if (code === 'new-files-changed') {
      assert.equal(c.comparison.incomplete, 10);
      assert.equal(renderCompare(root, 'ORD').comparison.incomplete, 10);
    }
    const result = await run(root, 'new', parseArgs(['--base', 'http://127.0.0.1:1']), {
      ...quietly,
      execute: async (_bin, args, { env }) => {
        if (args[0] === 'test') writeEvidence(root, env);
        return { code: 0, signal: null, timedOut: false };
      },
    });
    assert.equal(result.code, canAgree ? 0 : 1, name);
    if (!canAgree) assert.equal(result.reasons[0].code, code, name);
    else assert.equal(check(root, feature).done, true);
    const a = agree(root, 'ORD', quietly);
    assert.equal(a.code === 0, canAgree, name);
    if (!canAgree) assert.equal(a.reasons[0].code, code, name);
  }
});

test('指摘の再出力・処置・質問・封印と再合意の履歴', async () => {
  const { main } = await import('../scripts/bdd-cli.mjs');
  const { importResolutions } = await import('../scripts/bdd.mjs');
  const root = completedOrder();
  const first = { ...answers(root, '佐藤', allKeep), missing: '休日の\n  注文' };
  take(root, first);
  const row = () => status(root).rows[0];
  const findingId = row().findings[0].findingId;
  const file = path.join(root, 'input.json');
  const resolve = fields => {
    fs.writeFileSync(file, JSON.stringify({ feature: 'ORD', findingId, reviewer: '田中', at: '2026-12-18T10:00:00Z', ...fields }));
    return importResolutions(root, file).code;
  };
  for (const invalid of [
    { disposition: 'excluded' }, { disposition: 'excluded', reviewer: '', reason: '終了' },
    { disposition: 'linked', linkedScenarioIds: ['ORD-99'] }, { disposition: 'question', questionId: 'R1' },
    { disposition: 'excluded', findingId: 'CON', reason: '終了' }, { disposition: 'other' },
  ]) assert.equal(resolve(invalid), 1);
  const question = answer => write(root, 'migration/questions.md', `## 進行中の質問\n### R1 休日\n- **答え**：${answer}\n`);
  question('');
  assert.equal(resolve({ disposition: 'question', questionId: 'R1' }), 0);
  assert.equal(await main(['resolution', 'import', file, '--root', root]), 0);
  assert.equal(row().canAgree, false);
  question('受け付ける');
  assert.equal(row().canAgree, false);
  assert.equal(resolve({ disposition: 'linked', linkedScenarioIds: ['ORD-001'], at: '2026-12-19T10:00:00Z' }), 0);
  assert.equal(row().canAgree, true);
  assert.equal(row().agreementValid, false);
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  assert.equal(readAgreed(root, 'ORD').findings[0].decision.questionId, 'R1');
  const dir = path.join(root, 'migration/review/ORD');
  assert.ok(fs.readdirSync(dir).some(n => /^agreed-\d+.json$/.test(n)));
  take(root, first);
  take(root, { ...answers(root, '佐藤', { 'ORD-001': 'keep' }), missing: ' 休日の 注文 ' });
  assert.equal(row().findings.length, 1);
  assert.equal(row().done, true);
  question('');
  assert.equal(row().canAgree, false);
  question('受け付ける');
  assert.equal(resolve({ disposition: 'excluded', reason: '対象外', at: '2026-12-20T10:00:00Z' }), 0);
  assert.equal(row().agreementValid, false);
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  const saved = path.join(dir, 'resolutions.json');
  const record = JSON.parse(fs.readFileSync(saved, 'utf8'));
  assert.equal(recordSeal(record), 'sealed');
  assert.equal(record.decisions.length, 3);
  const { sealed, ...unsealed } = record;
  assert.ok(sealed);
  fs.writeFileSync(saved, JSON.stringify(unsealed));
  assert.equal(row().reasons[0].code, 'record-invalid');
  record.decisions[2].reason = '変更';
  fs.writeFileSync(saved, JSON.stringify(record));
  assert.equal(row().reasons[0].code, 'record-invalid');
  assert.equal(agree(root, 'ORD', quietly).code, 1);
  assert.equal(importResolutions(root, file).code, 1);
});

test('同時刻の競合と古い文面を区別し、テスト差の承認は次の版に持ち越さない', () => {
  const root = completedOrder();
  const keep = answers(root, '鈴木', allKeep);
  const other = { ...answers(root, '鈴木', { 'ORD-001': 'change' }), exportedAt: keep.exportedAt };
  for (const files of [[keep, other], [other, keep]]) assert.equal(answerState(ord(root), files)['ORD-001'].current[0].conflict, true);
  take(root, other);
  take(root, keep);
  assert.equal(check(root, ord(root)).reasons[0].code, 'answer-conflict');
  assert.match(fs.readFileSync(renderReview(root, 'ORD').file, 'utf8'), /回答が競合しています/);
  take(root, answers(root, '鈴木', allKeep));
  assert.equal(check(root, ord(root)).done, true);
  const steps = path.join(root, 'tests/bdd/steps/order.mjs');
  fs.writeFileSync(steps, fs.readFileSync(steps, 'utf8').replace(/await expect[^\n]+/, ''));
  const requests = ['/cart.php', '/confirm.php'].map(path => ({ method: 'GET', path }));
  for (let n = 0; n < 2; n++) {
    for (const side of ['old', 'new']) fakeRun(root, side, { run: `${side}-${n}`, pickle: { requests } });
    assert.equal(check(root, ord(root)).done, false);
    const blocked = finish(root, { 'accept-differences': true });
    assert.equal(blocked.code, 1);
    assert.equal(blocked.reasons[0].code, 'review-tests-changed');
    assert.equal(agree(root, 'ORD', quietly).reasons[0].code, 'review-tests-changed');
    assert.equal(agree(root, 'ORD', { ...quietly, testsChangedAfterReview: true }).code, 0);
    assert.equal(check(root, ord(root)).done, true);
    assert.equal(finish(root).code, 0);
    assert.deepEqual(readAgreed(root, 'ORD').approvedChanges, [{ from: keep.lock, to: testsLock(root).hash }]);
    fs.appendFileSync(steps, '// 次の版');
  }
  edit(root, '500円 |', '501円 |');
  take(root, { ...other, exportedAt: new Date(clock + 10000).toISOString() });
  assert.equal(status(root).rows[0].answered, '4/5');
  assert.equal(check(root, ord(root)).reasons.some(r => r.code === 'answer-objection'), false);
  edit(root, '@id:ORD\n', '@id:nUl.txt\n');
  assert.match(readFeatures(root).problems.join(), /Windows reserved/);
});

test('機能別ステップは所有機能だけ、共通ステップは両機能を差し戻す', () => {
  const root = repo();
  write(root, `${FEATURES_DIR}/受注/返品/返品.feature`, '# language: ja\n@id:RET\n機能: 返品\n  @id:RET-001\n  シナリオ: 返品\n    もし 返品する\n    ならば 返品が記録される\n');
  const { features, problems } = readFeatures(root);
  assert.deepEqual(problems, []);
  for (const f of features) {
    const lock = testsLock(root, f);
    fakeRun(root, 'old', { feature: f, lock });
    take(root, answers(root, '営業', { ...allKeep, 'RET-001': 'keep' }, { feature: f, lock: lock.hash }));
    assert.equal(agree(root, f.id, quietly).code, 0);
    fakeRun(root, 'new', { feature: f, lock });
    assert.equal(check(root, f).done, true);
  }
  write(root, 'tests/bdd/steps/RET.mjs', '// 返品');
  const valid = id => status(root).rows.find(r => r.id === id).agreementValid;
  assert.equal(valid('ORD'), true);
  assert.equal(valid('RET'), false);
  fs.unlinkSync(path.join(root, 'tests/bdd/steps/RET.mjs'));
  assert.equal(valid('RET'), true);
  write(root, 'tests/bdd/steps/shared.mjs', '// 共通');
  for (const f of features) {
    const c = check(root, f);
    for (const code of ['old-tests-changed', 'agreement-tests-changed', 'new-tests-changed']) assert.ok(c.reasons.some(r => r.code === code));
    assert.equal(c.canRunNew, false);
  }
});

test('Canvas の合意保留と封印不一致の表示', async () => {
  const { pageHtml } = await import('../scripts/canvas.mjs');
  const root = completedOrder();
  take(root, answers(root, '物流', { 'ORD-002': 'unsure' }));
  const html = pageHtml(root, 'progress');
  assert.match(html, /合意保留/);
  assert.match(html, /異論を確認/);
  write(root, 'migration/review/ORD/agreed.json', 'broken');
  assert.match(pageHtml(root, 'progress'), /封印不一致/);
});

const grammar = 'node_modules/@vscode/tree-sitter-wasm';
// Root devDependency locally; the CI inventory job installs templates/analysis.
const grammarDir = [path.join(KIT, grammar), path.join(KIT, 'templates/analysis', grammar)]
  .find(dir => fs.existsSync(dir));
if (process.env.SPEC_RELAY_REQUIRE_INVENTORY === '1' && !grammarDir) {
  throw new Error('SPEC_RELAY_REQUIRE_INVENTORY=1 but @vscode/tree-sitter-wasm is not installed');
}
const withInventory = { skip: !grammarDir && 'install the kit devDependency @vscode/tree-sitter-wasm' };
const mappingFile = 'migration/analysis/features/ORD.json';
const inventoryConfig = 'migration/analysis/config.json';
async function mappedOrder(root = repo()) {
  copyTree(path.join(SHOP, 'old'), path.join(root, 'old'));
  initInventory(root);
  copyTree(grammarDir, path.join(root, 'migration/.local/analysis', grammar));
  const configure = (mode, options = {}) => write(root, inventoryConfig, JSON.stringify({
    version: 1, mode, include: ['old'], requiredExtensions: ['.php'], ...options,
    rules: [{ id: 'warehouse', language: 'php', callee: 'tell_warehouse', category: 'warehouse.request' }],
  }));
  configure('required');
  const { candidates } = await scan(root);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'migration/analysis/manifest.json'), 'utf8'));
  for (const side of ['old', 'new']) {
    const file = runFile(root, side, 'ORD');
    if (!fs.existsSync(file)) continue;
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (side === 'old') record.analysis = { files: manifest.files, candidateIds: manifest.candidates.map(c => c.id).sort() };
    fs.writeFileSync(file, JSON.stringify(sealRecord(record)));
  }
  const holiday = candidates.find(c => c.scope === 'delivery_note');
  const rule = {
    ruleId: 'ORD.HOLIDAY', decision: 'test', reason: '年始の配送案内', candidateIds: [holiday.id],
    cases: deliveries.map(([date]) => ({ caseId: date, scenario: 'ORD-004', inputs: { 日付: date } })),
  };
  const save = (rules = [rule]) => write(root, mappingFile, JSON.stringify({ version: 1, feature: 'ORD', rules }));
  save();
  const report = () => inventoryCheck(root, 'ORD');
  const codes = () => report().findings.filter(i => i.caseId).map(i => i.code);
  return { root, rule, candidates, configure, save, report, codes };
}

test('年始の2行と実行証拠', withInventory, async t => {
  const { root, report, codes } = await mappedOrder();
  const full = fs.readFileSync(path.join(root, FEATURE), 'utf8');
  write(root, FEATURE, full.replace(/^.*2027年1月[34]日.*$/gm, ''));
  const { main } = await import('../scripts/bdd-cli.mjs');
  const output = [];
  t.mock.method(console, 'log', line => output.push(line));
  const cli = (...args) => main(['--root', root, 'inventory', 'check', 'ORD', ...args]);
  assert.equal(await cli('--json'), 1);
  assert.equal(output.length, 1);
  const found = JSON.parse(output.pop());
  assert.equal(found.counts.required, 4);
  assert.equal(found.counts.written, 2);
  assert.equal(found.counts.missing, 2);
  assert.deepEqual(found.findings.filter(i => i.code === 'missing-example').map(i => i.inputs.日付), deliveries.slice(2).map(([d]) => d));
  assert.equal(await cli(), 1);
  assert.match(output.pop(), /未記載 2027年1月3日.*old\/lib.php delivery_note \d+行目.*次の操作/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'migration/.work/analysis/coverage/ORD.json'))), found);
  write(root, FEATURE, full);
  assert.deepEqual(codes(), Array(4).fill('not-run'));
  fakeRun(root, 'old', { run: 'before' });
  assert.deepEqual(codes(), Array(4).fill('old-confirmed'));
  fakeRun(root, 'new', { run: 'after' });
  assert.deepEqual(codes(), Array(4).fill('compared'));
  assert.equal(report().code, 0);
  const file = runFile(root, 'old', 'ORD');
  const old = JSON.parse(fs.readFileSync(file));
  old.scenarios['ORD-004'].pickles[2].checks.fill(0);
  fs.writeFileSync(file, JSON.stringify(sealRecord(old)));
  assert.equal(codes()[2], 'not-run');
  old.execution.status = 'failed';
  fs.writeFileSync(file, JSON.stringify(sealRecord(old)));
  assert.deepEqual(codes(), Array(4).fill('not-run'));
  old.execution.status = 'passed';
  fs.writeFileSync(file, JSON.stringify({ ...sealRecord(old), run: 'edited' }));
  assert.deepEqual(codes(), Array(4).fill('not-run'));
});

test('「元」はシナリオの上とタグの間から読み、消したシナリオのものは引き継がない', () => {
  const root = repo();
  const sources = () => Object.fromEntries(ord(root).scenarios.map(s => [s.id, s.sources]));
  assert.deepEqual(sources()['ORD-002'], ['old/confirm.php:5-10']);
  const hash = ord(root).scenarios[0].hash;
  edit(root, '    # 元: old/lib.php:shipping()\n    @id:ORD-001\n', '    # 元: old/lib.php:shipping()\n    #     old/a.php:1\n    # もし 在庫がなければ別の画面\n\n    # 元: old/a.php:2\n    @id:ORD-001\n    # 元: old/a.php:3\n');
  assert.deepEqual(sources()['ORD-001'], ['old/lib.php:shipping()、old/a.php:1', 'old/a.php:2', 'old/a.php:3']);
  assert.equal(ord(root).scenarios[0].hash, hash);
  const text = fs.readFileSync(path.join(root, FEATURE), 'utf8');
  const [from, to] = [text.indexOf('    @id:ORD-002'), text.indexOf('    @id:ORD-005')];
  write(root, FEATURE, (text.slice(0, from) + text.slice(from, to).replace(/^(?=.*\S)/gm, '#') + text.slice(to)).replace(/\n/g, '\r\n'));
  assert.deepEqual(sources()['ORD-005'], []);
});

test('「元」の照合: ルールを消すと、その条件を行番号で挙げるが、完了は止めない', withInventory, async () => {
  const { root, save, configure } = await mappedOrder();
  save([]);
  configure('required');
  const { candidates: scanned } = await scan(root);
  documents(root);
  const untouched = () => inventoryCheck(root, 'ORD').references.items.filter(i => i.state === 'untouched').map(i => `${i.path}:${i.line}`);
  const before = untouched();
  assert.ok(!before.includes('old/confirm.php:6') && !before.includes('old/lib.php:31'), before.join());
  const code = inventoryCheck(root, 'ORD').code;
  // Without the stock rule and the year-end rule; both comments go with them.
  write(root, FEATURE, fs.readFileSync(path.join(root, FEATURE), 'utf8')
    .replace(/ {2}ルール: 在庫が足りない[\s\S]*?(?= {2}ルール: 確定すると)/, '').replace(/ {2}ルール: 年末年始[\s\S]*$/, ''));
  assert.deepEqual(untouched().filter(x => !before.includes(x)), ['old/confirm.php:6', 'old/lib.php:31']);
  assert.equal(inventoryCheck(root, 'ORD').code, code);
  const g = gaps(root, ord(root));
  assert.match(g.notes.join('\n'), /触れていない old\/lib\.php：.*31行目 delivery_note/);
  assert.ok(!g.problems.some(p => p.includes('触れていない')));
  // A person's decision takes it off the list.
  const note = scanned.find(c => c.scope === 'delivery_note');
  save([{ ruleId: 'ORD.NOTE', candidateIds: [note.id], decision: 'exclude', decidedBy: '佐藤', reason: '使っていない' }]);
  assert.ok(!untouched().includes('old/lib.php:31'));
  save([]);
  // A 「元」 the file system refuses, and a file gone since the scan, hold nothing either.
  edit(root, '    # 元: old/complete.php\n', `    # 元: ${'長い説明'.repeat(100)}old/complete.php:1\n`);
  assert.equal(inventoryCheck(root, 'ORD').code, code);
  fs.renameSync(path.join(root, 'old/lib.php'), path.join(root, 'old/lib2.php'));
  const gone = inventoryCheck(root, 'ORD');
  assert.ok(!gone.findings.some(i => i.code === 'invalid-mapping'), JSON.stringify(gone.findings));
  assert.match(gone.notices.join('\n'), /解析が古いか不完全/);
  fs.renameSync(path.join(root, 'old/lib2.php'), path.join(root, 'old/lib.php'));
  assert.ok(!finish(root).reasons.some(r => JSON.stringify(r).includes('触れていない')));
  // status and finish give the numbers, never the list.
  const st = status(root).inventory;
  assert.deepEqual(Object.keys(st.references), ['counts']);
  assert.equal(st.notices.filter(n => n.includes('触れていない')).length, 1);
});

test('案内の欠落と結果ステップ', withInventory, async () => {
  const { root, codes } = await mappedOrder();
  const row = '2027年1月3日   | ';
  edit(root, row + deliveries[2][1], row + deliveries[3][1]);
  assert.equal(codes()[2], 'not-run');
  fakeRun(root, 'old', { run: 'wrong', status: 'failed' });
  const file = runFile(root, 'old', 'ORD');
  const old = JSON.parse(fs.readFileSync(file));
  const example = old.scenarios['ORD-004'].pickles[2];
  example.failedStep = example.checks.length - 1;
  fs.writeFileSync(file, JSON.stringify(sealRecord(old)));
  assert.equal(codes()[2], 'wrong-expectation');
  edit(root, row + deliveries[3][1], row);
  assert.equal(codes()[2], 'wrong-expectation');
  edit(root, '2027年1月4日', '2027年1月3日');
  assert.equal(codes()[2], 'ambiguous-example');
  edit(root, 'ならば 「<案内>」と表示される', '');
  assert.equal(codes()[0], 'missing-outcome');
});

test('倉庫の2候補と各側の送信1件', withInventory, async () => {
  const { root, report, save, candidates } = await mappedOrder();
  const ids = candidates.filter(c => ['tell_warehouse', 'file_get_contents'].includes(c.callee)).map(c => c.id);
  assert.equal(ids.length, 2);
  save([{ ruleId: 'ORD.SHIP', decision: 'test', reason: '出荷依頼', candidateIds: ids,
    cases: [{ caseId: 'ship', scenario: 'ORD-003', observations: ['http:warehouse', 'state:cart', 'mail:mail', 'write:POST /complete.php'] }] }]);
  write(root, 'tests/bdd/stubs.json', JSON.stringify({
    warehouse: { kind: 'http', port: 9101, level: 4 }, mail: { kind: 'mail', port: 9102 },
  }));
  const item = () => report().findings.find(i => i.caseId === 'ship');
  const pickle = {
    outside: { calls: { warehouse: [{ method: 'POST', path: '/shipments', contentType: 'application/json', body: '{"total":3700}' }] }, mails: { mail: [] } },
    stateAfter: { tables: { cart: 0 } }, writeCounts: [{ method: 'POST', path: '/complete.php', count: 1 }],
  };
  for (const side of ['old', 'new']) fakeRun(root, side, { run: side, pickle });
  assert.equal(item().code, 'compared');
  assert.equal(item().differs, false);
  for (const side of ['old', 'new']) {
    assert.equal(item().counts[`${side}:http:warehouse`], 1);
    assert.equal(item().counts[`${side}:state:cart`], 0);
    assert.equal(item().counts[`${side}:mail:mail`], 0);
    assert.equal(item().counts[`${side}:write:POST /complete.php`], 1);
  }
  const update = change => fakeRun(root, 'new', { run: 'new', pickle: { ...pickle, ...change } });
  update({ outside: { ...pickle.outside, calls: { warehouse: Array(2).fill(pickle.outside.calls.warehouse[0]) } } });
  assert.equal(item().differs, true);
  assert.equal(item().counts['new:http:warehouse'], 2);
  update({ outside: { calls: pickle.outside.calls, mails: {} } });
  assert.equal(item().counts['new:mail:mail'], 0);
  update({ writeCounts: undefined });
  assert.equal(item().code, 'not-observed');
  update({ stateAfter: undefined });
  assert.equal(item().code, 'not-observed');
  update({ outside: { calls: pickle.outside.calls } });
  assert.equal(item().code, 'not-observed');
  update({ outside: { error: 'offline' } });
  assert.equal(item().code, 'incomplete');
  pickle.outside.calls.warehouse[0].body = '{';
  update({});
  assert.equal(item().code, 'incomplete');
});

test('コメントと演算子変更の再確認', withInventory, async () => {
  const { root, report } = await mappedOrder();
  const file = path.join(root, 'old/lib.php');
  const original = fs.readFileSync(file, 'utf8');
  const stale = () => report().findings.some(i => i.code === 'stale');
  fs.writeFileSync(file, original.replace("$md <= '0103'", "$md /* end */<='0103'"));
  await scan(root);
  assert.equal(stale(), false);
  fs.writeFileSync(file, original.replace("return ($md", "($md >= '1229' || $md <= '0103') ? 1 : 0; return ($md"));
  await scan(root);
  assert.equal(stale(), true);
  fs.writeFileSync(file, original.replace("$md <= '0103'", "$md < '0103'"));
  await scan(root);
  assert.equal(stale(), true);
});

test('モードと合意・手動・旧側なし', withInventory, async () => {
  const { root, report, rule, save, configure, codes } = await mappedOrder(completedOrder());
  const lock = testsLock(root, ord(root));
  const before = report();
  assert.equal(before.counts.compared, 4);
  // The analysis scope is part of the survey approval: adding it after the
  // approval asks the person to approve again before finish can pass.
  assert.equal(finish(root).code, 1);
  assert.equal(approve(root, 'survey', quietly).code, 0);
  assert.equal(finish(root).code, 0);
  rule.reason += 'を確認';
  save();
  assert.notEqual(report().analysisLock, before.analysisLock);
  assert.deepEqual(testsLock(root, ord(root)), lock);
  assert.equal(status(root).rows[0].agreementValid, true);
  assert.equal(report().counts.compared, 4);
  rule.cases[0].inputs.日付 = '未記載の日';
  save();
  for (const mode of ['required', 'warn', 'off']) {
    configure(mode);
    await scan(root);
    assert.equal(approve(root, 'survey', quietly).code, 0);
    const required = mode === 'required';
    for (const r of [gaps(root, ord(root)), status(root)]) {
      assert.equal(r.inventory.findings.some(i => i.code === 'missing-example'), mode !== 'off');
      assert.equal(r.problems.some(p => p.includes('missing-example')), required);
    }
    if (mode === 'warn') assert.equal(status(root).inventory.previousScope.mode, 'required');
    assert.equal(finish(root).code, required ? 1 : 0);
    if (mode === 'warn') assert.match(fs.readFileSync(path.join(root, 'migration/finish.md'), 'utf8'), /missing-example/);
  }
  configure('required', { highRiskCandidateIds: rule.candidateIds, requiredRuleIds: [rule.ruleId] });
  await scan(root);
  save([]);
  assert.ok(report().findings.some(i => i.code === 'unclassified' && i.blocking));
  assert.ok(report().findings.some(i => i.code === 'missing-rule'));
  assert.equal(finish(root).code, 1);
  save();
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'none' }));
  assert.equal(gaps(root, ord(root)).inventory.counts.missing, 1);
  assert.equal(codes()[1], 'new-confirmed');
  fs.unlinkSync(runFile(root, 'new', 'ORD'));
  assert.equal(codes()[1], 'code-only');
  assert.equal(report().counts.compared, 0);
  edit(root, '@id:ORD-004', '@手動 @id:ORD-004');
  assert.equal(codes()[0], 'missing-example');
  assert.equal(codes()[1], 'manual');
  assert.equal(report().counts.compared, 0);
});

test('対応表の版・重複・未知参照・自己申告を検証', withInventory, async () => {
  const { root, report, rule, save } = await mappedOrder();
  const c = rule.cases[0];
  for (const change of [{ verified: true }, { decision: 'skip' }, { reason: ' ' }, { cases: [] }, { cases: [c, c] },
    { cases: [{ ...c, scenario: 'UNKNOWN' }] }, { cases: [{ ...c, verified: true }] },
    { candidateIds: [...rule.candidateIds, ...rule.candidateIds] }]) {
    save([{ ...rule, ...change }]);
    assert.equal(report().code, 2);
  }
  for (const decision of ['exclude', 'manual', 'change', 'investigate']) {
    save([{ ...rule, cases: undefined, decision, reason: '' }]);
    assert.equal(report().code, 2);
  }
  save([rule, rule]);
  assert.equal(report().code, 2);
  save([{ ...rule, candidateIds: ['unknown'] }]);
  assert.ok(report().findings.some(i => i.code === 'stale'));
  write(root, mappingFile, '{"version":2,"feature":"ORD","rules":[]}');
  assert.equal(report().code, 2);
  assert.throws(() => inventoryCheck(root, 'NUL'));
  save();
  write(root, 'migration/analysis/features/ord.json', JSON.stringify({ version: 1, feature: 'ord', rules: [] }));
  assert.equal(report().code, 2);
});

test('必須範囲の検証と未分類・除外・解除', withInventory, async () => {
  const { root, report, rule, configure, save, candidates } = await mappedOrder(completedOrder());
  for (const settings of [{ requiredRuleIds: [''] }, { requiredRuleIds: ['A', 'A'] },
    { highRiskCandidateIds: ['bad'] }, { highRiskCandidateIds: [candidates[0].id, candidates[0].id] }]) {
    configure('required', settings);
    assert.equal(report().code, 2);
  }
  configure('required', { highRiskCandidateIds: rule.candidateIds });
  await scan(root);
  assert.equal(approve(root, 'survey', quietly).code, 0);
  const excluded = { ...rule, decision: 'exclude', cases: undefined, reason: '別機能で扱う' };
  save([excluded]);
  assert.equal(report().code, 2);
  save([{ ...excluded, decidedBy: '業務担当' }]);
  assert.equal(report().counts.unevaluated, candidates.length - 1);
  // status, gaps and finish give the number of unrated candidates; only
  // inventory check lists them (a legacy system has thousands).
  assert.equal(report().findings.filter(i => i.code === 'unclassified').length, candidates.length - 1);
  assert.equal(report().notices.some(n => n.includes('unclassified')), false);
  assert.equal(status(root).inventory.findings.some(i => i.code === 'unclassified'), false);
  assert.match(status(root).inventory.notices.join(), new RegExp(`リスク未評価 ${candidates.length - 1}件）。リスク未評価の一覧は inventory check`));
  assert.equal(report().counts.highRisk, 0);
  assert.equal(finish(root).code, 0);
  save([]);
  assert.equal(status(root).inventory.counts.highRisk, 1);
  assert.equal(report().counts.unclassified, candidates.length);
  assert.equal(finish(root).code, 1);
  fs.unlinkSync(path.join(root, inventoryConfig));
  assert.equal(status(root).inventory.previousScope.mode, 'required');
  assert.equal(report().mode, 'off');
  // Deleting the approved required settings does not finish quietly: the
  // person approves the survey again, now without analysis.
  assert.equal(finish(root).code, 1);
  assert.equal(approve(root, 'survey', quietly).code, 0);
  assert.equal(finish(root).code, 0);
});

const reviewer = { reviewer: '受入担当A', reason: '申請票で確認済み', at: '2026-12-18T15:00:00+09:00' };
const approveDifference = ({ differenceId }) => ({ ...reviewer, kind: 'difference-approval', action: 'approve', differenceId });
function submit(root, data, buildId) {
  const file = path.join(root, 'decision.json');
  write(root, 'decision.json', JSON.stringify({ schemaVersion: 1, feature: 'ORD', ...data }));
  return importResolutions(root, file, { buildId });
}

test('倉庫金額の承認は再実行で維持し、宛先・値・版の変化と未比較を通さない', async t => {
  const root = completedOrder();
  const { main } = await import('../scripts/bdd-cli.mjs');
  const output = [];
  t.mock.method(console, 'log', line => output.push(line));
  const update = (side, total, to, runId, incomplete = false) => {
    const file = runFile(root, side, 'ORD');
    const r = JSON.parse(fs.readFileSync(file));
    const p = r.scenarios['ORD-003'].pickles[0];
    p.data = { changes: { warehouse: { added: [{ total }] } } };
    p.outside = incomplete ? null : { mails: { mail: [{ to: [to], subject: '注文', body: '確認' }] } };
    r.run = runId;
    r.buildId = runId;
    r.lock = testsLock(root, ord(root)).hash;
    if (side === 'new') r.open = openFiles(root);
    fs.writeFileSync(file, JSON.stringify(sealRecord(r)));
  };
  update('old', 3700, 'a@example.com', 'old');
  update('new', 3200, 'a@example.com', 'r1');
  const list = () => listDecisions(root, 'ORD').differences;
  assert.equal(await main(['decision', 'list', 'ORD', '--json', '--root', root]), 0);
  const [d] = JSON.parse(output.at(-1)).differences;
  assert.equal(d.kind, 'data-added');
  assert.equal(d.approved, false);
  assert.equal(await main(['decision', 'list', 'ORD', '--root', root]), 0);
  assert.ok(output.at(-1).includes(d.differenceId));
  const legacy = { ORD: [d.line] };
  write(root, 'migration/runs/finish.json', JSON.stringify(sealRecord({ ok: true, acceptedDifferences: legacy })));
  const blocked = finish(root, { 'accept-differences': true });
  assert.equal(blocked.code, 1);
  assert.match(blocked.notices.join(), /旧形式/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'migration/runs/finish.json'))).legacyAcceptedDifferences, legacy);
  assert.equal(submit(root, { ...approveDifference(d), scenario: d.scenario }).code, 1);
  assert.equal(submit(root, approveDifference(d)).code, 0);
  assert.equal(finish(root).code, 0);
  // Another feature maps a path: the same difference asks for the person's yes again, and takes it.
  const paths = path.join(root, 'tests/bdd/paths.json');
  const before = fs.readFileSync(paths);
  fs.writeFileSync(paths, '{ "/cart.php": "/cart" }');
  update('new', 3200, 'a@example.com', 'r1b');
  assert.deepEqual(list().map(x => [x.differenceId, x.approved]), [[d.differenceId, false]]);
  assert.equal(submit(root, approveDifference(d)).code, 0);
  assert.equal(list()[0].approved, true);
  fs.writeFileSync(paths, before);
  update('new', 3200, 'b@example.com', 'r2');
  assert.deepEqual(list().map(x => [x.kind, x.approved]), [['data-added', true], ['outside-mails', false]]);
  assert.equal(finish(root).code, 1);
  update('new', 3100, 'a@example.com', 'r3');
  assert.equal(list()[0].line, d.line);
  assert.notEqual(list()[0].differenceId, d.differenceId);
  assert.equal(list()[0].approved, false);
  update('new', 3200, '', 'r4', true);
  assert.equal(check(root, ord(root)).comparison.incomplete, 1);
  assert.deepEqual(list(), []);
  assert.equal(submit(root, approveDifference(d)).code, 1);
  assert.equal(submit(root, approveDifference({ differenceId: '0'.repeat(64) })).code, 1);
  const file = 'tests/bdd/adapters/new.mjs';
  const original = fs.readFileSync(path.join(root, file));
  write(root, file, '// 新版');
  update('new', 3200, 'a@example.com', 'r5');
  assert.equal(list()[0].approved, false);
  write(root, file, original);
  write(root, 'tests/bdd/steps/ORD.mjs', '// 新版');
  update('old', 3700, 'a@example.com', 'old2');
  update('new', 3200, 'a@example.com', 'r6');
  assert.equal(list()[0].differenceId, d.differenceId);
  assert.equal(list()[0].approved, false);
});

function manualOrder() {
  const root = repo();
  documents(root);
  for (const [file, drop] of [['migration/plan.md', '| EXP |'], ['migration/survey/inventory.md', '/export.php']]) {
    write(root, file, fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter(line => !line.includes(drop)).join('\n'));
  }
  write(root, FEATURE, `# language: ja
@id:ORD
機能: 注文を確定する
  @id:ORD-001 @手動
  シナリオ: 帳票を印刷する
    /cart.php と /confirm.php を確認する
    もし 注文確認へ進む
    ならば 合計を印刷できる
`);
  for (const step of ['survey', 'design']) assert.equal(approve(root, step, quietly).code, 0);
  take(root, answers(root, '佐藤', allKeep));
  assert.deepEqual(agree(root, 'ORD', quietly).code, 0);
  write(root, 'proof/check.pdf', '確認済み');
  return root;
}
const observation = { ...reviewer, scenario: 'ORD-001', kind: 'manual-observation', action: 'review', result: 'passed', buildId: 'b27', evidenceRef: 'proof/check.pdf' };

test('手動のみの機能の状態が status --json・Canvas・完了報告で一致し、受入後も再検査する', async t => {
  const { pageHtml } = await import('../scripts/canvas.mjs');
  const { main } = await import('../scripts/bdd-cli.mjs');
  const output = [];
  t.mock.method(console, 'log', line => output.push(line));
  const root = manualOrder();
  const verify = async (label, code, buildId = 'b27') => {
    const r = finish(root, { buildId });
    assert.equal(r.code, code, r.problems.join());
    assert.equal(await main(['status', '--json', '--root', root]), 0);
    const st = JSON.parse(output.at(-1));
    assert.equal(st.acceptance.label, label);
    assert.equal(st.rows[0].new, '自動実行対象なし');
    const report = fs.readFileSync(r.file, 'utf8');
    assert.equal(report.match(/自動実行対象なし/g).length, 2);
    for (const text of [report, pageHtml(root, 'progress')]) assert.ok(text.includes(label), label);
    return st;
  };
  const file = path.join(root, 'migration/runs/acceptance.json');
  const options = { ...reviewer, buildId: 'b27' };
  const pending = await verify('自動検査完了・手動確認待ち', 0);
  assert.equal(pending.automaticDone, true);
  assert.equal(pending.manualPending.length, 1);
  assert.equal(accept(root, options).code, 1);
  assert.equal(fs.existsSync(file), false);
  assert.equal(await main(['decision', 'list', 'ORD', '--json', '--root', root]), 0);
  assert.equal(JSON.parse(output.at(-1)).manualPending[0].kind, 'manual-observation');
  assert.equal(submit(root, { ...observation, result: 'failed' }, 'b27').code, 0);
  await verify('手動確認で不一致・要修正', 1);
  assert.equal(accept(root, options).code, 1);
  assert.equal(submit(root, observation, 'b27').code, 1);
  assert.equal(submit(root, { ...observation, at: '2026-12-19T00:00:00Z' }, 'b27').code, 0);
  assert.equal(finish(root).manualPending[0].reason, '対象ビルド未確認');
  await verify('最終受入待ち', 0);
  assert.equal(await main(['accept', '--reviewer', reviewer.reviewer, '--reason', reviewer.reason, '--build-id', 'b27', '--root', root]), 0);
  assert.equal(recordSeal(JSON.parse(fs.readFileSync(file))), 'sealed');
  assert.equal((await verify('受入済み', 0)).accepted, true);
  assert.equal((await verify('受入の再確認が必要', 0, 'b28')).accepted, false);
  write(root, observation.evidenceRef, '変更');
  assert.equal((await verify('受入の再確認が必要', 0)).manualPending[0].reason, '証拠変更');
  assert.equal(accept(root, options).code, 1);
  write(root, observation.evidenceRef, '確認済み');
  edit(root, '合計を印刷', '送料を印刷');
  assert.equal((await verify('受入の再確認が必要', 1)).manualPending[0].reason, '版変更');
  edit(root, '送料を印刷', '合計を印刷');
  write(root, 'tests/bdd/steps/ORD.mjs', '// 変更');
  assert.equal(status(root).manualPending[0].reason, '版変更');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(reviewer.reviewer, '別人'));
  assert.match(recordState(root).problems.join(), /acceptance.json/);
});

test('status shows what holds the finish only once the features are done, and import says what it recorded', async t => {
  const { main } = await import('../scripts/bdd-cli.mjs');
  const output = [];
  t.mock.method(console, 'log', line => output.push(line));
  const root = manualOrder();
  finish(root, { buildId: 'b27' });
  const text = async () => { output.length = 0; await main(['status', '--root', root]); return output.join('\n'); };
  assert.equal(status(root).rows[0].next, '手動確認・タグ別の判断の記録待ち');
  assert.match(await text(), /受入: 自動検査完了・手動確認待ち\nORD-001 @手動/);
  write(root, 'decision.json', JSON.stringify({ feature: 'ORD', ...observation }));
  for (const expected of ['判断を 1件記録しました', '判断を 0件記録しました（同じ内容が記録済み）']) {
    output.length = 0;
    assert.equal(await main(['decision', 'import', path.join(root, 'decision.json'), '--build-id', 'b27', '--root', root]), 0);
    assert.equal(output.join(), `ORD: ${expected}`);
  }
  // Another feature still to write: nothing is wrong yet, so no list and no 要修正.
  const plan = path.join(root, 'migration/plan.md');
  fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace(/^\|.*\bORD\b.*$/m, (l) => `${l}\n${l.replace('ORD', 'EXP')}`));
  assert.equal(status(root).acceptance.label, '仕上げ前');
  assert.match(await text(), /受入: 仕上げ前/);
  assert.doesNotMatch(output.join('\n'), /要修正|no scenarios are written/);
});

test('手動確認のビルド・証拠・入力の検証', async () => {
  const root = manualOrder();
  assert.match(submit(root, observation).problems.join(), /未確定.*--build-id/);
  assert.match(submit(root, observation, 'b28').problems.join(), /buildId/);
  fs.symlinkSync(path.join(root, 'proof'), path.join(root, 'link'), 'junction');
  for (const evidenceRef of ['/proof/check.pdf', 'C:check.pdf', '\\\\server\\file', '../check.pdf', 'proof/../proof/check.pdf', 'link/check.pdf', 'CON.pdf', 'NUL/check.pdf', 'proof./check.pdf', 'proof /check.pdf', 'missing']) {
    assert.match(submit(root, { ...observation, evidenceRef }, 'b27').problems.join(), /evidenceRef/, evidenceRef);
  }
  for (const invalid of [{ action: 'approve' }, { schemaVersion: 2 }, { result: 'ok' }, { reviewer: '' }, { reason: '' }, { at: 'now' }]) {
    assert.equal(submit(root, { ...observation, ...invalid }, 'b27').code, 1);
  }
  const result = await run(root, 'new', parseArgs(['--base', 'http://127.0.0.1:1', '--build-id', 'b27']), quietly);
  assert.equal(result.code, 0);
  const { main } = await import('../scripts/bdd-cli.mjs');
  write(root, 'manual.json', JSON.stringify({ feature: 'ORD', ...observation }));
  assert.equal(await main(['decision', 'import', path.join(root, 'manual.json'), '--root', root]), 0);
  assert.equal(listDecisions(root, 'ORD').decisions[0].evidenceHash, shaBytes(Buffer.from('確認済み')));
  assert.equal(finish(root).manualPending.length, 0);
  assert.equal(accept(root, { ...reviewer, buildId: 'b27' }).code, 0);
  assert.equal((await run(root, 'new', parseArgs(['--base', 'http://127.0.0.1:1', '--build-id', 'b28']), quietly)).code, 0);
  assert.equal(status(root).buildId, 'b28');
  assert.equal(status(root).manualPending[0].reason, '対象ビルド変更');
  fs.renameSync(path.join(root, observation.evidenceRef), path.join(root, 'proof/moved.pdf'));
  assert.equal(finish(root, { buildId: 'b27' }).manualPending[0].reason, '証拠未確認');
  const history = listDecisions(root, 'ORD').decisions;
  history[0].kind = 'unknown';
  write(root, 'migration/review/ORD/resolutions.json', JSON.stringify(sealRecord({ kind: 'spec-relay-decisions', feature: 'ORD', decisions: history })));
  assert.match(recordState(root).problems.join(), /resolutions.json/);
});

test('タグ別の必須記録は対象のシナリオ・必須項目・版を確認する', () => {
  const root = completedOrder();
  for (const [id, tag] of [['001', '@変更'], ['002', '@元で未確認'], ['003', '@推定']]) edit(root, `@id:ORD-${id}`, `@id:ORD-${id} ${tag}`);
  edit(root, '理由が表示されてカートに戻る', '理由が表示されてカートに戻る\n      旧環境で在庫不足を再現できない');
  edit(root, '注文番号が表示され、注文が残る', '注文番号が表示され、注文が残る\n      倉庫の応答は契約から推定');
  const requests = ['/cart.php', '/confirm.php'].map(path => ({ method: 'GET', path }));
  fakeRun(root, 'old', { run: 'old', pickle: { requests } });
  take(root, answers(root, '佐藤', allKeep));
  assert.equal(agree(root, 'ORD', quietly).code, 0);
  fakeRun(root, 'new', { run: 'new', pickle: { requests } });
  const decisions = [
    { kind: 'difference-approval', scenario: 'ORD-001', oldExpectation: '無料', newExpectation: '有料' },
    { kind: 'unverified-approval', scenario: 'ORD-002', unavailableReason: '旧環境なし', basis: '注文コード' },
    { kind: 'estimate-approval', scenario: 'ORD-003', scope: '正常応答', followUp: '票123' },
  ].map(row => ({ ...reviewer, action: 'approve', ...row }));
  const r = finish(root);
  assert.equal(r.code, 0, r.problems.join());
  assert.deepEqual(r.manualPending.map(d => d.kind).sort(), decisions.map(d => d.kind).sort());
  assert.equal(accept(root, reviewer).code, 1);
  for (const d of decisions) {
    assert.equal(submit(root, { ...d, scenario: 'ORD-004' }).code, 1);
    assert.equal(submit(root, { ...d, oldExpectation: '', unavailableReason: '', scope: '' }).code, 1);
  }
  assert.equal(submit(root, { decisions }).code, 0);
  assert.deepEqual(finish(root).manualPending, []);
  assert.equal(accept(root, reviewer).code, 0);
});

test('詳細比較だけでも受入後に記録したファイルの内容を再確認する', () => {
  const root = manualOrder();
  assert.equal(submit(root, observation, 'b27').code, 0);
  const options = { ...reviewer, buildId: 'b27', schemaOld: 'old.json', schemaNew: 'new.json' };
  const snap = { schemaVersion: 1, engine: 'sqlserver', database: 'old_spec_relay', capturedAt: '2026-12-01T00:00:00Z', tables: [] };
  write(root, options.schemaOld, JSON.stringify(snap));
  write(root, options.schemaNew, JSON.stringify({ ...snap, database: 'new_spec_relay' }));
  assert.equal(finish(root, options).code, 0);
  assert.equal(accept(root, options).code, 0);
  assert.equal(status(root).accepted, true);
  write(root, options.schemaNew, JSON.stringify({ ...snap, database: 'other_spec_relay' }));
  assert.equal(status(root).acceptance.code, 'stale');
});

test('進捗と仕上げは200機能のテストと画像を機能ごとに再読しない', t => {
  const root = tempDir();
  write(root, 'tests/bdd/package.json', '{}');
  fs.symlinkSync(MODULES, path.join(root, 'tests/bdd/node_modules'), 'junction');
  for (const file of ['adapters/old.mjs', 'adapters/new.mjs', 'steps/common.mjs', 'paths.json', 'stubs.json']) write(root, `tests/bdd/${file}`, '{}');
  for (let i = 0; i < 200; i++) {
    const id = `F${i}`;
    write(root, `${FEATURES_DIR}/${id}/a.feature`, `@id:${id}\n機能: 機能${i}\n  @id:S${i}\n  シナリオ: 例\n    ならば 結果が見える\n`);
    write(root, `tests/bdd/steps/${id}.mjs`, id);
    write(root, `migration/runs/old/${id}/a.jpg`, id);
    write(root, `migration/runs/old/${id}.json`, JSON.stringify(sealRecord({ images: { 'a.jpg': shaBytes(id) } })));
  }
  assert.equal(features(root).features.length, 200);
  function checkAll(dir) {
    const context = createProjectContext(dir);
    return context.parsed.features.map(f => check(dir, f, undefined, undefined, context));
  }
  for (const command of [status, checkAll, finish]) {
    const reads = new Map();
    const read = fs.readFileSync;
    let result;
    try {
      fs.readFileSync = (file, ...args) => {
        if (typeof file === 'string') {
          const rel = path.relative(root, file).split(path.sep).join('/');
          reads.set(rel, (reads.get(rel) ?? 0) + 1);
        }
        return read(file, ...args);
      };
      result = command(root);
    } finally { fs.readFileSync = read; }
    const counts = pattern => [...reads].filter(([file]) => pattern.test(file)).map(([, n]) => n);
    const total = ns => ns.reduce((a, b) => a + b, 0);
    const sources = counts(/\.feature$/);
    const images = counts(/\.jpg$/);
    const tests = counts(/^tests\/bdd\/(?!node_modules\/)/);
    t.diagnostic(`${command.name} .feature=${total(sources)} images=${total(images)} tests/bdd=${total(tests)}`);
    assert.equal(sources.length, 200);
    assert.ok(total(sources) <= 400);
    assert.equal(images.length, 200);
    assert.equal(tests.length, 206);
    assert.equal(Math.max(...images, ...tests), 1);
    assert.equal(total(counts(/^migration\/runs\/old\/F\d+\.json$/)), 200);
    if (command === status) {
      assert.deepEqual(result.records, { sealed: 200, legacy: [] });
      assert.deepEqual(result.problems, []);
      assert.equal(result.rows.length, 200);
      assert.ok(result.rows.every(row => !row.done && row.new === '-' && row.next === 'rerun old'));
    }
  }
  assert.equal(status(root).records.sealed, 201);
});

test('機能別ロックは走査順を維持し、専用ステップと共通ステップの影響範囲を分ける', () => {
  const root = tempDir();
  for (const id of ['A', 'B']) write(root, `${FEATURES_DIR}/${id}/a.feature`, `@id:${id}\n機能: ${id}\n`);
  const put = (file, text) => write(root, `tests/bdd/${file}`, text);
  put('adapters/old.mjs', 'SPEC_RELAY_OUTSIDE\r\n');
  put('adapters/new.mjs', 'open');
  put('paths.json', '{}');
  put('steps/A.mjs', 'SPEC_RELAY_SIDE\r\n');
  put('steps/B/index.mjs', 'SPEC_RELAY_SIDE');
  put('steps/common.mjs', 'shared\r\n');
  put('stubs/api/A.recorded.json', '{}');
  put('stubs/api/B.json', '{}');
  const locks = () => {
    const context = createProjectContext(root);
    return ['A', 'B', null].map(id => {
      const lock = testsLock(root, id, context);
      assert.deepEqual(lock, testsLock(root, id));
      return lock;
    });
  };
  const before = locks();
  assert.deepEqual(before[0], {
    hash: 'b9259131223de96d',
    files: {
      'adapters/old.mjs': '3a50bdee6b5ff58f', 'steps/A.mjs': 'b4bf2b0053223329',
      'steps/common.mjs': 'cf99975aa7995fad', 'stubs/api/A.recorded.json': '44136fa355b3678a',
    },
    problems: [
      'tests/bdd/adapters/old.mjs uses outside (or SPEC_RELAY_OUTSIDE): an adapter must not set what the outside systems answer; replies go in tests/bdd/stubs/ or in a step',
      'tests/bdd/steps/A.mjs uses `side` or SPEC_RELAY_SIDE: a step must do the same on both systems; put what differs in adapters/old.mjs and adapters/new.mjs',
    ],
  });
  put('steps/A.mjs', 'changed');
  const own = locks();
  assert.notEqual(own[0].hash, before[0].hash);
  assert.deepEqual(own[1], before[1]);
  put('steps/common.mjs', 'changed');
  const shared = locks();
  for (const i of [0, 1]) assert.notEqual(shared[i].hash, own[i].hash);
});

test('記録の索引は全体と機能別の問題の順序、封印数、旧形式を維持する', () => {
  const root = tempDir();
  write(root, 'migration/analysis/manifest.json', '{}');
  write(root, 'migration/runs/old/A.json', JSON.stringify(sealRecord({ images: { 'a.jpg': shaBytes('ok') } })));
  write(root, 'migration/runs/new/B.json', '{');
  write(root, 'migration/review/A/agreed.json', '{}');
  write(root, 'migration/review/A/resolutions.json', JSON.stringify(sealRecord({ kind: 'spec-relay-decisions', feature: 'A', decisions: [] })));
  write(root, 'migration/review/A/answers/1.json', 'null');
  const context = createProjectContext(root);
  const missing = 'migration/runs/old/A/a.jpg is missing: the run record migration/runs/old/A.json kept it as evidence; put it back (git) or run the scenarios again';
  const invalid = 'migration/review/A/answers/1.json is not a record the kit wrote: put it back as it was (git) or make it again with the command that wrote it';
  assert.deepEqual(recordState(root, 'A', true, context), {
    problems: [missing, invalid], legacy: ['migration/review/A/agreed.json'], sealed: 2,
  });
  assert.deepEqual(recordState(root, 'a', true, context).problems, [missing, 'migration/review/A/resolutions.json: invalid resolution record or missing seal', invalid]);
  for (const id of [null, 'A', 'a', 'B', 'C']) {
    for (const manifest of [true, false]) assert.deepEqual(recordState(root, id, manifest, context), recordState(root, id, manifest));
  }
  assert.equal(recordState(root, null, true, context).problems[0], 'migration/analysis/manifest.json has no seal: rerun bdd.mjs inventory scan');
  write(root, 'migration/runs/old/A/a.jpg', 'ok');
  assert.deepEqual(recordState(root, 'A', true, createProjectContext(root)).problems, [invalid]);
});

test('結果列の指定・重複例・旧側証拠の版・封印', withInventory, async () => {
  const { root, report, rule, save, codes } = await mappedOrder();
  fakeRun(root, 'old', { run: 'old' });
  fakeRun(root, 'new', { run: 'new' });
  assert.deepEqual(codes(), Array(4).fill('compared'));
  // Selecting examples by the outcome column is rejected outright.
  save([{ ...rule, cases: rule.cases.map(c => ({ ...c, inputs: { 案内: 'お届けは3日後です' } })) }]);
  assert.equal(report().code, 2);
  // The same example twice in one rule counts once, not twice.
  save([{ ...rule, cases: [rule.cases[0], { ...rule.cases[0], caseId: 'dup' }] }]);
  assert.equal(codes()[1], 'duplicate-example');
  assert.equal(report().counts.compared, 1);
  save();
  // Replacing the outcome step so the column is unused is missing-outcome.
  edit(root, 'ならば 「<案内>」と表示される', 'ならば 案内が表示される');
  assert.equal(codes()[0], 'missing-outcome');
  edit(root, 'ならば 案内が表示される', 'ならば 「<案内>」と表示される');
  assert.deepEqual(codes(), Array(4).fill('compared'));
  // A seal-less run record is not coverage evidence.
  const file = runFile(root, 'old', 'ORD');
  const sealed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { sealed: _drop, ...unsealed } = sealed;
  fs.writeFileSync(file, JSON.stringify(unsealed));
  assert.deepEqual(codes(), Array(4).fill('not-run'));
  fs.writeFileSync(file, JSON.stringify(sealed));
  assert.deepEqual(codes(), Array(4).fill('compared'));
  // Changing the operator and re-mapping to the new candidate id does not
  // revive the old run: the source it saw is gone.
  const lib = path.join(root, 'old/lib.php');
  const original = fs.readFileSync(lib, 'utf8');
  fs.writeFileSync(lib, original.replace("$md <= '0103'", "$md < '0103'"));
  const { candidates } = await scan(root);
  const moved = candidates.find(c => c.scope === 'delivery_note');
  save([{ ...rule, candidateIds: [moved.id] }]);
  assert.deepEqual(codes(), Array(4).fill('old-source-changed'));
  // A comment-only change keeps the candidate, and the evidence with it.
  fs.writeFileSync(lib, original.replace("$md <= '0103'", "$md /* end */<='0103'"));
  await scan(root);
  save();
  assert.deepEqual(codes(), Array(4).fill('compared'));
  // write:GET is a configuration error, not a silent zero.
  save([{ ...rule, cases: [{ ...rule.cases[0], observations: ['write:GET /complete.php'] }] }]);
  assert.equal(report().code, 2);
  save();
});

test('承認ダイジェスト互換と壊れた設定のモード', withInventory, async () => {
  const { root, configure } = await mappedOrder();
  configure('required');
  const plain = analysisConfigDigest(root);
  configure('required', { highRiskCandidateIds: [], requiredRuleIds: [] });
  assert.equal(analysisConfigDigest(root), plain);
  configure('required', { requiredRuleIds: ['ORD.HOLIDAY'] });
  assert.notEqual(analysisConfigDigest(root), plain);
  configure('warn', { requiredExtensions: 'broken' });
  assert.equal(status(root).inventory.mode, 'warn');
  configure('off', { requiredExtensions: 'broken' });
  assert.equal(status(root).inventory.mode, 'off');
});

test('対応表の予約名と衝突', withInventory, async () => {
  const { root } = await mappedOrder();
  write(root, 'migration/analysis/features/NUL.json', JSON.stringify({ version: 1, feature: 'NUL', rules: [] }));
  assert.throws(() => readMappings(root, [{ id: 'NUL' }, { id: 'ORD' }]), /Invalid or duplicate/);
});
