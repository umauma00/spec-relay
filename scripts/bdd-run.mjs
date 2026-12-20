// Running the scenarios on the old and the new system (bdd.mjs run), split
// out of bdd.mjs: starting the systems and the outside stand-ins, driving
// playwright-bdd, and recording what each scenario did. The questions,
// approvals and status stay in bdd.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chainProblem, killTree, track } from './run.mjs';
import { answers as systemAnswers, baseUrl, startSystem } from './system.mjs';
import { readOutside, startOutside } from './outside.mjs';
import { OLD_SYSTEM, readConfig } from './config.mjs';
import { posix } from './util.mjs';
import {
  BDD_DIR, FEATURES_DIR, RUNS_DIR, excludedOn, gherkinLib, lockChanges, openFiles,
  readAgreed, readFeatures, readRun, recordState, runFile, runImages, safeName, sealRecord, sha, shaBytes, tagFilter, testsLock,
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

// Runs a Node.js program with the output shown as it comes; resolves to
// { code, timedOut }.
function runNode(file, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { cwd, env, stdio: 'inherit', windowsHide: true, ...(process.platform === 'win32' ? {} : { detached: true }) });
    const untrack = track(child);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child, process.platform); }, timeoutMs);
    child.on('exit', (code) => { clearTimeout(timer); untrack(); resolve({ code: code ?? 1, timedOut }); });
    child.on('error', () => { clearTimeout(timer); untrack(); resolve({ code: 1, timedOut }); });
  });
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
export function newRunProblems(root, feature, lock) {
  const problems = [];
  const agreedRel = `migration/review/${safeName(feature.id)}/agreed.json`;
  const oldRel = `${RUNS_DIR}/old/${safeName(feature.id)}.json`;
  const oldPrefix = `${RUNS_DIR}/old/`;
  // Records changed after the kit wrote them (seals, screenshot hashes, or
  // unreadable/non-object JSON) judge nothing: pull agreed.json and runs/old/
  // problems directly from recordState.
  const relevant = recordState(root, feature.id).problems.filter((p) => p.startsWith(`${agreedRel} `) || p.startsWith(oldPrefix));
  const agreed = readAgreed(root, feature.id);
  const agreedObj = agreed && typeof agreed === 'object' && !Array.isArray(agreed) ? agreed : null;
  if (!agreedObj) return relevant.length ? relevant : [`${feature.id}: not agreed yet (bdd.mjs agree ${feature.id})`];
  problems.push(...relevant);
  const agreedScenarios = agreedObj.scenarios && typeof agreedObj.scenarios === 'object' && !Array.isArray(agreedObj.scenarios) ? agreedObj.scenarios : {};
  for (const s of feature.scenarios) {
    if (agreedScenarios[s.id] === undefined) problems.push(`${s.id}: added after the agreement; ask the reviewers about it first`);
    else if (agreedScenarios[s.id] !== s.hash) problems.push(`${s.id}: changed after the agreement; ask the reviewers about it again`);
  }
  for (const id of Object.keys(agreedScenarios)) if (!feature.scenarios.some((s) => s.id === id)) problems.push(`${id}: agreed, but no longer in ${feature.file}`);
  const old = readRun(root, 'old', feature.id);
  const oldObj = old && typeof old === 'object' && !Array.isArray(old) ? old : null;
  // A feature whose scenarios all stay off the old system has nothing to run there.
  if (!oldObj) { if (!problems.some((p) => p.startsWith(`${oldRel} `)) && feature.scenarios.some((s) => !excludedOn(s, 'old'))) problems.push(`${feature.id}: no run on the old system`); }
  else {
    if (oldObj.lock !== lock.hash) problems.push(`${feature.id}: tests/bdd/ changed after the last run on the old system (${lockChanges(oldObj.lockFiles, lock.files).slice(0, 8).join(', ')}); run them on the old system again first`);
    for (const s of feature.scenarios) {
      if (excludedOn(s, 'old')) continue;
      const r = oldObj.scenarios?.[s.id];
      if (!r || r.hash !== s.hash || r.status !== 'passed') problems.push(`${s.id}: did not pass on the old system as it is now`);
    }
  }
  return problems;
}

export async function run(root, side, opts, { out = console.log } = {}) {
  const problems = [];
  if (side !== 'old' && side !== 'new') return { code: 2, problems: ['run old or run new'] };
  if (!opts.base) problems.push('--base is required: the address of the running system');
  for (const [flag, command] of [['--start', opts.start], ['--reset', opts.reset]]) {
    const chained = command ? chainProblem(command) : null;
    if (chained) problems.push(`the ${flag} command ${chained}`);
  }
  const lib = gherkinLib(root);
  if (lib.problem) return { code: 2, problems: [lib.problem] };
  const { features, problems: read } = readFeatures(root, lib);
  if (read.length) return { code: 2, problems: read };
  const chosen = pick(features, opts.features, problems);
  if (!chosen.length && !problems.length) problems.push(`no feature files under ${FEATURES_DIR}/`);
  const base = opts.base ? baseUrl(opts.base, opts.allow) : {};
  if (base.problem) problems.push(base.problem);
  const outsideDeps = readOutside(root, path.join(root, BDD_DIR), opts.allow ?? []);
  problems.push(...outsideDeps.problems);
  if (side === 'old' && oldSystem(root) === 'none') problems.push('migration/kit.json says the old system cannot run (oldSystem: none): every scenario is @元で未確認. If a test copy runs now, the person says so and setup.mjs --old-system runs (or partly) --apply records it first');
  if (opts.record && side !== 'old') problems.push('--record is for the old system: the answers of the outside systems are recorded once, on the old run, before the review');
  if (opts.record && !outsideDeps.deps.some((d) => d.level === 2)) problems.push(`--record records the level 2 dependencies of ${BDD_DIR}/stubs.json, and it names none`);
  if (problems.length) return { code: 2, problems };
  const all = testsLock(root);
  if (all.problems.length) return { code: 2, problems: all.problems };
  // Each feature with the shared files and its own steps only.
  const locks = new Map(chosen.map((f) => [f.id, testsLock(root, f)]));
  if (side === 'new') {
    const blocked = chosen.flatMap((f) => newRunProblems(root, f, locks.get(f.id)));
    if (blocked.length) return { code: 1, problems: blocked };
  }
  const bddDir = path.join(root, BDD_DIR);
  const work = path.join(root, RUNS_DIR, '.work', side);
  fs.rmSync(work, { recursive: true, force: true });
  const evidenceDir = path.join(work, 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  let bddgen; let playwright;
  try { bddgen = binOf(bddDir, 'playwright-bdd', 'bddgen'); playwright = binOf(bddDir, '@playwright/test', 'playwright'); } catch { return { code: 2, problems: [`the scenario tools are not installed in ${BDD_DIR}/: run \`npm ci\` in that folder once`] }; }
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
  // The outside systems first: a system may call them while it starts.
  let outside = null;
  if (outsideDeps.deps.length) {
    outside = await startOutside(root, outsideDeps.deps, { record: Boolean(opts.record), bddDir: path.join(root, BDD_DIR) });
    if (outside.problem) return { code: 1, problems: [outside.problem] };
    env.SPEC_RELAY_OUTSIDE = outside.control;
  }
  let system = null;
  if (opts.start) {
    system = await startSystem(opts.start, root, base.url, { waitMs: (Number(opts.waitSeconds) || 60) * 1000 });
    if (system.problem) { await outside?.stop(); return { code: 1, problems: [system.problem, system.output].filter(Boolean) }; }
  } else if (!(await systemAnswers(base.url.href))) {
    await outside?.stop();
    return { code: 1, problems: [`nothing answers at ${base.url.href}: start the ${side === 'old' ? 'old system (a test copy, never production)' : 'new system, or pass --start'} first`] };
  }
  let timedOut = false;
  const genFailed = [];
  try {
    for (const f of chosen) {
      const steps = Object.keys(locks.get(f.id).files).filter((rel) => /^steps\/.+\.(?:m|c)?[jt]s$/.test(rel));
      const fenv = {
        ...env,
        SPEC_RELAY_BDD_FEATURES: JSON.stringify([posix(path.relative(bddDir, path.join(root, f.file)))]),
        SPEC_RELAY_BDD_STEPS: JSON.stringify(steps),
      };
      const gen = await runNode(bddgen, ['-c', 'playwright.config.mjs'], { cwd: bddDir, env: fenv, timeoutMs });
      if (gen.code !== 0) { genFailed.push(f.id); continue; }
      const ran = await runNode(playwright, ['test', '-c', 'playwright.config.mjs', '--workers=1', '--retries=0', '--reporter=list'], { cwd: bddDir, env: fenv, timeoutMs });
      if (ran.timedOut) timedOut = true;
    }
  } finally {
    if (system) await system.stop();
    await outside?.stop();
  }
  if (genFailed.length) {
    fs.rmSync(work, { recursive: true, force: true });
    return { code: 1, problems: [`bddgen could not turn the scenarios of ${genFailed.join(', ')} into tests (above: usually a step without a definition, or one defined twice; a feature uses the shared steps and its own, steps/<ID>.mjs or steps/<ID>/, never another feature's)`] };
  }
  const records = fs.readdirSync(evidenceDir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(fs.readFileSync(path.join(evidenceDir, n), 'utf8')));
  // Recordings change the tests: this run keeps the lock from before them, so
  // the review waits for a run that replays them.
  const recorded = opts.record && outside ? outside.writeRecordings(chosen.map((f) => f.id)) : [];
  const runId = `${now()}-${Math.random().toString(36).slice(2, 8)}`;
  const results = chosen.map((f) => record(root, side, f, records, { evidenceDir, base: base.url.href, lock: locks.get(f.id), runId }));
  fs.rmSync(work, { recursive: true, force: true });
  const lines = [];
  let failed = 0;
  for (const r of results) {
    lines.push(`${r.feature} (${side}):`);
    for (const [id, s] of Object.entries(r.scenarios)) {
      if (s.status === 'excluded') { lines.push(`  -  ${id} not run here (${s.tag})`); continue; }
      if (s.status !== 'passed') failed += 1;
      const mark = s.status === 'passed' ? '✓' : '✗';
      const why = s.status === 'passed' ? '' : s.status === 'not-run' ? ' — did not run' : ` — ${shortError(s.pickles.find((p) => p.status !== 'passed'))}`;
      lines.push(`  ${mark}  ${id} ${s.name}${why}`);
    }
  }
  lines.push(failed ? `${failed} scenario(s) did not pass on the ${side} system.${side === 'old' ? ' On the old system the scenario or its steps are wrong, never the old system: fix them and run again.' : ' Fix the new system; the scenarios and tests/bdd/ stay as agreed.'}` : `Every scenario passed on the ${side} system. Results: ${RUNS_DIR}/${side}/`);
  for (const n of outside?.notes ?? []) lines.push(`Outside systems: ${n}`);
  if (recorded.length) lines.push(`Recorded the answers of the outside systems: ${recorded.join(', ')}. They are part of the tests now: run old once more without --record before the review.`);
  // What the system the kit started printed: the implementer needs its errors.
  if (failed && system?.tail) {
    const log = path.join(root, 'migration', '.work', `${side}-system.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, system.tail());
    lines.push(`The ${side} system's own output: ${posix(path.relative(root, log))}`);
  }
  for (const l of lines) out(l);
  return { code: failed ? 1 : 0, results, timedOut };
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
export function record(root, side, feature, records, { evidenceDir, base, lock, runId }) {
  const bddDir = path.join(root, BDD_DIR);
  const mine = records.filter((r) => posix(path.relative(root, path.resolve(bddDir, r.uri))) === feature.file);
  const source = fs.existsSync(path.join(root, feature.file)) && fs.readFileSync(path.join(root, feature.file), 'utf8').replace(/^\uFEFF/, '');
  const moved = !source || sha(source, 64) !== feature.sourceHash;
  const images = runImages(root, side, feature.id);
  fs.rmSync(images, { recursive: true, force: true });
  const scenarios = {};
  for (const s of feature.scenarios) {
    const tag = excludedOn(s, side);
    if (tag) { scenarios[s.id] = { name: s.name, hash: s.hash, status: 'excluded', tag, pickles: [] }; continue; }
    const pickles = s.pickles.map((p) => {
      const identity = { exampleKey: p.exampleKey, line: p.line, values: p.values };
      const matches = mine.filter((r) => r.line === p.line);
      if (moved || matches.length !== 1) {
        const reason = moved ? '実行中にシナリオファイルが変わりました' : `対応する実行記録が${matches.length}件あります（1件必要です）`;
        return { ...identity, status: 'failed', error: `${feature.file}:${p.line}：${reason}。再実行してください`, evidence: [] };
      }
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
  const result = sealRecord({ kind: 'spec-relay-bdd-run', side, feature: feature.id, at: now(), run: runId, base, kit: kitVersion(), lock: lock.hash, lockFiles: lock.files, ...(side === 'new' ? { open: openFiles(root) } : {}), images: kept, scenarios });
  fs.mkdirSync(path.dirname(runFile(root, side, feature.id)), { recursive: true });
  fs.writeFileSync(runFile(root, side, feature.id), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
