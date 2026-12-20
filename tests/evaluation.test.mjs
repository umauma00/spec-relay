import assert from 'node:assert/strict';
import { run as score } from './evaluation/cli.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { aggregate, validate } from './evaluation/scoring.mjs';

const file = (name) => fileURLToPath(new URL(`./evaluation/${name}`, import.meta.url));
const read = (name) => JSON.parse(readFileSync(file(name), 'utf8'));
const tasks = read('tasks.json');
const template = read('trial-template.json');

test('public tasks allow only a count and storage rule for private examples', () => {
  assert.deepEqual(tasks.map((task) => task.id), ['order', 'booking']);
  for (const task of tasks) {
    assert.deepEqual(Object.keys(task).sort(), ['faults', 'features', 'id', 'legacy', 'perspectives', 'privateExamples', 'publicExamples', 'summary', 'title']);
    const { privateExamples, features, perspectives, faults, publicExamples } = task;
    assert.deepEqual(Object.keys(privateExamples).sort(), ['storage', 'targetCount']);
    assert.ok(Number.isInteger(privateExamples.targetCount) && privateExamples.targetCount > 0);
    assert.match(privateExamples.storage, /リポジトリ.*外.*評価者のみ/);
    for (const list of [features, perspectives, Object.values(faults), [task.title, task.summary, task.legacy]]) {
      assert.ok(list.length && list.every((value) => typeof value === 'string' && value.trim()));
    }
    assert.ok(publicExamples.length);
    for (const example of publicExamples) {
      assert.deepEqual(Object.keys(example).sort(), ['given', 'then', 'when']);
      for (const value of Object.values(example)) assert.ok(value.trim());
    }
  }
  assert.deepEqual(Object.keys(tasks[0].faults), ['broken', 'short-holiday', 'hide-number', 'keep-cart', 'warehouse-plus-one']);
  assert.deepEqual(tasks[1].perspectives, ['正常', '境界', '権限不足', '二重依頼', '途中失敗']);
});

// Synthetic inputs only. No trial has been run.
function synthetic(condition = 'A', trial = 1) {
  const record = structuredClone(template);
  Object.assign(record, {
    condition, trial, startedAt: '2000-01-01T00:00:00Z',
    environment: { model: 'fake', reasoning: 'fake', kitRevision: 'fake', os: 'fake', copilot: 'CLI' },
    limits: { minutes: 10, requests: 20, elapsedMinutes: 3, timeReached: false, usageReached: false },
    resume: { switched: false, result: '対象外' },
  });
  for (const task of record.tasks) {
    task.falseCompletions = 0;
    task.failureReasons = 'テスト用の架空データ（実測ではない）';
    for (const group of [task.independent, task.analysis, task.review, task.coverage]) {
      for (const key of Object.keys(group)) group[key] = 0;
    }
    const { details } = task.faults;
    task.faults.total = Object.keys(details).length;
    task.faults.detected = 0;
    for (const key of Object.keys(details)) details[key] = '未試験';
  }
  return record;
}

test('synthetic validation rejects incomplete or inconsistent trials', () => {
  assert.throws(() => validate(template), /condition/);
  validate(synthetic());
  for (const [path, value] of [
    ['kind', 'other'], ['schemaVersion', 2], ['condition', 'D'], ['trial', 0], ['trial', 4],
    ['startedAt', '2000-02-31T00:00:00Z'], ['environment.model', ' '], ['environment.copilot', 'app'],
    ['limits.requests', null], ['limits.timeReached', true], ['limits.usageReached', true],
    ['resume.switched', true], ['tasks.0.taskId', 'booking'], ['tasks.1.failureReasons', null],
    ['tasks.0.independent.passed', 1], ['tasks.1.faults.detected', 4], ['tasks.0.faults.detected', 1],
    ['tasks.0.faults.details.broken', null], ['tasks.0.falseCompletions', -1],
    ['tasks.0.analysis.defects', 1.2], ['tasks.1.review.requests', '0'], ['tasks.1.coverage', undefined],
  ]) {
    const record = synthetic();
    const keys = path.split('.');
    const key = keys.pop();
    keys.reduce((obj, field) => obj[field], record)[key] = value;
    assert.throws(() => validate(record), /未記入または不正/, path);
  }
});

test('synthetic usage limit counts requests from both tasks once per trial', () => {
  const record = synthetic();
  record.tasks[0].review.requests = 8;
  record.tasks[1].review.requests = 12;
  assert.throws(() => validate(record), /usageReached/);
  record.limits.usageReached = true;
  const total = aggregate([record]).find((row) => row.taskId === '合計');
  assert.equal(total.requests, 20);
  assert.equal(total.limited, 1);
});

test('synthetic aggregation separates conditions and clients, sums counts before division', () => {
  const a = synthetic();
  const b = synthetic('B');
  const other = synthetic();
  other.environment.copilot = 'VS Code';
  const next = synthetic('A', 2);
  next.resume = { switched: true, result: '可' };
  next.limits.elapsedMinutes = 10;
  next.limits.timeReached = true;
  a.tasks[0].faults.details.broken = '検出';
  a.tasks[0].faults.detected = 1;
  a.tasks[0].independent = { passed: 1, evaluable: 1, needsCorrection: 2 };
  next.tasks[1].independent.evaluable = 3;
  next.tasks[1].review.personMinutes = 7;
  const totals = aggregate([a, next, b, other]).filter((row) => row.taskId === '合計');
  assert.deepEqual(totals.map((row) => row.passRate), [0.25, null, null]);
  assert.equal(totals[0].detectionRate, 1 / 16);
  assert.equal(totals[0].needsCorrection, 2);
  assert.equal(totals[0].limited, 1);
  assert.equal(totals[0].personMinutes, 7);
  assert.throws(() => aggregate([a, a]), /重複/);
});

test('synthetic CLI reports invalid inputs and false completions separately', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-evaluation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function run(...args) {
    let stdout = '';
    let stderr = '';
    const status = score(args, {
      log(message) { stdout += message; },
      error(message) { stderr += message; },
    });
    return { status, stdout, stderr };
  }
  const a = join(dir, 'synthetic-a.json');
  const b = join(dir, 'synthetic-b.json');
  assert.equal(run().status, 1);
  assert.equal(run(file('trial-template.json')).status, 1);
  writeFileSync(a, '{');
  assert.equal(run(a).status, 1);
  writeFileSync(a, JSON.stringify(synthetic()));
  writeFileSync(b, JSON.stringify(synthetic('B')));
  const ok = run(a, b);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /誤った完了/);
  assert.match(ok.stdout, /CLI\tB\t合計/);
  assert.match(ok.stdout, /—/);
  const bad = synthetic();
  bad.tasks[0].falseCompletions = 2;
  writeFileSync(a, JSON.stringify(bad));
  const failed = run(a, b);
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /誤った完了 合計 2 件/);
});
