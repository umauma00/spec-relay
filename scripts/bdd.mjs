#!/usr/bin/env node
// The scenarios of a migration, from the old system to the business review
// to the new system. Run in the migration's repository (or pass --root DIR).
//
//   node bdd.mjs init
//        copies the kit's template to tests/bdd/ (the pinned playwright-bdd and
//        Playwright, the configuration, support.mjs, adapters/) and creates
//        migration/features/; then run `npm ci` in tests/bdd once
//   node bdd.mjs run old --base URL [--start "<command>"] [--feature ID] [--reset "<command>"] [--allow-host HOST]
//     (--allow-host also lets a tests/bdd/stubs.json target on that host)
//        [--wait-seconds N] [--timeout-minutes N] [--record]
//        runs the scenarios against the old system (a test copy; running, or
//        started and stopped by the kit with --start) and
//        writes migration/runs/old/<feature id>.json with each scenario's
//        result and its evidence (screenshots, rows, mails). Scenarios tagged
//        @変更, @元で未確認 or @手動 do not run on the old system. The outside
//        systems of tests/bdd/stubs.json are played by the kit on both runs
//        (scripts/outside.mjs); --record sends the calls of the level 2 ones
//        to their test environment once and keeps the answers for later runs.
//   node bdd.mjs gaps ID
//        what the scenarios leave out, from the last run on the old system:
//        entry points of the feature in plan.md that no scenario reached (by
//        address and method; an entry that is not an address is listed for a
//        person), and 結果 steps whose definition made no check (expect)
//   node bdd.mjs review ID [--out FILE] [--dev] [--draft]
//        writes the review page of a feature: one HTML file for the business
//        side, with every scenario as it ran on the old system. Refused while
//        a scenario has not passed there as it is now (--draft writes it anyway,
//        marked as a draft). --dev adds the source references and the feature
//        file, for developers only.
//   node bdd.mjs import FILE...
//        takes in the answers reviewers sent back: the .json file the page
//        writes, or a mail (.txt, .eml) with the block 「回答をコピー」 makes
//   node bdd.mjs import FOLDER
//        the same for every .json, .txt and .eml file in the folder
//   node bdd.mjs agree ID [--tests-changed-after-review]
//        records the agreement (migration/review/<ID>/agreed.json) when every
//        scenario has 「このままでよい」 from a reviewer for its current text,
//        and no other answer; lists what stands in the way otherwise. Refused
//        when tests/bdd/ changed after the page the answers came from was made,
//        unless a person read the change (then the flag records it)
//   node bdd.mjs run new --base URL [--start "<command>"] [--feature ID] [--reset "<command>"] [--allow-host HOST]
//        [--wait-seconds N] [--timeout-minutes N]
//        runs the same scenarios against the new system. Refused unless the
//        feature is agreed as it is now and the old run used the tests as
//        they are now (a test must pass on the old system before it may judge
//        the new one). With --start the kit starts and stops the new system;
//        when scenarios fail, its output is kept in migration/.work/<side>-system.log.
//   node bdd.mjs compare ID [--out FILE]
//        the old and the new run side by side beyond what the steps check: the
//        screens, the requests the browser sent, the data changes (adapters
//        with snapshot()) and the last screens, pixel by pixel in the page:
//        migration/runs/compare/<ID>.html. check lists the same differences
//   node bdd.mjs finish [--new FILE|FOLDER] [--accept-differences]
//        the end: every feature agreed and passed on the new system in one
//        run, nothing left out (gaps), no difference beyond what the steps
//        check unless the person accepted them (--accept-differences), the
//        new schema checked against the old DDL once more (--new),
//        and migration/finish.md, the report for the person (the @手動,
//        @元で未確認, @変更 and @推定 scenarios, the outside systems, the
//        differences left, the decisions of plan.md)
//   node bdd.mjs ddl --new FILE|FOLDER [--old FILE|FOLDER]
//        the new schema against the old DDL by name (tables, columns, column
//        counts); the old one defaults to 「DDL のファイル：」 in
//        migration/survey/database.md, the exceptions come from design.md
//   Each feature runs with the shared files of tests/bdd/ and its own steps
//   (steps/<ID>.mjs, steps/<ID>/), never another feature's.
//   node bdd.mjs reopen ID
//        sets an agreement aside (kept as agreed-<time>.json) so that agreed
//        scenarios may change; they go through the old system and the review again
//   node bdd.mjs approve survey|design
//        records that the person approved the survey (migration/survey/*.md
//        and migration/plan.md) or the target design (migration/design.md):
//        migration/approvals.json with each file's hash. The survey needs every
//        entry point of survey/inventory.md in a feature of plan.md
//   (every command takes --root DIR, the repository; default: the current folder)
//   node bdd.mjs check ID
//        whether the feature is done: agreed, and every scenario passed on the
//        new system with the same tests that passed on the old one
//   node bdd.mjs questions migrate|sync
//        migrate: move the structured fields of the running questions
//        (migration/questions.md) into migration/questions.json, which is
//        then their source of truth, and render questions.md as its view;
//        sync: render the view again after the JSON was edited. Without
//        the JSON file, questions.md is read as before
//   node bdd.mjs status [--json]
//        the survey and the design, every feature of plan.md (and any other
//        feature file) and how far it is, and what comes next
//
// Every record these commands write (approvals, runs, answers, agreements,
// the page locks, finish) carries a seal (`sealed`): a record changed after
// the kit wrote it is named by status, check and finish instead of trusted,
// and the commands that would decide on it refuse. Records from before seals
// are accepted as they are and named by status. See scripts/bdd-model.mjs.
//
// Exits 0 when the command succeeded, 1 when it ran and the answer is no
// (a failed scenario, an agreement not reached), 2 on bad usage.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chainProblem, killTree, track, stopAllOnSignal } from './run.mjs';
import { answers as systemAnswers, baseUrl, startSystem } from './system.mjs';
import { compareRuns, differenceLines, findGaps } from './bdd-trail.mjs';
import { allowedChanges, compareDdl, readDdl } from './ddl.mjs';
import { readOutside, startOutside } from './outside.mjs';
import { OLD_SYSTEM, readConfig } from './config.mjs';
import { QUESTIONS_JSON, QUESTIONS_VIEW_COMMENT, isOpenQuestion, loadRunningQuestions, renderQuestionsMarkdown, syncQuestionsMarkdown, validateQuestionsJson, writeQuestionsJson } from './questions.mjs';
import {
  ANSWERS_KIND, BDD_DIR, CHOICES, FEATURES_DIR, RUNS_DIR, TAG, agreedFile, agreementProblems, answerState, excludedOn,
  featureDirs, gherkinLib, lockChanges, openFiles, pageLockFile, readAgreed, readAnswers, readFeatures, readRun, recordProblem, recordSeal, recordState, reviewDir, reviewedLocks, runFile, runImages, safeName, sealRecord, sha, shaBytes, tagFilter, testsLock,
} from './bdd-model.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kitVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version; } catch { return 'unknown'; } };
const posix = (p) => p.split(path.sep).join('/');
const now = () => new Date().toISOString();

// --- options ------------------------------------------------------------------------

const VALUE = new Set(['--base', '--feature', '--reset', '--allow-host', '--start', '--wait-seconds', '--timeout-minutes', '--out', '--root', '--old', '--new']);
const FLAG = new Set(['--dev', '--draft', '--json', '--tests-changed-after-review', '--record', '--accept-differences']);
export function parseArgs(argv) {
  const opts = { positional: [], features: [], allow: [], old: [], new: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (FLAG.has(a)) { opts[a.slice(2)] = true; continue; }
    if (VALUE.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return { problem: `${a} needs a value` };
      i += 1;
      if (a === '--feature') opts.features.push(v);
      else if (a === '--allow-host') opts.allow.push(v.toLowerCase());
      else if (a === '--old' || a === '--new') opts[a.slice(2)].push(v);
      else opts[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
      continue;
    }
    if (a.startsWith('--')) return { problem: `unknown option ${a}` };
    opts.positional.push(a);
  }
  return opts;
}

// --- init ---------------------------------------------------------------------------

export function init(root) {
  const from = path.join(KIT, 'templates', 'bdd');
  const to = path.join(root, BDD_DIR);
  const made = [];
  const copy = (src, dst) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') copy(s, d); continue; }
      if (fs.existsSync(d)) continue;
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(s, d);
      made.push(posix(path.relative(root, d)));
    }
  };
  copy(from, to);
  fs.mkdirSync(path.join(root, FEATURES_DIR), { recursive: true });
  const ignore = path.join(root, 'migration', '.gitignore');
  if (!fs.existsSync(ignore)) { fs.writeFileSync(ignore, '# What a run of the scenarios leaves while it runs.\nruns/.work/\n'); made.push('migration/.gitignore'); }
  return { made };
}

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
const OLD_SYSTEM_JA = { runs: '動かせる', partly: '一部だけ動かせる', none: '動かせない', unknown: 'まだ分からない' };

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
function record(root, side, feature, records, { evidenceDir, base, lock, runId }) {
  const bddDir = path.join(root, BDD_DIR);
  const mine = records.filter((r) => posix(path.relative(root, path.resolve(bddDir, r.uri))) === feature.file);
  const images = runImages(root, side, feature.id);
  fs.rmSync(images, { recursive: true, force: true });
  const scenarios = {};
  for (const s of feature.scenarios) {
    const tag = excludedOn(s, side);
    if (tag) { scenarios[s.id] = { name: s.name, hash: s.hash, status: 'excluded', tag, pickles: [] }; continue; }
    const pickles = s.pickles.map((p) => {
      const rec = mine.find((r) => r.line === p.line);
      if (!rec) return { line: p.line, values: p.values, status: 'not-run', error: '', evidence: [] };
      const keepImage = (file) => {
        if (!file) return;
        fs.mkdirSync(images, { recursive: true });
        fs.copyFileSync(path.join(evidenceDir, file), path.join(images, file));
      };
      for (const e of rec.evidence) if (e.kind === 'shot') keepImage(e.file);
      keepImage(rec.last);
      return {
        line: p.line, values: p.values, status: rec.status, error: rec.error, failedStep: rec.failedStep, evidence: rec.evidence,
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

// --- answers ------------------------------------------------------------------------

// The checksum the review page puts under a copied answer (FNV-1a of the UTF-8 bytes).
export function fnv(text) {
  let h = 0x811c9dc5;
  for (const b of Buffer.from(text, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
const BLOCK = /-----BEGIN SPEC-RELAY ANSWERS-----([\s\S]*?)-----END SPEC-RELAY ANSWERS ([0-9a-f]{8})-----/;

// The answers in a file the page wrote, or in a mail with the copied block:
// { answers } or { problem }.
export function parseAnswers(text) {
  let json = text.replace(/^\uFEFF/, '').trim();
  const block = json.match(BLOCK);
  if (block) {
    // Mail programs wrap and quote lines, save the body as HTML or as
    // quoted-printable: keep only the base64 characters. (A base64 block has
    // "=" only at its end, so "=" and two hex digits means quoted-printable.)
    let body = block[1].replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
    if (/=[0-9A-F]{2}/.test(body)) body = body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    body = body.replace(/^[ \t]*>+/gm, '').replace(/[^A-Za-z0-9+/=]/g, '');
    json = Buffer.from(body, 'base64').toString('utf8');
    if (fnv(json) !== block[2]) return { problem: 'the copied block was changed on the way (its checksum does not match); ask the reviewer to send the file 「回答を書き出す」 writes instead' };
  }
  let data;
  try { data = JSON.parse(json); } catch { return { problem: 'neither an answer file nor a mail with the copied answers (for a saved mail (.msg, .eml), copy the mail\'s text into a .txt file and import that)' }; }
  if (data?.kind !== ANSWERS_KIND || !Array.isArray(data.answers) || typeof data.feature !== 'string') return { problem: 'not an answer file of a spec-relay review page' };
  if (typeof data.reviewer !== 'string' || !data.reviewer.trim()) return { problem: 'the answers carry no reviewer name' };
  if (data.exportedAt !== undefined && typeof data.exportedAt !== 'string') return { problem: 'not an answer file of a spec-relay review page' };
  return { answers: data };
}

// A folder stands for the .json, .txt and .eml files in it (PowerShell does
// not expand answers\*.json for a program).
const answerFiles = (files) => files.flatMap((f) => {
  try { if (fs.statSync(f).isDirectory()) return fs.readdirSync(f).filter((n) => /\.(json|txt|eml)$/i.test(n)).sort().map((n) => path.join(f, n)); } catch { /* reported when read */ }
  return [f];
});

export function importAnswers(root, files, { out = console.log } = {}) {
  files = answerFiles(files);
  const lib = gherkinLib(root);
  const { features, problems } = readFeatures(root, lib);
  if (problems.length) return { code: 2, problems };
  const fails = [];
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { fails.push(`${file}: ${error.message}`); continue; }
    const parsed = parseAnswers(text);
    if (parsed.problem) { fails.push(`${file}: ${parsed.problem}`); continue; }
    const a = parsed.answers;
    const feature = features.find((f) => f.id === a.feature);
    if (!feature) { fails.push(`${file}: the answers are for ${a.feature}, which no feature file has`); continue; }
    const valid = a.answers.filter((x) => feature.scenarios.some((s) => s.id === x.id) && CHOICES[x.choice]);
    const dir = path.join(reviewDir(root, feature.id), 'answers');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${String(a.exportedAt ?? now()).replace(/[^0-9]/g, '').slice(0, 14)}-${safeName(a.reviewer.trim())}-${sha(JSON.stringify(a), 6)}.json`;
    fs.writeFileSync(path.join(dir, name), `${JSON.stringify(sealRecord({ ...a, reviewer: a.reviewer.trim(), answers: valid, importedAt: now() }), null, 2)}\n`);
    const current = valid.filter((x) => feature.scenarios.find((s) => s.id === x.id).hash === x.hash).length;
    out(`${feature.id}: ${a.reviewer.trim()} — ${valid.length} answer(s)${valid.length - current ? `, ${valid.length - current} to an earlier text of the scenario` : ''}${a.missing ? '; 書かれていない動き: ' + a.missing.replace(/\s+/g, ' ').slice(0, 200) : ''}`);
    for (const x of valid.filter((y) => y.choice !== 'keep')) out(`  ${x.id}: ${CHOICES[x.choice]}${x.comment ? ` — ${x.comment}` : ''}`);
  }
  return { code: fails.length ? 1 : 0, problems: fails };
}

const pageLock = (root, id, lock) => {
  try {
    const record = JSON.parse(fs.readFileSync(pageLockFile(root, id, lock), 'utf8'));
    return recordSeal(record) === 'broken' ? null : record.lockFiles ?? null;
  } catch { return null; }
};

export function agree(root, id, { out = console.log, testsChangedAfterReview = false } = {}) {
  const lib = gherkinLib(root);
  const { features, problems } = readFeatures(root, lib);
  if (problems.length) return { code: 2, problems };
  const feature = features.find((f) => f.id === id);
  if (!feature) return { code: 2, problems: [`no feature has the id ${id}`] };
  const answers = readAnswers(root, id);
  const lock = testsLock(root, feature);
  const blocked = agreementProblems(root, feature, { answers, lock, acceptTestChanges: testsChangedAfterReview });
  // The page records, the answers and the old run (with its screenshots) all
  // decide the agreement: a changed or unreadable one stops it.
  for (const p of recordState(root, id).problems) {
    if ((p.includes('/pages/') || p.includes('/answers/') || p.includes(`${RUNS_DIR}/old/`)) && !blocked.includes(p)) blocked.push(p);
  }
  if (blocked.length) return { code: 1, problems: blocked };
  const state = answerState(feature, answers);
  const reviewers = [...new Set(Object.values(state).flatMap((s) => s.current.map((a) => a.reviewer)))].sort();
  const reviewed = reviewedLocks(state);
  const changed = [...new Set(reviewed.filter((l) => l !== lock.hash).flatMap((l) => { const files = pageLock(root, id, l); return files ? lockChanges(files, lock.files) : ['(unknown: the page record is missing)']; }))].sort();
  const agreed = sealRecord({
    kind: 'spec-relay-agreed', feature: id, at: now(), reviewers, scenarios: Object.fromEntries(feature.scenarios.map((s) => [s.id, s.hash])), lock: lock.hash, lockFiles: lock.files,
    reviewedLocks: reviewed, ...(changed.length ? { testsChangedAfterReview: changed } : {}),
  });
  fs.mkdirSync(reviewDir(root, id), { recursive: true });
  fs.writeFileSync(agreedFile(root, id), `${JSON.stringify(agreed, null, 2)}\n`);
  out(`${id}: agreed (${feature.scenarios.length} scenario(s); ${reviewers.join(', ')}).${changed.length ? ` Recorded: tests/bdd/ changed after the review (${changed.join(', ')}).` : ''} The new system may now be run against it.`);
  return { code: 0 };
}

// Whether a feature is done: { done, problems, notices }.
export function check(root, feature, lock = testsLock(root, feature)) {
  const problems = newRunProblems(root, feature, lock);
  // Every record of the feature (the new run and its screenshots, the answers,
  // the page records): one changed after the kit wrote it is not done.
  for (const p of recordState(root, feature.id).problems) if (!problems.includes(p)) problems.push(p);
  const notices = [];
  const run = readRun(root, 'new', feature.id);
  if (!run) problems.push(`${feature.id}: not run on the new system yet`);
  else {
    if (run.lock !== lock.hash) problems.push(`${feature.id}: tests/bdd/ changed after the run on the new system; run it again`);
    for (const s of feature.scenarios) {
      if (excludedOn(s, 'new')) continue;
      const r = run.scenarios?.[s.id];
      if (!r || r.hash !== s.hash || r.status !== 'passed') problems.push(`${s.id}: did not pass on the new system as it is now`);
    }
  }
  const agreed = readAgreed(root, feature.id);
  if (agreed) {
    if (agreed.testsChangedAfterReview?.length) notices.push(`tests/bdd/ changed after the review and was agreed with --tests-changed-after-review: ${agreed.testsChangedAfterReview.join(', ')}`);
    const changed = lockChanges(agreed.lockFiles, lock.files);
    if (changed.length) notices.push(`tests/bdd/ changed after the agreement: ${changed.join(', ')}. The old system still passes them, but show the person the diff: a weaker check also passes.`);
  }
  if (run?.open && Object.keys(run.open).length) notices.push(`${Object.keys(run.open).map((f) => `${BDD_DIR}/${f}`).join(' and ')}: written for the new system and not locked; a person reads them before calling the feature done (a translation there can make a step pass, too)`);
  for (const s of feature.scenarios) if (s.tags.includes('@手動')) notices.push(`${s.id}: checked by a person (@手動), not by a run`);
  // What the steps do not check: other screens, requests or data on the new system.
  const old = readRun(root, 'old', feature.id);
  if (old && run) {
    const lines = differenceLines(compareRuns(feature, old, run));
    const SHOWN = 15;
    if (lines.length) notices.push(`the new system went other ways than the old one where the steps do not look (bdd.mjs compare ${feature.id} shows them side by side; a person decides whether each is meant):\n${lines.slice(0, SHOWN).map((l) => `    ${l}`).join('\n')}${lines.length > SHOWN ? `\n    … and ${lines.length - SHOWN} more` : ''}`);
  }
  return { done: problems.length === 0, problems, notices };
}

// What the scenarios of a feature leave out, from its last run on the old system.
export function gaps(root, feature) {
  const planned = readPlan(root).find((p) => safeName(p.id).toLowerCase() === safeName(feature.id).toLowerCase());
  if (oldSystem(root) === 'none') {
    // Nothing ran on the old system: what a run measures cannot be measured,
    // and every scenario says it was written from the code only.
    const g = findGaps(feature, null, [], []);
    const problems = g.problems.filter((p) => !p.startsWith(`${feature.id}: no run on the old system`));
    for (const s of feature.scenarios) if (!excludedOn(s, 'old')) problems.push(`${s.id}: the old system cannot run (migration/kit.json oldSystem: none), so it needs ${TAG.unverified} (or ${TAG.change} or ${TAG.manual})`);
    return { entries: (planned?.entries ?? []).map((entry) => ({ entry, reached: false, manual: true })), unchecked: [], problems, notes: ['the old system cannot run: entry points and empty 結果 steps cannot be measured; the checker and the business review are all there is'] };
  }
  const oldRun = readRun(root, 'old', feature.id);
  const g = findGaps(feature, oldRun, planned?.entries ?? [], readOutside(root, path.join(root, BDD_DIR)).deps);
  const problem = recordProblem(`${RUNS_DIR}/old/${safeName(feature.id)}.json`, oldRun);
  if (problem) g.problems.push(problem);
  return g;
}

// The old DDL against the new schema, by name: { code, problems, allowed }.
export function ddl(root, { old = [], new: nw = [] } = {}) {
  const from = old.length ? old : oldDdlFiles(root);
  if (!from.length) return { code: 2, problems: ['no old DDL: pass --old FILE|FOLDER, or write it after 「DDL のファイル：」 in migration/survey/database.md'] };
  if (!nw.length) return { code: 2, problems: ['--new FILE|FOLDER is required: the new system\'s schema (its migrations, or a dump of the test database)'] };
  const missing = [...from, ...nw].filter((p) => !fs.existsSync(path.resolve(root, p)));
  if (missing.length) return { code: 2, problems: missing.map((p) => `${p}: not found`) };
  const before = readDdl(from.map((p) => path.resolve(root, p)));
  const after = readDdl(nw.map((p) => path.resolve(root, p)));
  const warnings = [...before.warnings.map((w) => `old: ${w}`), ...after.warnings.map((w) => `new: ${w}`)];
  // Nothing read is no answer: "every old table is there" would hold for nothing.
  if (!before.tables.size) return { code: 2, problems: [`no CREATE TABLE could be read in ${from.join(', ')}`, ...warnings] };
  if (!after.tables.size) return { code: 2, problems: [`no CREATE TABLE could be read in ${nw.join(', ')}`, ...warnings] };
  const result = compareDdl(before.tables, after.tables, allowedChanges(readFile(root, 'migration/design.md') ?? ''));
  return { code: result.problems.length ? 1 : 0, ...result, warnings, counts: { old: before.tables.size, new: after.tables.size } };
}

// --- finish -------------------------------------------------------------------------

const FINISH_REPORT = 'migration/finish.md';
const FINISH_RECORD = 'migration/runs/finish.json';
const DDL_FILE = (root) => oldDdlFiles(root).length > 0;
const LEVELS = { 1: '1 検証環境', 2: '2 記録と再生', 3: '3 契約から作った応答（推定）', 4: '4 送らずに受けるだけ' };

// The end of the migration: every feature done in one run of the new system,
// nothing left out (gaps), no difference beyond what the steps check unless the
// person accepted it (--accept-differences), the database names checked, and
// migration/finish.md, the report for the person: { code, problems, file }.
export function finish(root, { new: nw = [], 'accept-differences': accept = false } = {}) {
  const problems = [];
  const st = status(root);
  problems.push(...st.problems);
  if (!st.steps.survey.approved || st.steps.survey.changed.length) problems.push('the survey is not approved as it is now');
  if (!st.steps.design.approved || st.steps.design.changed.length) problems.push('the target design is not approved as it is now');
  const running = runningQuestionsFrom(root);
  const openRunning = running.questions.filter((q) => !q.example && isOpenQuestion(q));
  if (openRunning.length) problems.push(`${running.source === 'json' ? QUESTIONS_JSON : QUESTIONS} 「進行中の質問」 not answered yet: ${openRunning.map((q) => q.heading).slice(0, 12).join(', ')}; ask the person and write the answers`);
  for (const r of st.rows.filter((x) => !x.written)) problems.push(`${r.id}: in plan.md, but no scenarios are written`);
  const lib = gherkinLib(root);
  const { features } = lib.problem ? { features: [] } : readFeatures(root, lib);
  if (!features.length) problems.push(`no feature files under ${FEATURES_DIR}/`);
  const rows = [];
  for (const f of features) {
    const c = check(root, f);
    for (const p of c.problems) problems.push(p);
    const nwRun = readRun(root, 'new', f.id);
    const oldRun = readRun(root, 'old', f.id);
    const onNew = f.scenarios.filter((s) => !excludedOn(s, 'new'));
    const passed = onNew.filter((s) => nwRun?.scenarios?.[s.id]?.hash === s.hash && nwRun.scenarios[s.id].status === 'passed').length;
    const differences = oldRun && nwRun ? differenceLines(compareRuns(f, oldRun, nwRun)) : [];
    if (differences.length && !accept) problems.push(`${f.id}: ${differences.length} difference(s) between the old and the new system that the steps do not check (bdd.mjs compare ${f.id}); decide with the person whether each is meant, fix the rest, then run finish --accept-differences`);
    // What gaps finds blocks the end too; a feature that cannot run on the old
    // system at all has no old run to look in.
    // A feature with nothing to run on the old system has no old run to look in.
    const nothingOld = f.scenarios.every((s) => excludedOn(s, 'old'));
    for (const p of gaps(root, f).problems) if (!(nothingOld && p.startsWith(`${f.id}: no run on the old system`)) && !problems.includes(p)) problems.push(`gaps: ${p}`);
    rows.push({ f, run: nwRun?.run ?? null, passed, onNew: onNew.length, differences, open: Object.keys(nwRun?.open ?? {}) });
  }
  // One run for all: a feature built later must not have broken an earlier one.
  const runs = new Set(rows.map((r) => r.run));
  if (rows.length && (runs.size > 1 || runs.has(null))) problems.push('the features were last run on the new system in separate runs: run them all at once (bdd.mjs run new without --feature), so that a feature built later did not break an earlier one');
  let ddlResult = null;
  if (DDL_FILE(root)) {
    if (!nw.length) problems.push('the old system has DDL (survey/database.md): pass --new with the new schema, so its names are checked once more');
    else {
      ddlResult = ddl(root, { new: nw });
      if (ddlResult.code !== 0) problems.push(...(ddlResult.problems ?? []).map((x) => `ddl: ${x}`));
    }
  }
  // Sign-in swapped for the tests: each way says how it stays off in production.
  const signIns = tableRows(readFile(root, 'migration/design.md') ?? '', /ログインの扱い/).filter((r) => r.some((c) => c.trim()));
  // The sign-in answers: the ログイン questions after the survey, or the ログイン table of a 0.92 / 0.93 hearing.
  const hearingText = readFile(root, 'migration/survey/hearing.md') ?? '';
  const oldTable = hearingText.replace(/<!--[\s\S]*?-->/g, '').match(/^## ログイン\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? '';
  const signInAnswers = [
    ...tableRows(oldTable, null).map((r) => r.join(' ')),
    // The method the code showed (根拠) and the person's answer; never the recommendation alone.
    ...(hearingQuestions(hearingText) ?? []).filter((q) => !q.example && /ログイン|サインイン|認証/.test(`${q.category} ${q.heading}`)).flatMap((q) => [q.evidence, unanswered(q.answer) ? '' : q.answer]),
  ];
  // Whole words, as written (so `UserAssociation.php` or `idp_map.php` is no SSO), and the Japanese names.
  const federated = /(?<![A-Za-z])(?:SSO|SAML|OpenID|OIDC|IdP|IDP|Entra|Okta|Azure AD|Active Directory|Kerberos|NTLM)(?![a-z])|統合認証|シングルサインオン/.test(signInAnswers.join('\n'));
  if (federated && !signIns.length) problems.push('survey/hearing.md names SSO, an outside IdP or Windows sign-in, but design.md 「ログインの扱い」 lists no way the tests sign in: write it there (per role, old and new, and how it stays off in production)');
  for (const r of signIns) if (!String(r[4] ?? '').trim()) problems.push(`design.md 「ログインの扱い」: 「${r[0]}」 does not say how its test sign-in stays off in production (the 本番での無効化 column)`);
  const { deps } = readOutside(root, path.join(root, BDD_DIR));
  const tagged = (tag) => features.flatMap((f) => f.scenarios.filter((s) => s.tags.includes(tag)).map((s) => `- ${s.id} ${s.name}（${f.name}）`));
  const decided = (() => {
    const text = readFile(root, PLAN) ?? '';
    const m = text.match(/^##\s*決めたこと\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
    return m ? m[1].replace(/<!--[\s\S]*?-->/g, '').trim() : '';
  })();
  // The same broken record is named by status and by check; say it once.
  const unique = [...new Set(problems)];
  problems.length = 0;
  problems.push(...unique);
  const ok = problems.length === 0;
  const md = [
    '# 移行の仕上げ',
    '',
    `${now().slice(0, 16).replace('T', ' ')}（UTC）・spec-relay ${kitVersion()}・${ok ? '**完了**' : '**まだ終わっていません**'}`,
    '',
    `元のシステム：${OLD_SYSTEM_JA[oldSystem(root)] ?? oldSystem(root)}${oldSystem(root) === 'none' ? '。**すべてのシナリオは、元のプログラムを読んで書き、業務の方のレビューだけで合意したものです。** 元のシステムで同じ動きをすることは確かめていません。' : ''}`,
    '',
    ...(ok ? [] : ['## 残っていること', '', ...problems.map((x) => `- ${x}`), '']),
    '## 機能ごとの結果',
    '',
    '新しいシステムで、合意したシナリオを動かした結果です。「違い」は、手順が確かめていない所（画面の流れ・書き込み・データ・外部への送信）で元と違った数です。',
    '',
    '| 機能 | 名前 | 新で通過 | 違い | 変更 | 手動 | 元で未確認 | 推定 |',
    '|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const n = (tag) => r.f.scenarios.filter((s) => s.tags.includes(tag)).length;
      return `| ${r.f.id} | ${r.f.name} | ${r.passed}/${r.onNew} | ${r.differences.length} | ${n(TAG.change)} | ${n(TAG.manual)} | ${n(TAG.unverified)} | ${n(TAG.estimated)} |`;
    }),
    '',
    '## 人が確かめるもの（@手動）',
    '',
    ...(tagged(TAG.manual).length ? tagged(TAG.manual) : ['なし']),
    '',
    '## 元のシステムで確かめられなかったもの（@元で未確認）',
    '',
    '元のプログラムを読んで書き、業務の方のレビューだけで合意したシナリオです。新しいシステムでは通っています。',
    '',
    ...(tagged(TAG.unverified).length ? tagged(TAG.unverified) : ['なし']),
    '',
    '## 意図して変えたもの（@変更）',
    '',
    ...(tagged(TAG.change).length ? tagged(TAG.change) : ['なし']),
    '',
    '## 外部のシステム',
    '',
    ...(deps.length ? ['| 名前 | 種類 | 動かし方 |', '|---|---|---|', ...deps.map((d) => `| ${d.name} | ${d.kind === 'mail' ? 'メール' : 'HTTP'} | ${d.kind === 'mail' ? 'テスト用の受け口で受けるだけ' : LEVELS[d.level]} |`), ''] : ['外部のシステムはありません（tests/bdd/stubs.json なし）。', '']),
    ...(tagged(TAG.estimated).length ? ['外部の応答を推定したシナリオ（@推定）：', '', ...tagged(TAG.estimated), ''] : []),
    '## データベース',
    '',
    ddlResult ? (ddlResult.code === 0 ? `元の DDL のテーブル ${ddlResult.counts.old} 件の名前・カラム名・カラム数が、新しいスキーマでも同じです。${(ddlResult.allowed ?? []).length ? `design.md で認めた違い：${ddlResult.allowed.join('、')}` : ''}` : `元の DDL と違う所があります：${(ddlResult.problems ?? []).join('、')}`) : DDL_FILE(root) ? 'まだ比べていません（--new を渡してください）。' : '元の DDL はありません。',
    '',
    ...(rows.some((r) => r.differences.length) ? ['## 新旧の違い（手順が見ていない所）', '', accept ? '次の違いは、人が意図したものと判断して認めました（finish --accept-differences）。bdd.mjs compare <機能> で並べて見られます。' : 'それぞれ、意図したものかを人が判断し、意図しないものは直してください（bdd.mjs compare <機能> で並べて見られます）。認めたら finish --accept-differences を実行します。', '', ...rows.filter((r) => r.differences.length).flatMap((r) => [`### ${r.f.id} ${r.f.name}`, '', ...r.differences.slice(0, 20).map((l) => `- ${l}`), ...(r.differences.length > 20 ? [`- ほか ${r.differences.length - 20} 件`] : []), '']) ] : []),
    ...(rows.some((r) => r.open.length) ? ['## 新しいシステムのために書いたテストの部品', '', '次のファイルは、新しいシステムに合わせて書いたもので、合意の後も変えられます。翻訳だけをしているか、人が読んで確かめてください。', '', ...[...new Set(rows.flatMap((r) => r.open))].map((x) => `- tests/bdd/${x}`), ''] : []),
    ...(() => {
      // Sign-in switches for the tests must be off in production: the person checks each.
      const rows = signIns;
      return rows.length ? ['## テストのためのログインの差し替え', '', 'design.md「ログインの扱い」のとおりです。テストのときだけの差し替えが、本番で無効になっていることを人が確かめてください。', '', '| 利用者（役割） | 元でのログイン | 新でのログイン | 環境変数 | 本番での無効化 |', '|---|---|---|---|---|', ...rows.map((r) => `| ${r.slice(0, 5).join(' | ')} |`), ''] : [];
    })(),
    ...(() => {
      // This finish seals its own record, so the previous finish.json is not listed.
      const legacy = st.records.legacy.filter((x) => x !== FINISH_RECORD);
      return legacy.length ? ['## 封印のない記録', '', '次の記録は、記録に封印（書き換えの検知）が付く前の版が書いたものです。そのまま受け付けていますが、書き換えられていても分かりません。心配なら、元のシステムでの実行・レビュー・合意をやり直すか、git の履歴と見比べてください。', '', ...legacy.map((x) => `- ${x}`), ''] : [];
    })(),
    '## 決めたこと（plan.md）',
    '',
    decided || 'なし',
    '',
  ].join('\n');
  const file = path.join(root, FINISH_REPORT);
  fs.writeFileSync(file, md);
  fs.mkdirSync(path.dirname(path.join(root, FINISH_RECORD)), { recursive: true });
  fs.writeFileSync(path.join(root, FINISH_RECORD), `${JSON.stringify(sealRecord({ kind: 'spec-relay-finish', at: now(), ok, run: [...runs][0] ?? null, problems, acceptedDifferences: accept ? Object.fromEntries(rows.filter((r) => r.differences.length).map((r) => [r.f.id, r.differences])) : {} }), null, 2)}\n`);
  return { code: ok ? 0 : 1, problems, file };
}

// --- the plan, the survey and the target design -------------------------------------

const APPROVALS = 'migration/approvals.json';
const PLAN = 'migration/plan.md';
// The cells of each row of the first Markdown table under a heading that matches.
export function tableRows(text, heading, { all = false } = {}) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  if (heading) {
    start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && heading.test(l));
    if (start < 0) return [];
  }
  // Each table's rows without its header row; with `all`, every table in the text.
  const rows = [];
  let table = null;
  for (const l of lines.slice(start + (heading ? 1 : 0))) {
    if (/^\s*\|/.test(l)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(l)) continue;
      const cells = l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (table === null) table = []; else rows.push(cells);
    } else if (table !== null) {
      if (!all) break;
      table = null;
    } else if (!all && /^#{1,6}\s/.test(l)) break;
  }
  return rows.filter((r) => r.some(Boolean) && !r.some((c) => /^[（(]例[)）]/.test(c)));
}
const codes = (cell) => [...String(cell ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);

// The questions of hearing.md 「調査のあとの質問」: [{ heading, example, category, question, evidence, recommendation, reason, searched, answer }].
// Each is a ### heading with top-level lines 「- **分類**：…」, 「- **根拠**：…」 and 「- **答え**：…」
// (a field may go on in indented lines); answer is null without that line, and the list is null
// when hearing.md has no such section (a 0.92 / 0.93 hearing).
export function hearingQuestions(text) { return questionsIn(text, '調査のあとの質問'); }
// design.md 「設計の質問」: the choices of the target design the code could not settle, in the same shape.
export function designQuestions(text) { return questionsIn(text, '設計の質問'); }
// migration/questions.md 「進行中の質問」: the person's decisions while the features are built.
export function runningQuestions(text) { return questionsIn(text, '進行中の質問'); }
// The running questions of a repository, from migration/questions.json when
// it is there (the structured fields' source of truth), else from
// questions.md as before: { source, questions, problems } (scripts/questions.mjs).
export function runningQuestionsFrom(root) { return loadRunningQuestions(root, runningQuestions); }
function questionsIn(text, title) {
  const plain = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  // Every such section counts (one appended twice must not hide its questions).
  const sections = [...plain.matchAll(new RegExp(`^##[ \\t]*${title}[^\\n]*(?:\\n|$)([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))`, 'gm'))].map((m) => m[1]);
  if (!sections.length) return null;
  const fields = (block) => {
    const out = Object.create(null);
    let name = null;
    for (const line of block.split('\n')) {
      const m = line.match(/^[-*][ \t]*(?:\*\*)?([^*：:]+?)(?:\*\*)?[ \t]*[：:](.*)$/);
      // A field written twice: the first wins, unless it was left empty or （未回答）.
      if (m) { name = m[1].trim(); if (out[name] === undefined || unanswered(out[name])) out[name] = m[2].replace(/\*\*/g, '').trim(); continue; }
      if (/^\S/.test(line)) { name = null; continue; }
      // An indented line goes on with the field above it (a nested bullet too).
      if (name !== null && line.trim() && out[name] !== undefined) out[name] = `${out[name]} ${line.trim().replace(/^[-*][ \t]*/, '')}`.trim();
    }
    return out;
  };
  return sections.flatMap((text) => [...text.matchAll(/^###[ \t]*(?!#)(.+)\n?([\s\S]*?)(?=^###(?!#)|(?![\s\S]))/gm)]).map(([, heading, block]) => {
    const f = fields(block);
    return { heading: heading.trim(), example: /[（(]例[)）]/.test(heading), category: f['分類'] ?? '', question: f['質問'] ?? '', evidence: f['根拠'] ?? '', recommendation: f['推奨'] ?? '', reason: f['理由'] ?? '', searched: f['探したこと'] ?? '', answer: f['答え'] ?? null };
  });
}
export const unanswered = (answer) => answer === null || /^(?:[（(]未回答[)）])?$/.test(answer.trim());

// The features plan.md lists: [{ order, id, name, context, entries }].
export function readPlan(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, PLAN), 'utf8'); } catch { return []; }
  return tableRows(text, /機能|features/i).map(([order, id, name, context, entries]) => ({ order: Number(order) || null, id: String(id ?? '').replace(/`/g, '').trim().replace(/^@id:/, ''), name: name ?? '', context: context ?? '', entries: codes(entries) })).filter((f) => f.id);
}

const readFile = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); } catch { return null; } };
// The old DDL files named after 「DDL のファイル：」 in survey/database.md: [] when
// the line is empty or says there is none (なし, none, -). approve design, ddl
// and finish read it the same way.
export function oldDdlFiles(root) {
  const line = (readFile(root, 'migration/survey/database.md') ?? '').replace(/<!--[\s\S]*?-->/g, '').match(/^.*DDL のファイル[:：][ \t]*(.*)$/m)?.[1] ?? '';
  const plain = line.replace(/[*_]/g, '').trim();
  if (/^[（(]?(?:なし|ない|無し|none|n\/a)(?![\w])/i.test(plain) || /^[-－ー]?[)）]?\s*$/.test(plain)) return [];
  // Paths in backticks when there are any (what follows them is a note); else split on 、 and ,.
  const quoted = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
  return quoted.length ? quoted : line.split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
}
// survey/runtime.md 「動きを決める設定」: the behaviour across the system (sessions, locks, jobs, ...)
// that the new system keeps. [{ item, key, behaviour, evidence, searched, none, unknown }]; null without the file.
export const RUNTIME = 'migration/survey/runtime.md';
export const QUESTIONS = 'migration/questions.md';
// Only a cell that says nothing else counts as none / unknown: 「なしではなく Redis」 is a behaviour.
// A note in parentheses may give the reason, but not a setting (a name, a path, a number): that is a behaviour.
const NONE_CELL = /^[（(]?(?:なし|無し|ない|分からない|わからない|不明|none|n\/a|unknown)[)）]?[。.]?(?:[（(][^）)A-Za-z0-9`/\\]*[)）])?$/i;
const UNKNOWN_CELL = /^[（(]?(?:分からない|わからない|不明|unknown)/i;
// The name rows are matched by: NFKC, no spaces or backticks, what comes before the first parenthesis.
const plainKey = (text) => String(text ?? '').normalize('NFKC').replace(/[`*_\s]/g, '');
export const itemKey = (item) => plainKey(item).replace(/\(.*$/, '');
// The table under a level-2 heading with exactly this title (a ### heading that mentions it does not count).
function sectionRows(text, title) {
  const plain = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const m = plain.match(new RegExp(`^##[ \\t]*${title}[ \\t]*\\n([\\s\\S]*?)(?=^##?[ \\t]|(?![\\s\\S]))`, 'm'));
  return m ? tableRows(m[1], null) : null;
}
export function runtimeRows(root) {
  const text = readFile(root, RUNTIME);
  if (text === null) return null;
  return tableRows(text.replace(/<!--[\s\S]*?-->/g, ''), /^#\s*動きを決める設定/).map(([item, behaviour, evidence, searched]) => {
    const b = String(behaviour ?? '').replace(/[*_]/g, '').trim();
    const none = NONE_CELL.test(b);
    return { item: String(item ?? '').replace(/`/g, '').trim(), key: itemKey(item), behaviour: b, evidence: String(evidence ?? '').trim(), searched: String(searched ?? '').trim(), none, unknown: none && UNKNOWN_CELL.test(b) };
  }).filter((r) => r.item);
}
// A source location: a path in backticks, a path with a folder, name.ext:line, or a build file by name.
const LOCATION = /`[^`]*[./\\][^`]*`|[A-Za-z][\w.-]*[\\/][\w.\/\\-]*\.[A-Za-z]|[\w-]+\.[A-Za-z][A-Za-z0-9]{0,11}:\d+|(?:^|[^\w.])\.?[\w-]*\.(?:php|inc|ctp|ya?ml|json|xml|config|ini|properties|conf|env[\w.]*|example|cs|vb|aspx|java|kt|py|rb|js|ts|go|sql|sh|ps1|toml)\b|\b(?:Dockerfile|Makefile|Jenkinsfile|Procfile|Vagrantfile|Gemfile)\b/;
// What was searched: a term or a path in backticks, a path, or that only a person can know.
const SEARCHED = /`[^`]+`|[A-Za-z][\w.-]*[\\/][\w.\/\\-]*|人にしか分からない/;
export const searchedEnough = (text) => {
  const t = String(text ?? '').trim();
  return Boolean(t) && !/^[（(]検索した言葉と場所[)）]$/.test(t) && SEARCHED.test(t);
};
// Every question carries the answer the survey points to (推奨), why (理由) and where it was seen (根拠).
// 推奨 なし is allowed only when nothing in the code or the survey leans either way, said in 理由.
// 推奨 なし, alone or with a note (「なし：材料がない」「なし（…）」); 「なしのまま」 is an answer.
const NO_ADVICE = /^[（(]?(?:推奨)?(?:なし|無し|特になし|ない|分からない|わからない|判断できない)(?:$|[)）：:。.、,（(\s—-])|^[（(]?(?:不明|none|n\/a)[)）]?[。.]?$/i;
// The kit's own placeholders count as nothing written.
const PLACEHOLDER = /^[（(](?:例|未回答|未記入)[)）]$/;
// The 分類 the templates offer (hearing.md, design.md, questions.md).
export const KINDS = ['元のシステムの動かし方', 'テスト用のデータベース', '外部のシステム', 'ログイン', '中身を読めないもの', '動きを決める設定', '使っていない機能', '順番', '構成', '規約', 'データベース', '横断的な動き', '本番の切り替え', 'シナリオ', 'レビューの答え', '新旧の差', '仕上げ', 'そのほか'];
const kindsOf = (category) => String(category ?? '').normalize('NFKC').split(/[、,・/()]/).map(plainKey).filter(Boolean);
const plainCell = (text) => String(text ?? '').replace(/[*_]/g, '').trim();
const filled = (text) => { const t = plainCell(text); return Boolean(t) && !PLACEHOLDER.test(t); };
// A question from questions.json says so in recommendationKind; one read from
// Markdown is judged by its words (推奨 なし and its spellings).
export const noAdvice = (q) => q?.recommendationKind ? q.recommendationKind === 'none' : filled(q?.recommendation) && NO_ADVICE.test(plainCell(q.recommendation));
export const hasRecommendation = (q) => q?.recommendationKind ? q.recommendationKind === 'recommended' && filled(q.recommendation) : filled(q?.recommendation) && !noAdvice(q);
// 根拠 of a question may also name a survey file (.md) or a scenario (.feature).
const ADVICE_LOCATION = new RegExp(`${LOCATION.source}|[\\w-]+\\.(?:md|feature)\\b`);
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Balance-aware stripping of outer parentheses: （なし）（補足） is left alone
// because the first （ closes before the end, whereas （なし（補足）） unwraps.
function stripOuterParens(text) {
  let s = text.trim();
  for (;;) {
    if (!/^[（(]/.test(s) || !/[)）]$/.test(s)) break;
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '(' || s[i] === '（') depth += 1;
      else if (s[i] === ')' || s[i] === '）') depth -= 1;
      if (depth === 0 && i < s.length - 1) { wrapsAll = false; break; }
    }
    if (!wrapsAll || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}
const NO_ADVICE_WORDS = String.raw`(?:推奨)?(?:特になし|なし|無し|ない|分からない|わからない|判断できない|不明|none|n\/a)`;
const NO_ADVICE_HEAD = new RegExp(`^${NO_ADVICE_WORDS}`, 'i');
const NO_ADVICE_WRAPPED_HEAD = new RegExp(String.raw`^[（(](${NO_ADVICE_WORDS})[)）][：:。.、,\s—-]*(.*)$`, 'i');
function normalizeNoneRecommendation(raw) {
  let s = stripOuterParens(plainCell(raw));
  const wrapped = s.match(NO_ADVICE_WRAPPED_HEAD);
  if (wrapped) s = wrapped[2];
  else if (NO_ADVICE_HEAD.test(s)) s = s.replace(new RegExp(String.raw`${NO_ADVICE_HEAD.source}[：:。.、,\s—-]*`, 'i'), '');
  return stripOuterParens(s).trim();
}
// Walk the raw 理由 string mirroring plainKey() so spaces before the colon,
// spaces after commas, backticks, * and _ never leave the rule prefix behind
// to be doubled by reasonText().
function stripRulePrefix(raw, matchedKey) {
  const s = String(raw ?? '');
  let kept = 0;
  let i = 0;
  while (i < s.length && kept < matchedKey.length) {
    const ch = String.fromCodePoint(s.codePointAt(i));
    kept += ch.normalize('NFKC').replace(/[`*_\s]/g, '').length;
    i += ch.length;
  }
  // Drop closing emphasis directly before whitespace/end without eating a
  // backtick that opens the reason body (e.g. "`foo.php` のせい").
  return s.slice(i).replace(/^(?:[*_`]+(?=\s|$))?\s*/, '');
}
export function adviceProblems(questions, where, { json = false } = {}) {
  const problems = [];
  const name = (list) => `${list.map((q) => q.heading).slice(0, 12).join(', ')}${list.length > 12 ? ` and ${list.length - 12} more` : ''}`;
  const blank = questions.filter((q) => !filled(q.recommendation));
  if (blank.length) problems.push(`${where} without ${json ? '"recommendation.text"' : '「- **推奨**：」'}: ${name(blank)}; recommend the answer the survey and the code point to, with ${json ? '"reason" and "evidence"' : '理由 and 根拠'} (推奨なし only when nothing leans either way, and ${json ? '"reason"' : '理由'} says why)`);
  const why = questions.filter((q) => filled(q.recommendation) && !filled(q.reasonBody !== undefined ? q.reasonBody : q.reason));
  if (why.length) problems.push(`${where} without ${json ? '"reason"' : '「- **理由**：」'} for its ${json ? 'recommendation' : '推奨'}: ${name(why)}; say why, from what the survey found`);
  const source = questions.filter((q) => hasRecommendation(q) && !ADVICE_LOCATION.test(String(q.evidence ?? '')));
  if (source.length) problems.push(`${where} whose ${json ? '"evidence"' : '「- **根拠**：」'} names no file (the survey file or the source path the recommendation comes from): ${name(source)}`);
  const kind = questions.filter((q) => { const k = kindsOf(q.category); return !k.length || k.some((x) => !KINDS.includes(x)); });
  if (kind.length) problems.push(`${where} whose ${json ? '"category"' : '「- **分類**：」'} is empty or not one the template lists (${KINDS.join('、')}): ${name(kind)}`);
  return problems;
}
// The kit's table of recommendations (skills/spec-relay/recommendations.md): the same evidence gives the
// same recommendation. A question of a 分類 the table covers starts its 理由 with 決まり <番号>：,
// 決まりから外す（<番号>）： or 決まりなし：.
export const RULES_FILE = path.join(KIT, 'skills', 'spec-relay', 'recommendations.md');
export function recommendationRules(file = RULES_FILE) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  return tableRows(text.replace(/<!--[\s\S]*?-->/g, ''), /^#\s*推奨の決まり/).map(([id, category, when, recommendation]) => ({ id: plainKey(id), category: plainKey(category), when, recommendation: String(recommendation ?? '') })).filter((r) => r.id && r.category);
}
const RULE_CITED = /^(?:決まりなし[：:]|決まりから外す[（(](?<off>[^）)]+)[)）][：:]?|決まり[：:]?(?<id>[^：:（()）。\s]+)[：:])/;
// The 段階 and @tags of a rule's recommendation; the question recommends the same.
const ruleTokens = (text) => String(text ?? '').normalize('NFKC').match(/段階\s*[1-4]|@[^\s、。，,（()）]+/g)?.map((t) => t.replace(/\s/g, '')) ?? [];
export function ruleProblems(questions, where, rules = recommendationRules(), { json = false } = {}) {
  if (!rules?.length) return [`the kit's ${path.relative(KIT, RULES_FILE).replace(/\\/g, '/')} is missing or empty: reinstall the kit`];
  const categories = new Set(rules.map((r) => r.category));
  const ids = new Map(rules.map((r) => [r.id, r]));
  // The 分類 field, or the heading's 「### Q1 <分類>：」 when it is empty; a 分類 may name several, split by 、・/ and parentheses.
  const kinds = (q) => {
    const raw = String(q.category ?? '').trim() || String(q.heading ?? '').replace(/^[QDR]\d+(?=$|[\s：:])\s*/, '').split(/[：:]/)[0];
    return kindsOf(raw).filter((k) => categories.has(k));
  };
  const uncited = [];
  const unknown = [];
  const mismatch = [];
  const noneWithRule = [];
  for (const q of questions) {
    const structured = q.rule !== undefined;
    if (structured && (q.rule?.kind === 'rule' || q.rule?.kind === 'off') && q.recommendationKind === 'none') {
      noneWithRule.push(`${q.heading} (${(q.rule.ids ?? []).join(', ')})`);
      continue;
    }
    const mine = kinds(q);
    if (!mine.length) continue;
    // A question from questions.json names its rule in the rule field; one
    // read from Markdown at the start of its 理由.
    const m = structured ? null : plainKey(q.reason).match(RULE_CITED);
    if (structured ? !q.rule : !m) { uncited.push(q); continue; }
    const cited = structured ? (q.rule.ids ?? []).map((id) => plainKey(id)) : (m.groups.id ?? m.groups.off ?? '').split(/[、,，]/).filter(Boolean);
    const bad = cited.filter((id) => !mine.includes(ids.get(id)?.category));
    if (bad.length) { unknown.push(`${q.heading} (${bad.join(', ')})`); continue; }
    // Following a rule (not leaving it) means its 段階 or tag is the recommendation's too.
    if (structured ? q.rule.kind === 'rule' : m.groups.id) {
      const have = String(q.recommendation ?? '').normalize('NFKC').replace(/\s/g, '');
      const want = cited.flatMap((id) => ruleTokens(ids.get(id).recommendation));
      if (want.length && !want.some((t) => have.includes(t))) mismatch.push(`${q.heading} (${cited.join(', ')}: ${want.join(' / ')})`);
    }
  }
  const problems = [];
  const name = (list) => `${list.map((q) => q.heading ?? q).slice(0, 12).join(', ')}${list.length > 12 ? ` and ${list.length - 12} more` : ''}`;
  if (uncited.length) problems.push(json
    ? `${where}: "rule" is null (set "rule" to { "kind": "rule" | "off", "ids": [...] } or { "kind": "none" }, from the kit's skills/spec-relay/recommendations.md): ${name(uncited)}`
    : `${where}: 理由 does not start with 決まり <番号>：, 決まりから外す（<番号>）： or 決まりなし： (the kit's skills/spec-relay/recommendations.md covers its 分類): ${name(uncited)}`);
  if (unknown.length) problems.push(`${where}: ${json ? '"rule.ids"' : '理由'} names a rule that the kit's skills/spec-relay/recommendations.md does not have for that ${json ? '"category"' : '分類'}: ${name(unknown)}`);
  if (mismatch.length) problems.push(json
    ? `${where}: "recommendation.text" does not follow the rule its "rule" names (write the rule's 段階 or tag, or set "rule.kind" to "off" and explain why in "reason"): ${name(mismatch)}`
    : `${where}: 推奨 does not follow the rule its 理由 names (write the rule's 段階 or tag, or start 理由 with 決まりから外す（<番号>）： and why): ${name(mismatch)}`);
  if (noneWithRule.length) problems.push(`${where}: "recommendation.kind" is "none" while "rule.kind" is "rule" or "off" (use "rule": { "kind": "none" } when there is no recommendation, or give a recommendation): ${name(noneWithRule)}`);
  return problems;
}
const QUESTION_FIELDS = new Set(['分類', '質問', '根拠', '推奨', '理由', '探したこと', '答え']);
const TEMPLATE_COMMENTS = (() => {
  const comments = new Set([QUESTIONS_VIEW_COMMENT.trim()]);
  try {
    const tpl = fs.readFileSync(path.join(KIT, 'templates', 'migration', 'questions.md'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    for (const m of tpl.matchAll(/<!--[\s\S]*?-->/g)) comments.add(m[0].trim());
  } catch { /* template unavailable */ }
  return comments;
})();
const HEADING_ID = /^(R\d+)(?=$|[\s：:])/;
const normalizeIdNum = (id) => id.slice(1).replace(/^0+/, '') || '0';

// Elements in the old questions.md that migration to JSON would drop: HTML
// comments outside the template default and rendered view comment, sections
// other than 「## 進行中の質問」, bullets other than the 7 fields, and extra
// content outside （例） question blocks.
function questionsMigrationLossProblems(text) {
  const normalized = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const problems = [];
  let withoutComments = '';
  let pos = 0;
  for (const m of normalized.matchAll(/<!--[\s\S]*?-->/g)) {
    withoutComments += normalized.slice(pos, m.index);
    const comment = m[0].trim();
    // The kit's own comments, of this template or an earlier one, start with "spec-relay:".
    if (!TEMPLATE_COMMENTS.has(comment) && !/^<!--\s*spec-relay:/.test(comment)) {
      problems.push(`${QUESTIONS}: HTML comment would be lost by migration: ${comment.replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    withoutComments += '\n'.repeat((m[0].match(/\n/g) ?? []).length);
    pos = m.index + m[0].length;
  }
  withoutComments += normalized.slice(pos);
  if (withoutComments.includes('<!--')) {
    problems.push(`${QUESTIONS}: unclosed HTML comment ("<!--") would hide or lose content during migration`);
    return problems;
  }
  const lines = withoutComments.split('\n');
  let seenTitle = false;
  let inRunningSection = false;
  let inExample = false;
  let inQuestion = false;
  let inKnownField = false;
  let seenFields = new Set();
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (!trimmed) return;
    if (/^##[ \t]*進行中の質問[ \t]*$/.test(line)) {
      inRunningSection = true;
      inQuestion = false;
      inExample = false;
      inKnownField = false;
      return;
    }
    if (/^##(?!#)[ \t]*/.test(line)) {
      problems.push(`${QUESTIONS}:${lineNo}: section "${trimmed}" would be lost by migration (only "## 進行中の質問" is migrated)`);
      inRunningSection = false;
      inQuestion = false;
      inExample = false;
      inKnownField = false;
      return;
    }
    if (/^#(?!#)[ \t]*/.test(line)) {
      if (!inRunningSection && !seenTitle && /^#[ \t]*進行中の質問[ \t]*$/.test(line)) {
        seenTitle = true;
        return;
      }
      problems.push(`${QUESTIONS}:${lineNo}: heading "${trimmed}" would be lost by migration`);
      inRunningSection = false;
      inQuestion = false;
      inExample = false;
      inKnownField = false;
      return;
    }
    if (!inRunningSection) {
      problems.push(`${QUESTIONS}:${lineNo}: content outside "## 進行中の質問" would be lost by migration: ${trimmed.slice(0, 60)}`);
      return;
    }
    if (/^###[ \t]*(?!#)(.+)$/.test(line)) {
      seenFields = new Set();
      inQuestion = true;
      inExample = /[（(]例[)）]/.test(line);
      inKnownField = false;
      return;
    }
    if (/^#{4,}[ \t]*/.test(line)) {
      if (!inExample) problems.push(`${QUESTIONS}:${lineNo}: subheading "${trimmed}" would be lost by migration`);
      inKnownField = false;
      return;
    }
    if (!inQuestion) {
      problems.push(`${QUESTIONS}:${lineNo}: content before the first question heading would be lost by migration: ${trimmed.slice(0, 60)}`);
      return;
    }
    if (inExample) return;
    const fieldMatch = line.match(/^[-*][ \t]*(?:\*\*)?([^*：:]+?)(?:\*\*)?[ \t]*[：:](.*)$/);
    if (fieldMatch) {
      const name = fieldMatch[1].trim();
      if (!QUESTION_FIELDS.has(name)) {
        problems.push(`${QUESTIONS}:${lineNo}: bullet "${name}" is not one of the 7 migrated fields (${[...QUESTION_FIELDS].join('、')}) and would be lost`);
        inKnownField = false;
      } else if (seenFields.has(name)) {
        problems.push(`${QUESTIONS}:${lineNo}: 「${name}」 appears twice in this question; only one would be migrated (keep one)`);
        inKnownField = false;
      } else {
        seenFields.add(name);
        inKnownField = true;
      }
      return;
    }
    if (/^[-*][ \t]+/.test(line)) {
      problems.push(`${QUESTIONS}:${lineNo}: bullet without a field name would be lost by migration: ${trimmed.slice(0, 60)}`);
      inKnownField = false;
      return;
    }
    if (/^\S/.test(line)) {
      problems.push(`${QUESTIONS}:${lineNo}: extra content outside the 7 question fields would be lost by migration: ${trimmed.slice(0, 60)}`);
      inKnownField = false;
      return;
    }
    if (!inKnownField) {
      problems.push(`${QUESTIONS}:${lineNo}: extra indented content outside the 7 question fields would be lost by migration: ${trimmed.slice(0, 60)}`);
    } else if (/^(?:[-*+][ \t]|\d+[.)][ \t]|```|~~~|\|)/.test(trimmed)) {
      problems.push(`${QUESTIONS}:${lineNo}: a nested list, code block or table in a field would be joined into one line by migration: ${trimmed.slice(0, 60)}`);
    }
  });
  return problems;
}
// Move the running questions' structured fields from questions.md into
// questions.json, once: the words are read with the legacy rules this last
// time (推奨 なし, the rule at the start of 理由, （未回答）) and written as
// enums; questions.md is rendered back as the JSON's view. A repository
// without the JSON file keeps working as before, and one that has it is
// refused here so answers are never overwritten by an older view.
export function migrateQuestions(root) {
  if (fs.existsSync(path.join(root, QUESTIONS_JSON))) return { code: 1, problems: [`${QUESTIONS_JSON} is already there; it is the record (edit it, then \`bdd.mjs questions sync\`)`] };
  const text = readFile(root, QUESTIONS);
  const parsed = text === null ? [] : runningQuestions(text);
  if (parsed === null) return { code: 1, problems: [`${QUESTIONS} has no 「## 進行中の質問」 section; copy it from the kit's template (templates/migration/questions.md) first, or delete the file to start from an empty ${QUESTIONS_JSON}`] };
  const lossProblems = text === null ? [] : questionsMigrationLossProblems(text);
  if (lossProblems.length) return { code: 1, problems: lossProblems };
  const usedNums = new Set(parsed.map((q) => q.heading.match(HEADING_ID)?.[1]).filter(Boolean).map(normalizeIdNum));
  let next = 1;
  const freshId = () => { while (usedNums.has(String(next))) next += 1; const id = `R${next}`; usedNums.add(String(next)); return id; };
  const seenNums = new Set();
  const idProblems = [];
  const questions = parsed.filter((q) => !q.example).map((q) => {
    const headingId = q.heading.match(HEADING_ID)?.[1] ?? null;
    const id = headingId ?? freshId();
    if (headingId) {
      const norm = normalizeIdNum(headingId);
      if (norm !== '0' && seenNums.has(norm)) idProblems.push(`${QUESTIONS}: duplicate question id "${headingId}" (numeric id ${norm}); R numbers are never reused`);
      else if (norm !== '0') seenNums.add(norm);
    }
    const rawBody = headingId ? q.heading.slice(headingId.length).trim() : q.heading.trim();
    const category = q.category || rawBody.split(/[：:]/)[0].trim();
    const title = (category
      ? rawBody.replace(new RegExp(String.raw`^${escapeRegExp(category)}(?:[：:]\s*|$)`), '')
      : rawBody.replace(/^[：:]\s*/, '')
    ).trim();
    const none = noAdvice(q);
    const cited = plainKey(q.reason).match(RULE_CITED);
    const rule = !cited ? null
      : cited[0].startsWith('決まりなし') ? { kind: 'none' }
        : cited.groups.off ? { kind: 'off', ids: cited.groups.off.split(/[、,，]/).filter(Boolean) }
          : { kind: 'rule', ids: cited.groups.id.split(/[、,，]/).filter(Boolean) };
    const reason = cited ? stripRulePrefix(q.reason, cited[0]) : q.reason;
    return {
      id, title, category, question: q.question, evidence: q.evidence,
      recommendation: none ? { kind: 'none', text: normalizeNoneRecommendation(q.recommendation) } : { kind: 'recommended', text: q.recommendation },
      reason, rule, searched: q.searched,
      answer: unanswered(q.answer) ? { state: 'open', text: '' } : { state: 'answered', text: q.answer },
    };
  });
  const data = { kind: 'spec-relay-questions', version: 1, questions };
  const validationProblems = [...idProblems, ...validateQuestionsJson(data)];
  if (validationProblems.length) return { code: 1, problems: [...new Set(validationProblems)] };
  writeQuestionsJson(root, data);
  try {
    fs.writeFileSync(path.join(root, QUESTIONS), renderQuestionsMarkdown(data));
  } catch (error) {
    try { fs.rmSync(path.join(root, QUESTIONS_JSON), { force: true }); } catch { /* best-effort rollback */ }
    return { code: 1, problems: [`could not write ${QUESTIONS} (${error.message}); removed ${QUESTIONS_JSON} so nothing was migrated`] };
  }
  return { code: 0, problems: [], count: questions.length };
}

// The template as copied, of this kit or another: nothing filled in yet.
export const runtimeUntouched = (root) => { const rows = runtimeRows(root); return rows !== null && rows.every((r) => !r.behaviour && !r.evidence && !r.searched); };
export function runtimeProblems(root, questions = []) {
  const rows = runtimeRows(root);
  if (rows === null) return [`${RUNTIME} is missing: copy it from the kit's template (templates/migration/survey/runtime.md) and fill it in from the code`];
  if (runtimeUntouched(root)) return [`${RUNTIME} is not filled in yet: write each row from the code and the settings`];
  const problems = [];
  let fixed = [];
  try { fixed = tableRows(fs.readFileSync(path.join(KIT, 'templates', 'migration', 'survey', 'runtime.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, ''), /^#\s*動きを決める設定/).map((r) => String(r[0] ?? '').trim()); } catch { /* no template */ }
  const have = new Set(rows.map((r) => r.key));
  const gone = fixed.filter((item) => !have.has(itemKey(item)));
  if (gone.length) problems.push(`${RUNTIME} lost rows the kit asks for: ${gone.join(', ')} (keep each row; write なし with what you searched when it does not apply)`);
  const empty = rows.filter((r) => !r.behaviour);
  if (empty.length) problems.push(`${RUNTIME}: 元の動き is empty for ${empty.map((r) => r.item).join(', ')} (read the code and the settings; なし or 分からない only with 探したこと)`);
  // The old code or settings, not a document or a scenario of this migration.
  const unproven = rows.filter((r) => r.behaviour && !r.none && !LOCATION.test(r.evidence.replace(/`[^`]*\.(?:md|feature)`/gi, '')));
  if (unproven.length) problems.push(`${RUNTIME}: no 根拠 for ${unproven.map((r) => r.item).join(', ')} (a file in backticks, a path, or name.ext:line)`);
  const unsearched = rows.filter((r) => r.none && !searchedEnough(r.searched));
  if (unsearched.length) problems.push(`${RUNTIME}: なし or 分からない without 探したこと (the words searched in backticks and the folders or files) for ${unsearched.map((r) => r.item).join(', ')}; search the code before saying it is not there`);
  // What stays unknown after searching is asked: a question of 分類 動きを決める設定 that names the row.
  const about = (r) => questions.filter((q) => plainKey(q.category).includes('動きを決める設定') && r.key.length >= 2 && [plainKey(q.heading), plainKey(q.question)].some((t) => t.includes(r.key)));
  const unasked = rows.filter((r) => r.unknown && !about(r).length);
  if (unasked.length) problems.push(`${RUNTIME}: 分からない with no question in hearing.md 「調査のあとの質問」 (分類 動きを決める設定) naming it: ${unasked.map((r) => r.item).join(', ')} (ask it, then write the answer back into the row)`);
  // An answer the person gave goes back into the row.
  const unwritten = rows.filter((r) => r.unknown && about(r).some((q) => !unanswered(q.answer) && !/^[（(]?(?:分からない|わからない|不明)/.test(q.answer.trim())));
  if (unwritten.length) problems.push(`${RUNTIME}: still 分からない though the person answered: ${unwritten.map((r) => r.item).join(', ')} (write the answer into 元の動き, with its source when the code shows it)`);
  return problems;
}
// design.md 「横断的な動き」: how the new system keeps each behaviour of runtime.md.
export function crossCuttingProblems(root) {
  const rows = runtimeRows(root);
  // A survey approved before 0.99.0: no runtime.md, or the template a later setup added.
  if (rows === null || runtimeUntouched(root)) return [];
  const kept = rows.filter((r) => r.behaviour && !r.none);
  if (!kept.length) return [];
  const table = sectionRows(readFile(root, 'migration/design.md'), '横断的な動き');
  if (table === null) return ['migration/design.md has no 「## 横断的な動き」: copy it from the kit\'s template and say, for each behaviour of survey/runtime.md, how the new system keeps it'];
  const plan = new Map(table.map(([item, , how]) => [itemKey(item), String(how ?? '').trim()]));
  const missing = kept.filter((r) => !plan.get(r.key));
  return missing.length ? [`migration/design.md 「横断的な動き」 does not say how the new system keeps: ${missing.map((r) => `「${r.item}」`).join(', ')} (one row each, its 項目 as in survey/runtime.md, 新しいシステムでの再現 filled in; the old behaviour is kept unless the person decided otherwise)`] : [];
}
const STEP_FILES = {
  survey: (root) => [PLAN, ...(() => { try { return fs.readdirSync(path.join(root, 'migration', 'survey')).filter((n) => n.endsWith('.md')).sort().map((n) => `migration/survey/${n}`); } catch { return []; } })()],
  design: () => ['migration/design.md'],
};
// plan.md counts by its 機能 table only: decisions written below it later do not unsettle the approval.
const filesHash = (root, files) => Object.fromEntries(files.map((rel) => {
  const t = readFile(root, rel);
  if (t === null) return [rel, null];
  return [rel, sha(rel === PLAN ? JSON.stringify(tableRows(t, /機能|features/i)) : t)];
}));
export const readApprovals = (root) => {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, APPROVALS), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
};

// The tests run on databases the kit made for them, never on a shared one: design.md 「テスト用のデータベース」
// names, for each system, a database whose name ends with _spec_relay (or says it uses none).
export const TEST_DB_SUFFIX = '_spec_relay';
// Lower case only: PostgreSQL folds an unquoted name to lower case, and cuts a name past 63 bytes.
const TEST_DB_NAME = /^(?=.{1,63}$)[a-z0-9][a-z0-9_]*_spec_relay$/;
export function testDatabaseProblems(design) {
  const text = String(design ?? '').replace(/<!--[\s\S]*?-->/g, '');
  if (!/^##\s*テスト用のデータベース/m.test(text)) return ['migration/design.md has no 「## テスト用のデータベース」: copy it from the kit\'s template (templates/migration/design.md) and fill it in; the tests run on databases the kit creates, never on a shared one'];
  const rows = tableRows(text, /テスト用のデータベース/);
  const names = rows.find((r) => /データベース名/.test(r[0] ?? ''));
  if (!names) return ['migration/design.md 「テスト用のデータベース」 has no データベース名 row filled in (the （例） rows do not count)'];
  const problems = [];
  for (const [i, side] of [[1, '元のシステム'], [2, '新しいシステム']]) {
    // Notes go in （…）; the rest of the cell is なし, or one name or several split by 、 or a comma.
    const raw = String(names[i] ?? '').replace(/`/g, '').trim();
    let cell = raw;
    for (let before = ''; before !== cell;) { before = cell; cell = cell.replace(/[（(][^（()）]*[）)]/g, ''); }
    cell = cell.trim();
    if (cell === 'なし' || (!cell && /^[（(]なし/.test(raw))) continue;
    // A connection string such as Server=.;Database=x counts by its database.
    const named = cell.match(/(?:^|;)\s*(?:database|initial catalog|dbname)\s*=\s*([^;]+)/i);
    if (named) cell = named[1].trim();
    const parts = cell.split(/[、,，;；]/).map((p) => p.trim()).filter(Boolean);
    if (!parts.length) { problems.push(`migration/design.md 「テスト用のデータベース」: the データベース名 of ${side} is empty (a new database whose name ends with ${TEST_DB_SUFFIX}, or なし（DB を使わない）)`); continue; }
    for (const part of parts) {
      // A file database (SQLite, Access) counts by its file name without the extension; a connection string by its last path part.
      const name = part.replace(/[?#].*$/, '').split(/[\\/]/).pop().trim().replace(/\.(db|sqlite3?|mdb|accdb|fdb)$/i, '');
      if (/\s/.test(name)) problems.push(`migration/design.md 「テスト用のデータベース」: the データベース名 of ${side} 「${part}」 is not one name; write each database name alone (several with 、) and notes in （…）`);
      else if (!TEST_DB_NAME.test(name)) problems.push(`migration/design.md 「テスト用のデータベース」: the database of ${side} 「${part}」 is not a new name ending with ${TEST_DB_SUFFIX} (lower-case letters, digits and _, at most 63 characters, something before the suffix); the tests use a new database the kit creates and marks, never an existing or shared one`);
    }
  }
  return problems;
}

// What keeps the survey or the target design from being approved: [] when it may be.
export function approvalProblems(root, step) {
  const problems = [];
  const files = STEP_FILES[step](root);
  for (const rel of files) {
    const text = readFile(root, rel);
    if (text === null) { problems.push(`${rel} is missing (setup.mjs puts it there)`); continue; }
    let kit = null;
    try { kit = fs.readFileSync(path.join(KIT, 'templates', 'migration', rel.replace(/^migration\//, '')), 'utf8').replace(/\r\n/g, '\n'); } catch { /* not a template */ }
    // A survey without outside systems keeps dependencies.md as it came; the map, the inventory, the plan and the design are never empty.
    if (kit !== null && kit === text && /(plan|context-map|inventory|design|hearing)\.md$/.test(rel)) problems.push(`${rel} is still the kit's template; fill it in`);
  }
  if (step === 'survey') {
    if (oldSystem(root) === 'unknown') problems.push('migration/kit.json does not say yet whether the old system can run (oldSystem: unknown): ask the person, then setup.mjs --old-system runs|partly|none --apply');
    // The questions the survey left for the person are all answered before the map is approved.
    const hearingText = readFile(root, 'migration/survey/hearing.md') ?? '';
    const parsed = hearingQuestions(hearingText);
    const questions = parsed ?? [];
    // A 0.92 / 0.93 hearing asked these before the survey in its own tables; any other hearing keeps the section.
    if (parsed === null && !/^##\s*(外部のシステム|ログイン|中身を読めないもの)/m.test(hearingText.replace(/<!--[\s\S]*?-->/g, ''))) problems.push('migration/survey/hearing.md has no 「## 調査のあとの質問」: copy that section from the kit\'s template (templates/migration/survey/hearing.md) and write the questions the survey left');
    // A survey first approved before 0.99.0 keeps its answered questions as they were.
    const before = readApprovals(root).survey;
    const legacy = Boolean(before) && (before.first ?? before.kit ?? LEGACY) === LEGACY;
    const runtimeMissing = runtimeRows(root) === null || runtimeUntouched(root);
    if (!(legacy && runtimeMissing)) problems.push(...runtimeProblems(root, questions.filter((q) => !q.example)));
    const unsearched = questions.filter((q) => !q.example && !searchedEnough(q.searched) && !(legacy && !unanswered(q.answer)));
    if (unsearched.length) problems.push(`migration/survey/hearing.md 「調査のあとの質問」 without a real 「- **探したこと**：」 (the words searched in backticks and the folders or files, or 人にしか分からない and why): ${unsearched.map((q) => q.heading).slice(0, 12).join(', ')}${unsearched.length > 12 ? ` and ${unsearched.length - 12} more` : ''}; search the code before asking the person`);
    const advised = questions.filter((q) => !q.example && !(legacy && !unanswered(q.answer)));
    problems.push(...adviceProblems(advised, 'migration/survey/hearing.md 「調査のあとの質問」'), ...ruleProblems(advised, 'migration/survey/hearing.md 「調査のあとの質問」'));
    if (questions.some((q) => q.example)) problems.push('migration/survey/hearing.md 「調査のあとの質問」 still has the kit\'s example question （例）: delete it');
    const open = questions.filter((q) => !q.example && unanswered(q.answer));
    if (open.length) problems.push(`migration/survey/hearing.md 「調査のあとの質問」 not answered yet (its top-level 「- **答え**：」 line is empty or （未回答）; a longer answer goes on in indented lines): ${open.map((q) => q.heading).slice(0, 12).join(', ')}${open.length > 12 ? ` and ${open.length - 12} more` : ''}; ask the person and write the answers`);
    const plan = readPlan(root);
    if (!plan.length) problems.push(`${PLAN} lists no feature (the table under 「機能」)`);
    const ids = new Map();
    for (const f of plan) {
      const key = safeName(f.id).toLowerCase();
      if (ids.has(key)) problems.push(`${PLAN}: the id ${f.id} is there twice`);
      ids.set(key, f);
    }
    // Every entry point of the inventory belongs to a feature, so none is forgotten.
    const inventory = tableRows(readFile(root, 'migration/survey/inventory.md'), null, { all: true }).map((r) => codes(r[0])[0] ?? r[0]).filter(Boolean);
    if (!inventory.length) problems.push('migration/survey/inventory.md lists no entry point');
    const planned = new Set(plan.flatMap((f) => f.entries));
    const missing = inventory.filter((e) => !planned.has(e));
    if (missing.length) problems.push(`entry points of migration/survey/inventory.md that no feature of ${PLAN} takes (its 入口 column, in backticks): ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ` and ${missing.length - 12} more` : ''}`);
  }
  if (step === 'design') {
    const a = readApprovals(root).survey;
    if (!a) problems.push('the survey is not approved yet (bdd.mjs approve survey)');
    problems.push(...testDatabaseProblems(readFile(root, 'migration/design.md')));
    problems.push(...crossCuttingProblems(root));
    const asked = (designQuestions(readFile(root, 'migration/design.md')) ?? []).filter((q) => !q.example);
    const openDesign = asked.filter((q) => unanswered(q.answer));
    if (openDesign.length) problems.push(`migration/design.md 「設計の質問」 not answered yet: ${openDesign.map((q) => q.heading).slice(0, 12).join(', ')}${openDesign.length > 12 ? ` and ${openDesign.length - 12} more` : ''}; ask the person (all at once) and write the answers`);
    const unsearchedDesign = asked.filter((q) => !searchedEnough(q.searched));
    if (unsearchedDesign.length) problems.push(`migration/design.md 「設計の質問」 without a real 「- **探したこと**：」 (terms in backticks and where, or 人にしか分からない and why): ${unsearchedDesign.map((q) => q.heading).slice(0, 12).join(', ')}; search the old code and settings before asking`);
    problems.push(...adviceProblems(asked, 'migration/design.md 「設計の質問」'), ...ruleProblems(asked, 'migration/design.md 「設計の質問」'));
    // With DDL, the person's naming rule has to be applied, its exceptions listed.
    if (oldDdlFiles(root).length) {
      const section = (text) => (text ?? '').match(/^## データベース\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1]?.trim() ?? null;
      let kit = null;
      try { kit = fs.readFileSync(path.join(KIT, 'templates', 'migration', 'design.md'), 'utf8').replace(/\r\n/g, '\n'); } catch { /* no template */ }
      const mine = section(readFile(root, 'migration/design.md'));
      if (mine === null) problems.push('migration/design.md has no 「## データベース」 section, and the survey lists DDL (survey/database.md)');
      else if (kit !== null && mine === section(kit)) problems.push('migration/design.md 「データベース」 is still the template while the survey lists DDL: list the exceptions to the naming rule (or say there are none), and how the old logic in the database is handled');
    }
  }
  return problems;
}

const LEGACY = 'before 0.99.0';
const isKitTemplate = (root, rel) => {
  try { return readFile(root, rel) === fs.readFileSync(path.join(KIT, 'templates', 'migration', rel.replace(/^migration\//, '')), 'utf8').replace(/\r\n/g, '\n'); } catch { return false; }
};
// Whether an approval still holds: { approved, changed: [files changed since], broken? }.
// An approvals.json changed after the kit wrote it (its seal does not match,
// or it is unreadable / not an object) approves nothing; status names the file.
export function approvalState(root, step) {
  const file = path.join(root, APPROVALS);
  if (!fs.existsSync(file)) return { approved: false, changed: [] };
  let all;
  try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { approved: false, changed: [], broken: true }; }
  const seal = recordSeal(all);
  if (seal === null || seal === 'broken') return { approved: false, changed: [], broken: true };
  const a = all[step];
  if (!a || typeof a !== 'object' || Array.isArray(a) || !a.files || typeof a.files !== 'object' || Array.isArray(a.files)) return { approved: false, changed: [] };
  const now = filesHash(root, STEP_FILES[step](root));
  // A file a later kit's setup added, still its template (runtime.md after 0.99.0), changes nothing that was approved.
  const added = (rel) => !(rel in a.files) && (rel === RUNTIME ? runtimeUntouched(root) : isKitTemplate(root, rel));
  return { approved: true, at: a.at, changed: lockChanges(a.files, now).filter((rel) => !added(rel)) };
}

export function approve(root, step, { out = console.log } = {}) {
  if (!Object.hasOwn(STEP_FILES, String(step))) return { code: 2, problems: ['approve survey or approve design'] };
  const problems = approvalProblems(root, step);
  // Approving keeps the other step's approval from the same file, so a file
  // changed after the kit wrote it is put back first, never sealed as it is.
  const broken = recordState(root).problems.find((p) => p.startsWith(`${APPROVALS} `));
  if (broken) problems.push(broken);
  if (problems.length) return { code: 1, problems };
  const all = readApprovals(root);
  // first: the kit that approved it first (an approval from before 0.99.0 recorded no kit), kept on every approval after.
  const prior = all[step];
  all[step] = { at: now(), kit: kitVersion(), first: prior ? prior.first ?? prior.kit ?? LEGACY : kitVersion(), files: filesHash(root, STEP_FILES[step](root)) };
  fs.mkdirSync(path.join(root, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(root, APPROVALS), `${JSON.stringify(sealRecord(all), null, 2)}\n`);
  out(`${step}: approved (${Object.keys(all[step].files).length} file(s)). A later change to them shows in bdd.mjs status; approve again after the person has read it.`);
  return { code: 0 };
}

// Takes an agreement back so that agreed scenarios can change: agreed.json is
// kept as agreed-<time>.json, and the feature goes back to the review.
export function reopen(root, id, { out = console.log } = {}) {
  const file = agreedFile(root, id);
  if (!fs.existsSync(file)) return { code: 1, problems: [`${id} is not agreed; nothing to reopen`] };
  const kept = path.join(path.dirname(file), `agreed-${now().replace(/[^0-9]/g, '').slice(0, 14)}.json`);
  fs.renameSync(file, kept);
  out(`${id}: the agreement is set aside (${posix(path.relative(root, kept))}). Change the scenarios, run them on the old system, and ask the reviewers again.`);
  return { code: 0 };
}

// Where each feature stands and what comes next.
export function status(root) {
  const lib = gherkinLib(root);
  const { features, problems } = lib.problem ? { features: [], problems: [] } : readFeatures(root, lib);
  if (lib.problem && fs.existsSync(path.join(root, BDD_DIR, 'package.json'))) problems.push(lib.problem);
  const globalLock = lib.problem ? null : testsLock(root);
  if (globalLock) problems.push(...globalLock.problems);
  // The records as they are on disk: one changed after the kit wrote it is a
  // problem here and everywhere it would decide; one from before seals is
  // named in `records.legacy` and accepted as it is.
  const records = recordState(root);
  problems.push(...records.problems);
  const plan = readPlan(root);
  const steps = Object.fromEntries(['survey', 'design'].map((step) => [step, approvalState(root, step)]));
  const row = (f, planned) => {
    const lock = f && globalLock ? testsLock(root, f) : null;
    if (!f) return { id: planned.id, name: planned.name, order: planned.order, written: false, next: 'write the scenarios' };
    const old = readRun(root, 'old', f.id);
    const nw = readRun(root, 'new', f.id);
    const state = answerState(f, readAnswers(root, f.id));
    const agreed = readAgreed(root, f.id);
    const onOld = f.scenarios.filter((s) => !excludedOn(s, 'old'));
    const onNew = f.scenarios.filter((s) => !excludedOn(s, 'new'));
    const passed = (run, list) => list.filter((s) => run?.scenarios?.[s.id]?.hash === s.hash && run.scenarios[s.id].status === 'passed' && (!lock || run.lock === lock.hash)).length;
    const agreedExists = fs.existsSync(agreedFile(root, f.id));
    const agreedSeal = agreedExists ? recordSeal(agreed) : null;
    const agreedBroken = agreedExists && agreedSeal !== 'sealed' && agreedSeal !== 'legacy';
    const agreedObj = !agreedBroken && agreed && typeof agreed === 'object' && !Array.isArray(agreed) ? agreed : null;
    const agreedScenarios = agreedObj?.scenarios && typeof agreedObj.scenarios === 'object' && !Array.isArray(agreedObj.scenarios) ? agreedObj.scenarios : null;
    const agreedNow = Boolean(agreedScenarios) && f.scenarios.every((s) => agreedScenarios[s.id] === s.hash) && Object.keys(agreedScenarios).length === f.scenarios.length;
    const done = Boolean(lock && check(root, f, lock).done);
    const answered = f.scenarios.filter((s) => state[s.id].current.length).length;
    const blocked = agreementProblems(root, f, { lock: lock ?? { hash: null, problems: [] } });
    const next = done ? 'done'
      : passed(old, onOld) < onOld.length ? (old ? 'run on the old system until every scenario passes' : 'check the scenarios against the code (checker) and as a reader (reviewer), then run on the old system until every scenario passes')
        : !agreedNow ? (blocked.length === 0 ? 'agree' : answered ? 'answer the review (change scenarios, or ask again)' : 'review: make the page and send it')
          : 'implement, run on the new system, then review the new code (reviewer)';
    return {
      id: f.id, name: f.name, order: planned?.order ?? null, written: true, planned: Boolean(planned), scenarios: f.scenarios.length,
      old: `${passed(old, onOld)}/${onOld.length}`, answered: `${answered}/${f.scenarios.length}`,
      agreed: agreedNow ? 'yes' : agreedBroken ? 'seal broken' : agreed ? 'changed since' : 'no',
      new: nw ? `${passed(nw, onNew)}/${onNew.length}` : '-', done, next,
    };
  };
  const rows = [
    ...plan.map((p) => row(features.find((f) => safeName(f.id).toLowerCase() === safeName(p.id).toLowerCase()), p)),
    ...features.filter((f) => !plan.some((p) => safeName(p.id).toLowerCase() === safeName(f.id).toLowerCase())).map((f) => row(f, null)),
  ];
  let next = null;
  if (!steps.survey.approved) next = 'survey: fill in migration/survey/ and migration/plan.md, ask the person the questions of survey/hearing.md 「調査のあとの質問」 at once, then the person reviews them (bdd.mjs approve survey)';
  else if (steps.survey.changed.length) next = `survey: changed after the approval (${steps.survey.changed.join(', ')}); the person reads the change and approves again (bdd.mjs approve survey)`;
  else if (!steps.design.approved) next = 'target design: fill in migration/design.md (the old behaviour kept; what only the person decides in 「設計の質問」, asked at once), then the person reviews it (bdd.mjs approve design)';
  else if (steps.design.changed.length) next = 'target design: migration/design.md changed after the approval; the person reads the change and approves again (bdd.mjs approve design)';
  else if (rows.some((r) => !r.done)) next = rows.find((r) => !r.done).id;
  else if (rows.length) {
    let fin = null;
    try { fin = JSON.parse(fs.readFileSync(path.join(root, FINISH_RECORD), 'utf8')); } catch { /* not finished */ }
    const runs = new Set(rows.map((r) => readRun(root, 'new', r.id)?.run ?? null));
    next = fin?.ok && recordSeal(fin) !== 'broken' && runs.size === 1 && runs.has(fin.run) ? `finished: ${FINISH_REPORT}` : 'finish: every feature is done; run them all on the new system at once, then bdd.mjs finish';
  }
  // The questions waiting for the person, of every step (answered together, on the canvas when there is one).
  // Each is checked before it is shown: a recommendation with its reason and source, the rule, what was searched.
  const current = (step) => steps[step].approved && !steps[step].changed.length;
  const running = runningQuestionsFrom(root);
  const sources = [
    [current('survey') ? [] : hearingQuestions(readFile(root, 'migration/survey/hearing.md') ?? '') ?? [], 'migration/survey/hearing.md 「調査のあとの質問」', false],
    [current('design') ? [] : designQuestions(readFile(root, 'migration/design.md')) ?? [], 'migration/design.md 「設計の質問」', false],
    [running.questions, `${running.source === 'json' ? QUESTIONS_JSON : QUESTIONS} 「進行中の質問」`, running.source === 'json'],
  ];
  problems.push(...running.problems);
  const waitingList = [];
  for (const [list, where, json] of sources) {
    const open = list.filter((q) => !q.example && isOpenQuestion(q));
    if (!open.length) continue;
    waitingList.push(...open);
    problems.push(...adviceProblems(open, where, { json }), ...ruleProblems(open, where, recommendationRules(), { json }));
    const unsearched = open.filter((q) => !searchedEnough(q.searched));
    if (unsearched.length) problems.push(`${where} without a real ${json ? '"searched"' : '「- **探したこと**：」'}: ${unsearched.map((q) => q.heading).slice(0, 12).join(', ')}; search the code, the survey and the runs before asking`);
  }
  const waiting = { questions: waitingList.map((q) => (typeof q.id === 'string' && q.id ? q.id : null) ?? q.heading.split(/\s/)[0]), withoutRecommendation: waitingList.filter((q) => !hasRecommendation(q)).length };
  return { oldSystem: oldSystem(root), steps, rows, problems, next, waiting, records: { sealed: records.sealed, legacy: records.legacy } };
}

// --- the command line ---------------------------------------------------------------------

export async function main(argv) {
  const opts = parseArgs(argv);
  const say = (lines) => { for (const l of lines) console.error(l); };
  if (opts.problem) { say([opts.problem]); return 2; }
  const root = path.resolve(opts.root ?? process.cwd());
  const [command, ...rest] = opts.positional;
  if (command === 'init') {
    const { made } = init(root);
    console.log(made.length ? `Made:\n${made.map((m) => `  ${m}`).join('\n')}` : 'tests/bdd/ is already there; nothing was changed.');
    console.log(`Next: run \`npm ci\` in ${BDD_DIR}/ once, then write the feature files under ${FEATURES_DIR}/<context>/<feature>/.`);
    return 0;
  }
  if (command === 'run') {
    stopAllOnSignal();
    const r = await run(root, rest[0], opts);
    if (r.problems?.length) say(r.problems);
    return r.code;
  }
  if (command === 'review') {
    if (!rest[0]) { say(['review needs the id of a feature']); return 2; }
    const { renderReview } = await import(pathToFileURL(path.join(KIT, 'scripts', 'bdd-review.mjs')).href);
    const r = renderReview(root, rest[0], opts);
    if (r.problems?.length) say(r.problems);
    if (r.file) console.log(`Wrote ${posix(path.relative(root, r.file))} (${Math.round(r.bytes / 1024)} KB). Send it to the reviewers (a shared folder or Teams; mail often drops .html files), then take their answers in with \`bdd.mjs import\`.`);
    for (const w of r.warnings ?? []) console.log(`Note: ${w}`);
    if (r.file) {
      const { features } = readFeatures(root);
      const f = features.find((x) => x.id === rest[0]);
      const g = f ? gaps(root, f) : { problems: [] };
      for (const p of g.problems) console.log(`Note: ${p} (bdd.mjs gaps ${rest[0]})`);
    }
    return r.code;
  }
  if (command === 'import') {
    if (!rest.length) { say(['import needs the answer files']); return 2; }
    const r = importAnswers(root, rest);
    if (r.problems?.length) say(r.problems);
    return r.code;
  }
  if (command === 'agree') {
    if (!rest[0]) { say(['agree needs the id of a feature']); return 2; }
    const r = agree(root, rest[0], { testsChangedAfterReview: Boolean(opts['tests-changed-after-review']) });
    if (r.problems?.length) say([`${rest[0]} cannot be agreed yet:`, ...r.problems.map((p) => `  ${p}`)]);
    return r.code;
  }
  if (command === 'check') {
    if (!rest[0]) { say(['check needs the id of a feature']); return 2; }
    const { features, problems } = readFeatures(root);
    if (problems.length) { say(problems); return 2; }
    const f = features.find((x) => x.id === rest[0]);
    if (!f) { say([`no feature has the id ${rest[0]}`]); return 2; }
    const r = check(root, f);
    for (const n of r.notices) console.log(`Note: ${n}`);
    if (r.done) { console.log(`${f.id}: done. Every scenario that runs passed on the new system with the tests that passed on the old one${f.scenarios.some((s) => s.tags.includes('@手動')) ? '; the @手動 ones above are for a person to check' : ''}.`); return 0; }
    say([`${f.id} is not done:`, ...r.problems.map((p) => `  ${p}`)]);
    return 1;
  }
  if (command === 'gaps' || command === 'compare') {
    if (!rest[0]) { say([`${command} needs the id of a feature`]); return 2; }
    const { features, problems } = readFeatures(root);
    if (problems.length) { say(problems); return 2; }
    const f = features.find((x) => x.id === rest[0]);
    if (!f) { say([`no feature has the id ${rest[0]}`]); return 2; }
    if (command === 'gaps') {
      const g = gaps(root, f);
      for (const e of g.entries) console.log(`  ${e.manual ? '?' : e.reached ? '✓' : '✗'}  ${e.entry}${e.by ? ` (cannot run on the old system: ${e.by.join(', ')} name it; a person checks that they cover it)` : e.manual ? ' (not an address: a person checks that a scenario covers it)' : ''}`);
      if (!g.entries.length) console.log(`  (plan.md lists no entry point for ${f.id})`);
      for (const n of g.notes) console.log(`Note: ${n}`);
      if (g.problems.length) { say([`${f.id} leaves out:`, ...g.problems.map((p) => `  ${p}`)]); return 1; }
      console.log(`${f.id}: every entry point that is an address was reached on the old system, and every 結果 step checks something.`);
      return 0;
    }
    const { renderCompare } = await import(pathToFileURL(path.join(KIT, 'scripts', 'bdd-compare.mjs')).href);
    const r = renderCompare(root, f.id, opts);
    if (r.problems?.length) { say(r.problems); return r.code; }
    const lines = differenceLines(r.compared);
    for (const l of lines) console.log(`  ${l}`);
    console.log(`Wrote ${posix(path.relative(root, r.file))}: ${r.differing} of ${r.compared.length} scenario(s) differ beyond what the steps check${r.differing ? '; open it and decide, with the person, whether each difference is meant' : ''}. Screens are compared pixel by pixel in the page itself.`);
    return 0;
  }
  if (command === 'ddl') {
    const r = ddl(root, opts);
    for (const w of r.code === 2 ? [] : r.warnings ?? []) console.log(`Note: ${w}`);
    if (r.counts) console.log(`Read ${r.counts.old} table(s) of the old DDL and ${r.counts.new} of the new schema.`);
    for (const a of r.allowed ?? []) console.log(`  allowed by design.md: ${a}`);
    if (r.problems?.length) { say([r.code === 1 ? 'The new schema differs from the old DDL (design.md keeps the old names and column counts; an exception goes in its table under 「データベース」):' : '', ...r.problems.map((p) => `  ${p}`)].filter(Boolean)); return r.code; }
    console.log('The new schema keeps every old table and column by name, and the column counts.');
    return 0;
  }
  if (command === 'finish') {
    const r = finish(root, opts);
    if (r.problems.length) {
      say(['Not finished yet:', ...r.problems.map((x) => `  ${x}`)]);
      console.log(`Wrote ${FINISH_REPORT} with what is left; the migration is not finished.`);
    } else {
      console.log('Every feature passed on the new system in one run. The migration is finished.');
      console.log(`Wrote ${FINISH_REPORT}: show it to the person (the @手動 scenarios are theirs to check).`);
    }
    return r.code;
  }
  if (command === 'status') {
    const r = status(root);
    if (opts.json) { console.log(JSON.stringify(r, null, 2)); return r.problems.length ? 1 : 0; }
    if (r.problems.length) say(r.problems);
    console.log(`old system: ${r.oldSystem}${r.oldSystem === 'unknown' ? ' (ask the person whether a test copy can run; setup.mjs --old-system)' : r.oldSystem === 'none' ? ' (every scenario is @元で未確認; agreed on reading only)' : ''}`);
    for (const [step, a] of Object.entries(r.steps)) console.log(`${step}: ${a.approved ? `approved${a.changed.length ? `, changed since: ${a.changed.join(', ')}` : ''}` : a.broken ? 'seal broken (not trusted)' : 'not approved'}`);
    if (!r.rows.length) console.log(`No feature in ${'migration/plan.md'} or under ${FEATURES_DIR}/ yet.`);
    for (const x of r.rows) console.log(x.written ? `${x.id}  ${x.name}  scenarios ${x.scenarios} | old ${x.old} | answered ${x.answered} | agreed ${x.agreed} | new ${x.new} | next: ${x.next}${x.planned ? '' : ' (not in plan.md)'}` : `${x.id}  ${x.name}  | next: ${x.next}`);
    if (r.waiting.questions.length) console.log(`Questions waiting for the person: ${r.waiting.questions.join(', ')}${r.waiting.withoutRecommendation ? ` (${r.waiting.withoutRecommendation} without a recommendation)` : ''}; ask them together (the canvas's questions page, or one list in the chat)`);
    if (r.records.legacy.length) console.log(`Note: ${r.records.legacy.length} record(s) predate record seals and are accepted as they are, so a change to them would not be seen: ${r.records.legacy.slice(0, 8).join(', ')}${r.records.legacy.length > 8 ? ', …' : ''}. The next command that writes a record seals what it writes (docs/SAFEGUARDS.md).`);
    if (r.next) console.log(`Next: ${r.next}`);
    return r.problems.length ? 1 : 0;
  }
  if (command === 'questions') {
    if (rest[0] === 'migrate') {
      const r = migrateQuestions(root);
      if (r.problems?.length) say(r.problems);
      else console.log(`Wrote ${QUESTIONS_JSON} (${r.count} question(s)) and rendered ${QUESTIONS} from it. The JSON is now the record: edit it, then run \`bdd.mjs questions sync\`.`); 
      return r.code;
    }
    if (rest[0] === 'sync') {
      const r = syncQuestionsMarkdown(root);
      if (r.problems?.length) say(r.problems);
      else console.log(`Rendered ${QUESTIONS} from ${QUESTIONS_JSON} (${r.count} question(s)).`);
      return r.code;
    }
    say(['questions migrate or questions sync']);
    return 2;
  }
  if (command === 'approve') {
    const r = approve(root, rest[0]);
    if (r.problems?.length) say([`${rest[0] ?? ''} cannot be approved yet:`, ...r.problems.map((p) => `  ${p}`)]);
    return r.code;
  }
  if (command === 'reopen') {
    if (!rest[0]) { say(['reopen needs the id of a feature']); return 2; }
    const r = reopen(root, rest[0]);
    if (r.problems?.length) say(r.problems);
    return r.code;
  }
  say(['usage: bdd.mjs init | approve survey|design | run old|new --base URL | gaps ID | review ID | import FILE... | agree ID | reopen ID | compare ID | check ID | ddl --new PATH | finish [--new PATH] [--accept-differences] | questions migrate|sync | status   (see the top of scripts/bdd.mjs)']);
  return 2;
}

const invokedDirectly = () => { try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (invokedDirectly()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error?.stack ?? String(error)); process.exitCode = 2; });
}
