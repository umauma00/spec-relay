// Running the scenarios on the old and the new system (bdd.mjs run), split
// out of bdd.mjs: starting the systems and the outside stand-ins, driving
// playwright-bdd, and recording what each scenario did. The questions,
// approvals and status stay in bdd.mjs.
import { evaluateFeature } from './bdd-state.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chainProblem, killTree, track } from './run.mjs';
import { answers as systemAnswers, baseUrl, startSystem } from './system.mjs';
import { readOutside, startOutside } from './outside.mjs';
import { OLD_SYSTEM, configProblem, readConfig } from './config.mjs';
import { posix } from './util.mjs';
import {
  BDD_DIR, FEATURES_DIR, RUNS_DIR, excludedOn, executionProblem, featureInput, gherkinLib, lockChanges, openFiles,
  createProjectContext, ownAdapter, runFile, runImages, sealRecord, sha, shaBytes, tagFilter, testsLock,
} from './bdd-model.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kitVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version; } catch { return 'unknown'; } };
const now = () => new Date().toISOString();

// --- running the scenarios ------------------------------------------------------------

function binOf(bddDir, pkg, name) {
  const req = createRequire(path.join(bddDir, 'package.json'));
  const pkgFile = req.resolve(`${pkg}/package.json`);
  const bin = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).bin;
  return path.join(path.dirname(pkgFile), typeof bin === 'string' ? bin : bin[name]);
}

export function runNode(file, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let timer; let untrack; let settled = false; let timedOut = false;
    const finish = (code, signal, launchError = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      untrack?.();
      resolve({ code, signal, timedOut, launchError });
    };
    try {
      const child = spawn(process.execPath, [file, ...args], { cwd, env, stdio: 'inherit', windowsHide: true, ...(process.platform === 'win32' ? {} : { detached: true }) });
      untrack = track(child);
      child.once('exit', finish);
      child.once('error', (err) => finish(null, null, err.message));
      timer = setTimeout(() => { timedOut = true; killTree(child, process.platform); }, timeoutMs);
    } catch (err) { finish(null, null, err.message); }
  });
}

function processFailure(result) {
  if (result.launchError) return 'PROCESS_LAUNCH_ERROR';
  if (result.timedOut) return 'PROCESS_TIMEOUT';
  if (result.signal) return 'PROCESS_SIGNAL';
  return result.code === 0 ? null : 'PROCESS_EXIT_NONZERO';
}

function saveRun(root, side, id, run, fields) {
  const result = sealRecord({ kind: 'spec-relay-bdd-run', side, feature: id, at: now(), run, kit: kitVersion(), ...fields });
  const file = runFile(root, side, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

// Which features a command is about: all, or the ones --feature names.
function pick(features, ids, problems) {
  if (!ids.length) return features;
  const out = [];
  for (const id of ids) { const f = features.find((x) => x.id === id); if (f) out.push(f); else problems.push(`no feature has the id ${id} (bdd.mjs status lists them)`); }
  return out;
}

// What the person said at setup about running the old system (migration/kit.json):
// runs, partly, none or unknown.
// A hand-edited value the kit does not know counts as unknown.
export const oldSystem = (root) => { const v = String(readConfig(root)?.oldSystem ?? '').trim().toLowerCase(); return OLD_SYSTEM.includes(v) ? v : 'unknown'; };
export const OLD_SYSTEM_JA = { runs: '動かせる', partly: '一部だけ動かせる', none: '動かせない', unknown: 'まだ分からない' };

// What keeps a feature from running on the new system: [] when it may run.
export function newRunProblems(root, feature, lock, context) {
  return evaluateFeature(featureInput(root, feature, { lock, context })).runReasons.map(r => r.reason);
}

export async function run(root, side, opts, { out = console.log, execute = runNode } = {}) {
  const problems = [];
  if (side !== 'old' && side !== 'new') return { code: 2, problems: ['run old or run new'] };
  const settings = configProblem(root);
  if (settings) problems.push(settings);
  if (!opts.base) problems.push('--base is required: the address of the running system');
  for (const [flag, command] of [['--start', opts.start], ['--reset', opts.reset]]) {
    const chained = command ? chainProblem(command) : null;
    if (chained) problems.push(`the ${flag} command ${chained}`);
  }
  const lib = gherkinLib(root);
  if (lib.problem) return { code: 2, problems: [lib.problem] };
  const context = createProjectContext(root, { lib });
  const { features, problems: read } = context.parsed;
  if (read.length) return { code: 2, problems: read };
  const chosen = pick(features, opts.features, problems);
  if (!chosen.length && !problems.length) problems.push(`no feature files under ${FEATURES_DIR}/`);
  const base = opts.base ? baseUrl(opts.base, opts.allow) : {};
  if (base.problem) problems.push(base.problem);
  const outsideDeps = readOutside(root, path.join(root, BDD_DIR), opts.allow ?? [], context.stubs);
  problems.push(...outsideDeps.problems);
  if (side === 'old' && oldSystem(root) === 'none') problems.push('migration/kit.json says the old system cannot run (oldSystem: none): every scenario is @元で未確認. If a test copy runs now, the person says so and setup.mjs --old-system runs (or partly) --apply records it first');
  if (opts.record && side !== 'old') problems.push('--record is for the old system: the answers of the outside systems are recorded once, on the old run, before the review');
  if (opts.record && !outsideDeps.deps.some((d) => d.level === 2)) problems.push(`--record records the level 2 dependencies of ${BDD_DIR}/stubs.json, and it names none`);
  if (problems.length) return { code: 2, problems };
  const all = testsLock(root, null, context);
  if (all.problems.length) return { code: 2, problems: all.problems };
  // Each feature with the shared files and its own steps only.
  const open = new Map(side === 'new' ? chosen.map((f) => [f.id, openFiles(root, context, f)]) : []);
  const locks = new Map(chosen.map((f) => [f.id, testsLock(root, f, context)]));
  if (side === 'new') {
    const reasons = chosen.flatMap(f => evaluateFeature(featureInput(root, f, { lock: locks.get(f.id), context })).runReasons);
    if (reasons.length) return { code: 1, reasons, problems: reasons.map(r => r.reason) };
  }
  const bddDir = path.join(root, BDD_DIR);
  const work = path.join(root, RUNS_DIR, '.work', side);
  fs.rmSync(work, { recursive: true, force: true });
  const evidenceDir = path.join(work, 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  const runId = `${now()}-${Math.random().toString(36).slice(2, 8)}`;
  const active = chosen.filter((f) => f.scenarios.some((s) => !excludedOn(s, side)));
  // Ctrl+C では終了処理を通らないため、起動前に前回の成功を置き換える。
  for (const f of chosen) saveRun(root, side, f.id, runId, { buildId: opts.buildId, execution: { status: 'running', run: runId }, scenarios: {} });
  const env = {
    ...process.env,
    SPEC_RELAY_SIDE: side,
    SPEC_RELAY_BASE_URL: base.url.href,
    SPEC_RELAY_ROOT: root,
    SPEC_RELAY_BDD_OUT: evidenceDir,
    SPEC_RELAY_BDD_OUTPUT: path.join(work, 'test-results'),
    SPEC_RELAY_BDD_TAGS: tagFilter(side),
    SPEC_RELAY_RESET: opts.reset ?? '',
  };
  const timeoutMs = Math.max(1, Number(opts.timeoutMinutes) || 60) * 60 * 1000;
  const outcomes = new Map();
  let outside; let system; let stillAnswers = false;
  const start = async () => {
    if (outsideDeps.deps.length) {
      outside = await startOutside(root, outsideDeps.deps, { record: Boolean(opts.record), bddDir });
      if (outside.problem) return outside.problem;
      env.SPEC_RELAY_OUTSIDE = outside.control;
    }
    if (opts.start) {
      system = await startSystem(opts.start, root, base.url, { waitMs: (Number(opts.waitSeconds) || 60) * 1000 });
      if (system.problem) return system.problem;
    } else if (!(await systemAnswers(base.url.href))) return `${base.url.href} から応答がありません。${side === 'old' ? '元のシステムのテスト用コピーを起動してください。本番環境は絶対に使用しないでください。' : '新しいシステムを起動するか、--start を指定してください。'}`;
    return null;
  };
  try {
    const problem = active.length ? await start().catch((err) => err.message) : null;
    if (system?.output) problems.push(system.output);
    for (const f of active) {
      if (problem) { outcomes.set(f.id, { stage: 'start', launchError: problem }); continue; }
      const steps = Object.keys(locks.get(f.id).files).filter((rel) => /^steps\/.+\.(?:m|c)?[jt]s$/.test(rel));
      const fenv = {
        ...env,
        SPEC_RELAY_BDD_FEATURES: JSON.stringify([posix(path.relative(bddDir, path.join(root, f.file)))]),
        SPEC_RELAY_BDD_STEPS: JSON.stringify(steps),
        SPEC_RELAY_BDD_ADAPTER: ownAdapter(root, side, f, context) ?? '',
      };
      const invoke = async (pkg, name, args) => {
        let bin;
        try { bin = binOf(bddDir, pkg, name); }
        catch { return { launchError: `the scenario tools are not installed in ${BDD_DIR}/: run \`npm ci\` in that folder once` }; }
        try { return await execute(bin, args, { cwd: bddDir, env: fenv, timeoutMs }); }
        catch (err) { return { launchError: err.message }; }
      };
      const gen = await invoke('playwright-bdd', 'bddgen', ['-c', 'playwright.config.mjs']);
      if (processFailure(gen)) outcomes.set(f.id, { stage: 'bddgen', ...gen });
      else {
        const ran = await invoke('@playwright/test', 'playwright', ['test', '-c', 'playwright.config.mjs', '--workers=1', '--retries=0', '--reporter=list']);
        outcomes.set(f.id, { stage: 'playwright', ...ran });
      }
    }
  } finally {
    stillAnswers = Boolean(await system?.stop?.());
    await outside?.stop?.();
  }
  // 強制終了で書きかけの証拠が残っても、他の例の結果は保存する。
  const records = [];
  for (const name of fs.readdirSync(evidenceDir).filter((n) => n.endsWith('.json'))) {
    try {
      const row = JSON.parse(fs.readFileSync(path.join(evidenceDir, name), 'utf8'));
      if (typeof row?.uri === 'string' && Array.isArray(row.evidence)) records.push(row);
    } catch { /* 対応する例を証拠不足として扱う */ }
  }
  // 外部応答の記録自体がテスト版を変えるので、その前に全機能の版とシナリオを検査する。
  const after = createProjectContext(root);
  const results = chosen.map((f) => record(root, side, f, records, { context: after, evidenceDir, open: open.get(f.id), buildId: opts.buildId, base: base.url.href, lock: locks.get(f.id), runId, outcome: outcomes.get(f.id) }));
  const recorded = opts.record && outside?.writeRecordings ? outside.writeRecordings(active.map((f) => f.id)) : [];
  fs.rmSync(work, { recursive: true, force: true });
  const timedOut = results.some((r) => r.execution.timedOut);
  const lines = [];
  // The next run would find it and stop, or judge the code as it was now.
  if (stillAnswers) lines.push(`Something still answers at ${base.url.origin} after the system was stopped: --start left a server running outside its own command (docker compose up -d, Start-Process, a service). Stop it before the next run.`);
  for (const r of results) {
    lines.push(`${r.feature} (${side}):`);
    const issue = executionProblem(r);
    if (issue) problems.push(issue);
    if (r.execution.stage === 'bddgen' && r.execution.status === 'failed') {
      problems.push(`bddgen が ${r.feature} のシナリオからテストを生成できませんでした。ステップの未定義や二重定義を確認してください。使えるのは共通ステップと steps/${r.feature}.mjs または steps/${r.feature}/ のステップだけです。`);
    }
    if (r.execution.status === 'not-required') lines.push('  自動実行の対象なし');
    for (const [id, s] of Object.entries(r.scenarios)) {
      if (s.status === 'excluded') { lines.push(`  -  ${id} not run here (${s.tag})`); continue; }
      const mark = s.status === 'passed' ? '✓' : '✗';
      const why = s.status === 'passed' ? '' : s.status === 'not-run' ? ' — did not run' : ` — ${shortError(s.pickles.find((p) => p.status !== 'passed'))}`;
      lines.push(`  ${mark}  ${id} ${s.name}${why}`);
    }
  }
  if (results.some((r) => r.execution.reason === 'EXAMPLE_FAILED')) {
    lines.push(side === 'old'
      ? '元のシステムは修正せず、シナリオまたはステップの誤りを直して再実行してください。'
      : '合意済みのシナリオと tests/bdd/ は変更せず、新しいシステムを修正してください。');
  }
  if (problems.length) lines.push('実行全体が失敗しました。原因を確認して再実行してください。');
  else if (active.length) lines.push(`${side} の自動実行が完了しました。結果は ${RUNS_DIR}/${side}/ にあります。`);
  for (const n of outside?.notes ?? []) lines.push(`Outside systems: ${n}`);
  if (recorded.length) lines.push(`Recorded the answers of the outside systems: ${recorded.join(', ')}. They are part of the tests now: run old once more without --record before the review.`);
  // What the system the kit started printed: the implementer needs its errors.
  if (problems.length && system?.tail) {
    const log = path.join(root, 'migration', '.work', `${side}-system.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, system.tail());
    lines.push(`The ${side} system's own output: ${posix(path.relative(root, log))}`);
  }
  for (const l of lines) out(l);
  return { code: problems.length ? 1 : 0, problems, results, timedOut };
}

// The first line of a failure and what was expected and received, on one line.
function shortError(pickle) {
  if (!pickle) return '';
  const lines = String(pickle.error ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const keep = [lines[0], ...lines.filter((l) => /^(Expected|Received)/.test(l))].filter(Boolean);
  const where = pickle.values ? ` [${Object.entries(pickle.values).map(([k, v]) => `${k} ${v}`).join(', ')}]` : '';
  return `${keep.join(' / ').slice(0, 400)}${where}`;
}

// Turns the records of one run into migration/runs/<side>/<feature id>.json.
export function record(root, side, feature, records, { evidenceDir, open = side === 'new' ? openFiles(root, null, feature) : undefined, base, lock, runId, buildId, outcome, context }) {
  const bddDir = path.join(root, BDD_DIR);
  const mine = records.filter((r) => posix(path.relative(root, path.resolve(bddDir, r.uri))) === feature.file);
  const source = fs.existsSync(path.join(root, feature.file)) && fs.readFileSync(path.join(root, feature.file), 'utf8').replace(/^\uFEFF/, '');
  const moved = !source || sha(source, 64) !== feature.sourceHash;
  const images = runImages(root, side, feature.id);
  fs.rmSync(images, { recursive: true, force: true });
  let expectedExamples = 0; let recordedExamples = 0;
  const scenarios = {};
  for (const s of feature.scenarios) {
    const tag = excludedOn(s, side);
    if (tag) { scenarios[s.id] = { name: s.name, hash: s.hash, status: 'excluded', tag, pickles: [] }; continue; }
    const pickles = s.pickles.map((p) => {
      expectedExamples += 1;
      const identity = { exampleKey: p.exampleKey, line: p.line, values: p.values };
      const matches = mine.filter((r) => r.line === p.line);
      if (moved || matches.length !== 1) {
        const reason = moved ? '実行中にシナリオファイルが変わりました' : `対応する実行記録が${matches.length}件あります（1件必要です）`;
        return { ...identity, status: 'failed', error: `${feature.file}:${p.line}：${reason}。再実行してください`, evidence: [] };
      }
      recordedExamples += 1;
      const [rec] = matches;
      const keepImage = (file) => {
        if (!file) return;
        fs.mkdirSync(images, { recursive: true });
        fs.copyFileSync(path.join(evidenceDir, file), path.join(images, file));
      };
      for (const e of rec.evidence) if (e.kind === 'shot') keepImage(e.file);
      keepImage(rec.last);
      return {
        ...identity, status: rec.status, error: rec.error, failedStep: rec.failedStep, evidence: rec.evidence,
        // Recorded by the kit for every scenario: what the scenario went through.
        visits: rec.visits ?? [], requests: rec.requests ?? [], last: rec.last ?? null, checks: rec.checks ?? [], ...(rec.data ? { data: rec.data } : {}),
        ...(rec.writeCounts !== undefined ? { writeCounts: rec.writeCounts } : {}),
        ...(rec.trailCut ? { trailCut: true } : {}),
        ...(rec.stateAfter ? { stateAfter: rec.stateAfter } : {}),
        ...(rec.outside ? { outside: rec.outside } : {}),
      };
    });
    const status = pickles.every((p) => p.status === 'passed') ? 'passed' : pickles.some((p) => p.status === 'not-run') && !pickles.some((p) => p.status === 'failed' || p.status === 'timedOut') ? 'not-run' : 'failed';
    scenarios[s.id] = { name: s.name, hash: s.hash, status, pickles };
  }
  // The screenshots kept beside the record, by hash, so a changed or missing
  // one is named later (recordState); the record itself is sealed.
  const kept = {};
  try { for (const name of fs.readdirSync(images).sort()) kept[name] = shaBytes(fs.readFileSync(path.join(images, name))); } catch { /* no screenshots */ }
  const current = testsLock(root, feature, context);
  const { stage = null, code = null, signal = null, timedOut = false, launchError } = outcome ?? {};
  const failure = outcome && processFailure(outcome);
  let status = 'failed';
  let reason = failure;
  if (!failure) {
    if (moved || (open && lockChanges(open, openFiles(root, context, feature)).length) || current.problems.length || current.hash !== lock.hash) reason = 'TESTS_CHANGED';
    else if (!expectedExamples) { status = 'not-required'; reason = 'ALL_EXCLUDED'; }
    else if (recordedExamples !== expectedExamples) { status = 'missing-evidence'; reason = 'MISSING_EVIDENCE'; }
    else if (!outcome) reason = 'PROCESS_UNCONFIRMED';
    else if (Object.values(scenarios).some((s) => !['passed', 'excluded'].includes(s.status))) reason = 'EXAMPLE_FAILED';
    else status = 'passed';
  }
  const execution = { status, stage, code, signal, timedOut, reason, expectedExamples, recordedExamples, ...(launchError ? { launchError } : {}) };
  // An old run records the analysis version it saw, so coverage can tell
  // whether a rule's source changed after the evidence was gathered.
  // testsLock stays separate: mapping or rule edits never stale a run.
  let analysis;
  if (side === 'old') {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(root, 'migration/analysis/manifest.json'), 'utf8'));
      if (manifest?.files && Array.isArray(manifest.candidates)) {
        analysis = { files: manifest.files, candidateIds: manifest.candidates.map((c) => c.id).sort() };
      }
    } catch { /* no analysis: nothing to record */ }
  }
  return saveRun(root, side, feature.id, runId, { buildId, execution, base, lock: lock.hash, lockFiles: lock.files, ...(side === 'new' ? { open } : {}), ...(analysis ? { analysis } : {}), images: kept, scenarios });
}
