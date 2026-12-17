#!/usr/bin/env node
// The scenarios of a migration, from the old system to the business review
// to the new system. Run in the migration's repository (or pass --root DIR).
//
//   node bdd.mjs init
//        copies the kit's template to tests/bdd/ (the pinned playwright-bdd and
//        Playwright, the configuration, support.mjs, adapters/) and creates
//        migration/features/; then run `npm ci` in tests/bdd once
//   node bdd.mjs run old --base URL [--feature ID] [--reset "<command>"] [--allow-host HOST]
//        runs the scenarios against the RUNNING old system (a test copy) and
//        writes migration/runs/old/<feature id>.json with each scenario's
//        result and its evidence (screenshots, rows, mails). Scenarios tagged
//        @変更, @元で未確認 or @手動 do not run on the old system.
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
//   node bdd.mjs run new --base URL [--start "<command>"] [--feature ID] [--reset "<command>"]
//        runs the same scenarios against the new system. Refused unless the
//        feature is agreed as it is now and the old run used the tests as
//        they are now (a test must pass on the old system before it may judge
//        the new one). With --start the kit starts and stops the new system.
//   node bdd.mjs check ID
//        whether the feature is done: agreed, and every scenario passed on the
//        new system with the same tests that passed on the old one
//   node bdd.mjs status [--json]
//        every feature and how far it is
//
// Exits 0 when the command succeeded, 1 when it ran and the answer is no
// (a failed scenario, an agreement not reached), 2 on bad usage.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { killTree, track, stopAllOnSignal } from './run.mjs';
import { answers as systemAnswers, baseUrl, startSystem } from './http.mjs';
import {
  ANSWERS_KIND, BDD_DIR, CHOICES, FEATURES_DIR, RUNS_DIR, agreedFile, agreementProblems, answerState, excludedOn,
  gherkinLib, lockChanges, openFiles, pageLockFile, readAgreed, readAnswers, readFeatures, readRun, reviewDir, reviewedLocks, runFile, runImages, safeName, sha, tagFilter, testsLock,
} from './bdd-model.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kitVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version; } catch { return 'unknown'; } };
const posix = (p) => p.split(path.sep).join('/');
const now = () => new Date().toISOString();

// --- options ------------------------------------------------------------------------

const VALUE = new Set(['--base', '--feature', '--reset', '--allow-host', '--start', '--wait-seconds', '--timeout-minutes', '--out', '--root']);
const FLAG = new Set(['--dev', '--draft', '--json', '--tests-changed-after-review']);
export function parseArgs(argv) {
  const opts = { positional: [], features: [], allow: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (FLAG.has(a)) { opts[a.slice(2)] = true; continue; }
    if (VALUE.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return { problem: `${a} needs a value` };
      i += 1;
      if (a === '--feature') opts.features.push(v);
      else if (a === '--allow-host') opts.allow.push(v.toLowerCase());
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

// What keeps a feature from running on the new system: [] when it may run.
export function newRunProblems(root, feature, lock) {
  const problems = [];
  const agreed = readAgreed(root, feature.id);
  if (!agreed) return [`${feature.id}: not agreed yet (bdd.mjs agree ${feature.id})`];
  for (const s of feature.scenarios) {
    if (agreed.scenarios?.[s.id] === undefined) problems.push(`${s.id}: added after the agreement; ask the reviewers about it first`);
    else if (agreed.scenarios[s.id] !== s.hash) problems.push(`${s.id}: changed after the agreement; ask the reviewers about it again`);
  }
  for (const id of Object.keys(agreed.scenarios ?? {})) if (!feature.scenarios.some((s) => s.id === id)) problems.push(`${id}: agreed, but no longer in ${feature.file}`);
  const old = readRun(root, 'old', feature.id);
  if (!old) problems.push(`${feature.id}: no run on the old system`);
  else {
    if (old.lock !== lock.hash) problems.push(`${feature.id}: tests/bdd/ changed after the last run on the old system (${lockChanges(old.lockFiles, lock.files).slice(0, 8).join(', ')}); run them on the old system again first`);
    for (const s of feature.scenarios) {
      if (excludedOn(s, 'old')) continue;
      const r = old.scenarios?.[s.id];
      if (!r || r.hash !== s.hash || r.status !== 'passed') problems.push(`${s.id}: did not pass on the old system as it is now`);
    }
  }
  return problems;
}

export async function run(root, side, opts, { out = console.log } = {}) {
  const problems = [];
  if (side !== 'old' && side !== 'new') return { code: 2, problems: ['run old or run new'] };
  if (!opts.base) problems.push('--base is required: the address of the running system');
  if (side === 'old' && opts.start) problems.push('--start is for the new system: start the old system (a test copy) yourself');
  const lib = gherkinLib(root);
  if (lib.problem) return { code: 2, problems: [lib.problem] };
  const { features, problems: read } = readFeatures(root, lib);
  if (read.length) return { code: 2, problems: read };
  const chosen = pick(features, opts.features, problems);
  if (!chosen.length && !problems.length) problems.push(`no feature files under ${FEATURES_DIR}/`);
  const base = opts.base ? baseUrl(opts.base, opts.allow) : {};
  if (base.problem) problems.push(base.problem);
  if (problems.length) return { code: 2, problems };
  const lock = testsLock(root);
  if (lock.problems.length) return { code: 2, problems: lock.problems };
  if (side === 'new') {
    const blocked = chosen.flatMap((f) => newRunProblems(root, f, lock));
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
    SPEC_RELAY_BDD_FEATURES: JSON.stringify(chosen.map((f) => posix(path.relative(bddDir, path.join(root, f.file))))),
    SPEC_RELAY_BDD_TAGS: tagFilter(side),
    SPEC_RELAY_RESET: opts.reset ?? '',
  };
  const timeoutMs = Math.max(1, Number(opts.timeoutMinutes) || 60) * 60 * 1000;
  let system = null;
  if (side === 'new' && opts.start) {
    system = await startSystem(opts.start, root, base.url, { waitMs: (Number(opts.waitSeconds) || 60) * 1000 });
    if (system.problem) return { code: 1, problems: [system.problem, system.output].filter(Boolean) };
  } else if (!(await systemAnswers(base.url.href))) {
    return { code: 1, problems: [`nothing answers at ${base.url.href}: start the ${side === 'old' ? 'old system (a test copy, never production)' : 'new system, or pass --start'} first`] };
  }
  let ran;
  try {
    const gen = await runNode(bddgen, ['-c', 'playwright.config.mjs'], { cwd: bddDir, env, timeoutMs });
    if (gen.code !== 0) return { code: 1, problems: ['bddgen could not turn the scenarios into tests (above: usually a step without a definition in tests/bdd/steps/)'] };
    ran = await runNode(playwright, ['test', '-c', 'playwright.config.mjs', '--workers=1', '--retries=0', '--reporter=list'], { cwd: bddDir, env, timeoutMs });
  } finally {
    if (system) await system.stop();
  }
  const records = fs.readdirSync(evidenceDir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(fs.readFileSync(path.join(evidenceDir, n), 'utf8')));
  const results = chosen.map((f) => record(root, side, f, records, { evidenceDir, base: base.url.href, lock }));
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
  for (const l of lines) out(l);
  return { code: failed ? 1 : 0, results, timedOut: ran.timedOut };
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
function record(root, side, feature, records, { evidenceDir, base, lock }) {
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
      const evidence = rec.evidence.map((e) => {
        if (e.kind !== 'shot' || !e.file) return e;
        fs.mkdirSync(images, { recursive: true });
        fs.copyFileSync(path.join(evidenceDir, e.file), path.join(images, e.file));
        return e;
      });
      return { line: p.line, values: p.values, status: rec.status, error: rec.error, failedStep: rec.failedStep, evidence };
    });
    const status = pickles.every((p) => p.status === 'passed') ? 'passed' : pickles.some((p) => p.status === 'not-run') && !pickles.some((p) => p.status === 'failed' || p.status === 'timedOut') ? 'not-run' : 'failed';
    scenarios[s.id] = { name: s.name, hash: s.hash, status, pickles };
  }
  const result = { kind: 'spec-relay-bdd-run', side, feature: feature.id, at: now(), base, kit: kitVersion(), lock: lock.hash, lockFiles: lock.files, ...(side === 'new' ? { open: openFiles(root) } : {}), scenarios };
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
    fs.writeFileSync(path.join(dir, name), `${JSON.stringify({ ...a, reviewer: a.reviewer.trim(), answers: valid, importedAt: now() }, null, 2)}\n`);
    const current = valid.filter((x) => feature.scenarios.find((s) => s.id === x.id).hash === x.hash).length;
    out(`${feature.id}: ${a.reviewer.trim()} — ${valid.length} answer(s)${valid.length - current ? `, ${valid.length - current} to an earlier text of the scenario` : ''}${a.missing ? '; 書かれていない動き: ' + a.missing.replace(/\s+/g, ' ').slice(0, 200) : ''}`);
    for (const x of valid.filter((y) => y.choice !== 'keep')) out(`  ${x.id}: ${CHOICES[x.choice]}${x.comment ? ` — ${x.comment}` : ''}`);
  }
  return { code: fails.length ? 1 : 0, problems: fails };
}

const pageLock = (root, id, lock) => { try { return JSON.parse(fs.readFileSync(pageLockFile(root, id, lock), 'utf8')).lockFiles ?? null; } catch { return null; } };

export function agree(root, id, { out = console.log, testsChangedAfterReview = false } = {}) {
  const lib = gherkinLib(root);
  const { features, problems } = readFeatures(root, lib);
  if (problems.length) return { code: 2, problems };
  const feature = features.find((f) => f.id === id);
  if (!feature) return { code: 2, problems: [`no feature has the id ${id}`] };
  const answers = readAnswers(root, id);
  const lock = testsLock(root);
  const blocked = agreementProblems(root, feature, { answers, lock, acceptTestChanges: testsChangedAfterReview });
  if (blocked.length) return { code: 1, problems: blocked };
  const state = answerState(feature, answers);
  const reviewers = [...new Set(Object.values(state).flatMap((s) => s.current.map((a) => a.reviewer)))].sort();
  const reviewed = reviewedLocks(state);
  const changed = [...new Set(reviewed.filter((l) => l !== lock.hash).flatMap((l) => { const files = pageLock(root, id, l); return files ? lockChanges(files, lock.files) : ['(unknown: the page record is missing)']; }))].sort();
  const agreed = {
    kind: 'spec-relay-agreed', feature: id, at: now(), reviewers, scenarios: Object.fromEntries(feature.scenarios.map((s) => [s.id, s.hash])), lock: lock.hash, lockFiles: lock.files,
    reviewedLocks: reviewed, ...(changed.length ? { testsChangedAfterReview: changed } : {}),
  };
  fs.mkdirSync(reviewDir(root, id), { recursive: true });
  fs.writeFileSync(agreedFile(root, id), `${JSON.stringify(agreed, null, 2)}\n`);
  out(`${id}: agreed (${feature.scenarios.length} scenario(s); ${reviewers.join(', ')}).${changed.length ? ` Recorded: tests/bdd/ changed after the review (${changed.join(', ')}).` : ''} The new system may now be run against it.`);
  return { code: 0 };
}

// Whether a feature is done: { done, problems, notices }.
export function check(root, feature, lock = testsLock(root)) {
  const problems = newRunProblems(root, feature, lock);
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
  return { done: problems.length === 0, problems, notices };
}

export function status(root) {
  const lib = gherkinLib(root);
  const { features, problems } = readFeatures(root, lib);
  const lock = lib.problem ? null : testsLock(root);
  const rows = features.map((f) => {
    const old = readRun(root, 'old', f.id);
    const nw = readRun(root, 'new', f.id);
    const state = answerState(f, readAnswers(root, f.id));
    const agreed = readAgreed(root, f.id);
    const onOld = f.scenarios.filter((s) => !excludedOn(s, 'old'));
    const count = (run, list) => list.filter((s) => run?.scenarios?.[s.id]?.hash === s.hash && run.scenarios[s.id].status === 'passed').length;
    const agreedNow = agreed && f.scenarios.every((s) => agreed.scenarios?.[s.id] === s.hash) && Object.keys(agreed.scenarios ?? {}).length === f.scenarios.length;
    const done = lock && check(root, f, lock).done;
    return {
      id: f.id, name: f.name, scenarios: f.scenarios.length,
      old: `${count(old, onOld)}/${onOld.length}${old && lock && old.lock !== lock.hash ? ' (tests changed since)' : ''}`,
      answered: `${f.scenarios.filter((s) => state[s.id].current.length).length}/${f.scenarios.length}`,
      agreed: agreedNow ? 'yes' : agreed ? 'changed since' : 'no',
      new: nw ? `${count(nw, f.scenarios.filter((s) => !excludedOn(s, 'new')))}/${f.scenarios.filter((s) => !excludedOn(s, 'new')).length}` : '-',
      done: Boolean(done),
    };
  });
  return { rows, problems };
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
  if (command === 'status') {
    const r = status(root);
    if (opts.json) { console.log(JSON.stringify(r, null, 2)); return r.problems.length ? 1 : 0; }
    if (r.problems.length) say(r.problems);
    if (!r.rows.length) console.log(`No feature files under ${FEATURES_DIR}/ yet.`);
    for (const x of r.rows) console.log(`${x.id}  ${x.name}  scenarios ${x.scenarios} | old ${x.old} | answered ${x.answered} | agreed ${x.agreed} | new ${x.new}${x.done ? ' | done' : ''}`);
    return r.problems.length ? 1 : 0;
  }
  say(['usage: bdd.mjs init | run old|new --base URL | review ID | import FILE... | agree ID | check ID | status   (see the top of scripts/bdd.mjs)']);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error?.stack ?? String(error)); process.exitCode = 2; });
}
