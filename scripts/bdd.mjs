#!/usr/bin/env node
// The scenarios of a migration, from the old system to the business review
// to the new system. Run in the migration's repository (or pass --root DIR).
//
//   node bdd.mjs inventory init
//        prepare optional source analysis without installing dependencies
//   node bdd.mjs inventory check ID [--json]
//        match inventory decisions to examples and old/new run records
//   node bdd.mjs inventory scan [--json]
//        inventory branch conditions and possible effects in the old source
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
//        person), missing 結果 steps, and missing or zero check counts (expect)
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
//   node bdd.mjs resolution import FILE
//        「書かれていない動き」の関連付け・対象外・質問化を記録する
//   node bdd.mjs agree ID [--tests-changed-after-review]
//        records the agreement (migration/review/<ID>/agreed.json) when every
//        scenario has 「このままでよい」 from a reviewer for its current text,
//        and no other answer; lists what stands in the way otherwise. Refused
//        when tests/bdd/ changed after the page the answers came from was made,
//        unless a person read the change (then the flag records it)
//        未処理の指摘・回答の競合があれば保留。テスト差の承認は変更前後の版の組だけに適用。
//        合意後のテスト変更には元での再実行と再合意が必要。新側専用ファイルは新側だけ再実行。
//   node bdd.mjs run new --base URL [--build-id ID] [--start "<command>"] [--feature ID] [--reset "<command>"] [--allow-host HOST]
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
//        未比較の例があれば check と finish は停止。差の承認でも省略できない。
//   node bdd.mjs decision import FILE [--build-id ID]
//   node bdd.mjs decision list ID [--json]
//   node bdd.mjs accept --reviewer NAME --reason TEXT [--build-id ID] [--at ISO] [--new PATH...] [--schema-old FILE --schema-new FILE]
//   node bdd.mjs finish [--new FILE|FOLDER] [--build-id ID] [--accept-differences] [--schema-old FILE --schema-new FILE]
//        the end: every feature agreed and passed on the new system in one
//        run, nothing left out (gaps), no difference beyond what the steps
//        check unless individually approved via decision import, the
//        new schema checked against the old DDL once more (--new),
//        and migration/finish.md, the report for the person (the @手動,
//        @元で未確認, @変更 and @推定 scenarios, the outside systems, the
//        differences left, the decisions of plan.md)
//   node bdd.mjs ddl [--new FILE|FOLDER] [--old FILE|FOLDER] [--schema-old FILE --schema-new FILE]
//        the new schema against the old DDL by name (tables, columns, column
//        counts); the old one defaults to 「DDL のファイル：」 in
//        migration/survey/database.md, the exceptions come from design.md
//        --schema-old and --schema-new compare SQL Server metadata snapshots.
//   Each feature runs with the shared files of tests/bdd/ and its own steps
//   (steps/<ID>.mjs, steps/<ID>/), never another feature's.
//   node bdd.mjs reopen ID
//        sets an agreement aside (kept as agreed-<time>.json) so that agreed
//        scenarios may change; they go through the old system and the review again
//   node bdd.mjs approve survey|design
//        records that the person approved the survey (migration/survey/*.md
//        and migration/plan.md) or the target design (migration/design.md):
//        migration/approvals.json with each file's hash. The survey needs every
//        entry point of survey/inventory.md owned by one feature of plan.md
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
//   (--json takes --out FILE under migration/.work/: the result goes into the file)
//        the survey and the design, every feature of plan.md (and any other
//        feature file) and how far it is, and what comes next
//
// Every record these commands write (approvals, runs, answers, resolutions, agreements,
// the page locks, finish) carries a seal (`sealed`): a record changed after
// the kit wrote it is named by status, check and finish instead of trusted,
// and the commands that would decide on it refuse. Records from before seals
// are accepted as they are and named by status. See scripts/bdd-model.mjs.
//
// Exits 0 when the command succeeded, 1 when it ran and the answer is no
// (a failed scenario, an agreement not reached), 2 on bad usage.
import { analysisConfigDigest, analysisSummary, ensureIgnore, readMappings, replaceJson } from './inventory/index.mjs';
import { evaluateInventory } from './inventory/coverage.mjs';
import { evaluateReferences, referenceNotices } from './inventory/references.mjs';
import { evaluateFeature } from './bdd-state.mjs';
import { appendDecisions, decisionState, validTime, findingFor } from './bdd-decisions.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareRuns, comparisonText, differenceLines, structuredDifferences, entryAssignments, entryKey, findGaps, gapText, outcomeChecks, issueText, noticeText, summarizeComparison } from './bdd-trail.mjs';
import { compareSchemas, readSchemaJson } from './schema-compare.mjs';
import { allowedChanges, compareDdl, readDdl } from './ddl.mjs';
import { readOutside } from './outside.mjs';
import { configProblem } from './config.mjs';
import { OLD_SYSTEM_JA, newRunProblems, oldSystem, run } from './bdd-run.mjs';
import { invokedDirectly, posix } from './util.mjs';
import { HEADING_ID, QUESTIONS_JSON, QUESTIONS_VIEW_COMMENT, isOpenQuestion, questionsIn, runningQuestions, runningQuestionsFrom, renderQuestionsMarkdown, validateQuestionsJson, writeQuestionsJson } from './questions.mjs';
import {
  ANSWERS_KIND, BDD_DIR, CHOICES, FEATURES_DIR, RUNS_DIR, TAG, agreedFile, evidenceHash, readJson, featureInput, reservedName, resolutionFile, excludedOn, executionProblem,
  createProjectContext, gherkinLib, lockChanges, pageLockFile, readFeatures, readRun, recordProblem, recordSeal, recordState, reviewDir, reviewedLocks, safeName, sealRecord, sha, testsLock,
} from './bdd-model.mjs';

// Running the scenarios lives in bdd-run.mjs; re-exported for the tests and
// the command line (scripts/bdd-cli.mjs).
export { newRunProblems, oldSystem, run };

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kitVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version; } catch { return 'unknown'; } };
const now = () => new Date().toISOString();

// --- options ------------------------------------------------------------------------

const VALUE = new Set(['--build-id', '--reviewer', '--reason', '--at', '--base', '--feature', '--reset', '--allow-host', '--start', '--wait-seconds', '--timeout-minutes', '--out', '--root', '--old', '--new', '--schema-old', '--schema-new']);
const FLAG = new Set(['--dev', '--draft', '--json', '--tests-changed-after-review', '--record', '--accept-differences']);
export function parseArgs(argv) {
  const opts = { positional: [], features: [], allow: [], old: [], new: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (FLAG.has(a)) { opts[a.slice(2)] = true; continue; }
    if (VALUE.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--') || (['--build-id', '--schema-old', '--schema-new'].includes(a) && !v.trim())) return { problem: `${a} needs a value` };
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
  if (ensureIgnore(root)) made.push('migration/.gitignore');
  return { made };
}

// --- answers ------------------------------------------------------------------------

// The checksum the review page puts under a copied answer (FNV-1a of the UTF-8 bytes).
export function fnv(text) {
  let h = 0x811c9dc5;
  for (const b of Buffer.from(text, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
// A mail program may wrap the marker lines too, and quote what it wrapped.
const GAP = String.raw`(?:[\s>]|=\r?\n|&nbsp;)+`;
const BEGIN = `-----BEGIN${GAP}SPEC-RELAY${GAP}ANSWERS`;
const END = `-----END${GAP}SPEC-RELAY${GAP}ANSWERS`;
const BLOCK = new RegExp(`${BEGIN}-----((?:(?!${BEGIN})[\\s\\S])*?)${END}${GAP}([0-9a-f]{8})-----`);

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
  if (data.missing !== undefined && typeof data.missing !== 'string') return { problem: 'missing must be text' };
  if (data.lock != null && typeof data.lock !== 'string') return { problem: 'invalid test lock' };
  if (data.exportedAt !== undefined && (typeof data.exportedAt !== 'string' || !Number.isFinite(Date.parse(data.exportedAt)))) return { problem: 'not an answer file of a spec-relay review page' };
  return { answers: data };
}

// Every set of answers in a file: a mail thread quotes the block of a colleague
// above or below one's own. { answers: [..], problems: [..] }. A mail saved with
// its text and its HTML holds the same block twice: one that reads is enough.
export function parseAllAnswers(text) {
  const blocks = [...text.matchAll(new RegExp(BLOCK.source, 'g'))];
  // A block cut on the way beside a whole one: someone's answers are missing.
  const marks = (mark) => (text.match(new RegExp(mark, 'g')) ?? []).length;
  const cut = blocks.length && Math.max(marks(BEGIN), marks(END)) > blocks.length
    ? ['another copied block in it is cut or broken, so the answers in that block were not taken in; compare the names below with who answered, and ask the one missing for the file 「回答を書き出す」 writes'] : [];
  if (blocks.length < 2) { const r = parseAnswers(blocks[0]?.[0] ?? text); return r.problem ? { answers: [], problems: [r.problem, ...cut] } : { answers: [r.answers], problems: cut }; }
  const good = new Map();
  const bad = new Map();
  for (const b of blocks) {
    const r = parseAnswers(b[0]);
    if (r.problem) bad.set(b[2], r.problem); else good.set(b[2], r.answers);
  }
  return { answers: [...good.values()], problems: [...[...bad].filter(([sum]) => !good.has(sum)).map(([, problem]) => `one of the ${blocks.length} copied blocks: ${problem}`), ...cut] };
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
    const parsed = parseAllAnswers(text);
    fails.push(...parsed.problems.map((p) => `${file}: ${p}`));
    for (const a of parsed.answers) take(file, a);
  }
  function take(file, a) {
    const feature = features.find((f) => f.id === a.feature);
    if (!feature) { fails.push(`${file}: the answers are for ${a.feature}, which no feature file has`); return; }
    const valid = a.answers.filter((x) => x && feature.scenarios.some((s) => s.id === x.id) && typeof x.choice === 'string' && Object.hasOwn(CHOICES, x.choice));
    const dir = path.join(reviewDir(root, feature.id), 'answers');
    fs.mkdirSync(dir, { recursive: true });
    const finding = a.missing?.trim() ? findingFor(feature.id, a.reviewer, a.missing) : null;
    const name = `${String(a.exportedAt ?? '').replace(/[^0-9]/g, '').slice(0, 14)}-${safeName(a.reviewer.trim())}-${sha(JSON.stringify(a), 32)}.json`;
    fs.writeFileSync(path.join(dir, name), `${JSON.stringify(sealRecord({ ...a, findingId: finding?.findingId, reviewer: a.reviewer.trim(), answers: valid, importedAt: now() }), null, 2)}\n`);
    const current = valid.filter((x) => feature.scenarios.find((s) => s.id === x.id).hash === x.hash).length;
    out(`${feature.id}: ${a.reviewer.trim()} — ${valid.length} answer(s)${valid.length - current ? `, ${valid.length - current} to an earlier text of the scenario` : ''}${finding ? `; 書かれていない動き（${finding?.findingId}）: ${a.missing.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`);
    for (const x of valid.filter((y) => y.choice !== 'keep')) out(`  ${x.id}: ${CHOICES[x.choice]}${x.comment ? ` — ${x.comment}` : ''}`);
  }
  return { code: fails.length ? 1 : 0, problems: fails };
}

function decisionContext(root, input, buildId, compared, project) {
  const { feature, oldRun, newRun, lock, open } = input;
  const invalidRun = input.records.some(p => p.startsWith(`${RUNS_DIR}/`));
  return {
    feature: feature.id, scenarios: feature.scenarios, lock: lock.hash, openFiles: open,
    buildId: buildId ?? (invalidRun ? undefined : newRun?.buildId), runId: newRun?.run,
    evidenceHash: ref => evidenceHash(root, ref, project),
    differences: invalidRun ? [] : structuredDifferences(feature.id, compared ?? compareRuns(feature, oldRun, newRun, lock.hash, open)),
  };
}

export function importResolutions(root, file, { buildId } = {}) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const { features, problems } = readFeatures(root);
    if (problems.length) return { code: 2, problems };
    const feature = features.find(f => f.id === data?.feature);
    if (!feature) throw new Error('現行の機能 ID を feature に指定してください');
    const input = featureInput(root, feature);
    const damaged = input.records.filter(p => p.includes('/answers/') || p.includes('/resolutions.json'));
    if (damaged.length) return { code: 1, problems: damaged };
    const { findings } = evaluateFeature(input);
    const decisions = appendDecisions(data, input.decisions, {
      ...decisionContext(root, input, buildId),
      findingIds: findings.map(f => f.findingId),
      ids: feature.scenarios.map(s => s.id),
      questions: runningQuestionsFrom(root).questions,
    });
    const record = sealRecord({ kind: 'spec-relay-decisions', feature: feature.id, decisions });
    fs.mkdirSync(reviewDir(root, feature.id), { recursive: true });
    fs.writeFileSync(resolutionFile(root, feature.id), `${JSON.stringify(record, null, 2)}\n`);
    return { code: 0, problems: [], feature: feature.id, added: decisions.length - input.decisions.length };
  } catch (error) { return { code: 1, problems: [`${file}: ${error.message}`] }; }
}

const pageLock = (root, id, lock, context) => {
  try {
    const record = readJson(pageLockFile(root, id, lock), context);
    return recordSeal(record, context) === 'broken' ? null : record?.lockFiles ?? null;
  } catch { return null; }
};

export function agree(root, id, { out = console.log, testsChangedAfterReview = false } = {}) {
  const lib = gherkinLib(root);
  const context = createProjectContext(root, { lib, featureId: id });
  const { features, problems } = context.parsed;
  if (problems.length) return { code: 2, problems };
  const feature = features.find((f) => f.id === id);
  if (!feature) return { code: 2, problems: [`no feature has the id ${id}`] };
  const input = featureInput(root, feature, { context, acceptTestChanges: testsChangedAfterReview });
  const { lock } = input;
  const { state, findings, stale, agreementReasons: reasons } = evaluateFeature(input);
  if (reasons.length) return { code: 1, reasons, problems: reasons.map(r => r.reason) };
  const reviewers = [...new Set(Object.values(state).flatMap((s) => s.current.map((a) => a.reviewer)))].sort();
  const reviewed = reviewedLocks(state);
  const changed = [...new Set(stale.flatMap(from => {
    const files = pageLock(root, id, from, context);
    return files ? lockChanges(files, lock.files) : ['(unknown: the page record is missing)'];
  }))].sort();
  const agreed = sealRecord({
    kind: 'spec-relay-agreed', feature: id, at: now(), reviewers, scenarios: Object.fromEntries(feature.scenarios.map((s) => [s.id, s.hash])), lock: lock.hash, lockFiles: lock.files,
    findings, approvedChanges: stale.map(from => ({ from, to: lock.hash })), reviewedLocks: reviewed, ...(changed.length ? { testsChangedAfterReview: changed } : {}),
  });
  fs.mkdirSync(reviewDir(root, id), { recursive: true });
  if (input.agreed) reopen(root, id, { out: () => {} });
  fs.writeFileSync(agreedFile(root, id), `${JSON.stringify(agreed, null, 2)}\n`);
  out(`${id}: agreed (${feature.scenarios.length} scenario(s); ${reviewers.join(', ')}).${changed.length ? ` Recorded: tests/bdd/ changed after the review (${changed.join(', ')}).` : ''} The new system may now be run against it.`);
  return { code: 0 };
}

// Whether a feature is done: { done, problems, notices }.
export function check(root, feature, lock, buildId, context = createProjectContext(root, { featureId: feature.id })) {
  return checkInput(root, featureInput(root, feature, { lock, context }), buildId, context);
}

function checkInput(root, input, buildId, project) {
  const { feature, lock, newRun: run, oldRun: old, agreed } = input;
  const { scenarios, ...comparison } = summarizeComparison(feature, old, run, lock.hash, input.open);
  const outcomes = outcomeChecks(feature, old, { newRun: run, phase: 'new' });
  const { reasons, canAgree, agreementValid, canRunNew, automaticDone, next, findings, changedOpen, passedOld, passedNew, state } = evaluateFeature({ ...input, comparison, outcomeIssues: outcomes.issues });
  const outcomeIssues = new Set(outcomes.issues);
  const problems = reasons.map(r => outcomeIssues.has(r) ? gapText(r) : r.exampleKey ? issueText(r) : r.reason);
  const notices = comparison.notices.map(noticeText);
  if (Array.isArray(agreed?.testsChangedAfterReview) && agreed.testsChangedAfterReview.length) notices.push(`tests/bdd/ changed after the review and was agreed with --tests-changed-after-review: ${agreed.testsChangedAfterReview.join(', ')}`);
  if (run?.open && Object.keys(run.open).length) notices.push(`${Object.keys(run.open).map((f) => `${BDD_DIR}/${f}`).join(' and ')}: written for the new system and not locked; a person reads them before calling the feature done (a translation there can make a step pass, too)`);
  const context = decisionContext(root, input, buildId, scenarios, project);
  const decisions = decisionState(context, input.decisions);
  const unapproved = decisions.differences.filter(d => !d.approved);
  const noAutomatic = feature.scenarios.every(s => excludedOn(s, 'new'));
  if (noAutomatic) notices.push('自動実行対象なし');
  for (const r of decisions.requirements) notices.push(requirementText(r));
  for (const d of decisions.differences) notices.push(differenceText(d));
  if (unapproved.length) notices.push(`bdd.mjs decision list ${feature.id} で未承認の差を確認してください`);
  // What the steps do not check: other screens, requests or data on the new system.
  const lines = differenceLines(scenarios);
  if (lines.length) {
    const SHOWN = 15;
    notices.push(`the new system went other ways than the old one where the steps do not look (bdd.mjs compare ${feature.id} shows them side by side; a person decides whether each is meant):\n${lines.slice(0, SHOWN).map((l) => `    ${l}`).join('\n')}${lines.length > SHOWN ? `\n    … and ${lines.length - SHOWN} more` : ''}`);
  }
  const version = sha(JSON.stringify([feature.id, context.lock, input.open, feature.scenarios.map(s => s.hash), old, run, agreed, input.decisions, context.buildId]), 64);
  return { decisions, version, noAutomatic, buildId: context.buildId, unapproved, manualPending: decisions.manualPending, outcomes, done: automaticDone, automaticDone, reasons, canAgree, agreementValid, canRunNew, next, findings, changedOpen, passedOld, passedNew, state, problems, notices, comparison, differences: lines };
}

export const differenceText = d => `${d.approved ? '承認済み' : '未承認'} ${d.differenceId} ${d.line}`;
export function requirementText({ scenario, tag, kind, reason, decision: d }) {
  return `${scenario} ${tag} ${kind}：${reason || '確認済み'}${d ? `（${[d.result, d.reviewer, d.at, d.buildId, d.evidenceRef, d.followUp].filter(Boolean).join('・')}）` : ''}`;
}

export function listDecisions(root, id, { buildId } = {}) {
  const { features, problems } = readFeatures(root);
  const feature = features.find(f => f.id === id);
  if (problems.length || !feature) return { code: 2, problems: problems.length ? problems : [`機能 ${id} がありません`] };
  const input = featureInput(root, feature);
  const context = decisionContext(root, input, buildId);
  return { code: input.records.length ? 1 : 0, problems: input.records, feature: id, decisions: input.decisions, ...decisionState(context, input.decisions) };
}

function assignments(root, plan) {
  const inventory = tableRows(readFile(root, 'migration/survey/inventory.md'), null, { all: true }).map(r => codes(r[0])[0] ?? r[0]).filter(Boolean);
  return { inventory, ...entryAssignments(plan, inventory) };
}

// Only current evidence is passed to coverage. compareRuns also checks the
// scenario hash, example key, open files and completeness of the comparison.
function inventoryEvidence(root, f, none, project) {
  const { lock, oldRun, newRun, records, open } = featureInput(root, f, { context: project });
  // Coverage evidence must be a sealed record: the fields it relies on
  // (execution, exampleKey) only exist in records written after seals, so a
  // seal-less record here was edited, not inherited.
  const valid = (run, side) => run?.side === side && run.feature === f.id && run.run &&
    run.kind === 'spec-relay-bdd-run' && run.lock === lock.hash && !lock.problems.length &&
    recordSeal(run) === 'sealed' &&
    !records.some(p => p.startsWith(`${RUNS_DIR}/${side}/`)) ? run : null;
  const old = none ? null : valid(oldRun, 'old');
  const nw = newRun?.execution?.status === 'passed' ? valid(newRun, 'new') : null;
  const examples = new Map();
  for (const row of compareRuns(f, old, nw, lock.hash, open)) {
    for (const p of row.pickles) examples.set(p.exampleKey, {
      compared: p.compared, differs: p.differs,
      oldFailure: old?.execution?.status === 'failed' && p.old?.status === 'failed' ? p.old : null,
      old: old?.execution?.status === 'passed' && row.old?.status === 'passed' ? p.old : null,
      new: row.new?.status === 'passed' ? p.new : null,
    });
  }
  // /end emits sparse calls and mails maps. Only receivers included in this
  // run's locked stubs.json can have a known zero when their key is absent.
  const receivers = new Set(project.outside.deps.map(d => `${d.kind}:${d.name}`));
  return { ...f, examples, receivers, oldAnalysis: old?.analysis ?? null, runs: { old: old?.run, new: nw?.run } };
}

// What no scenario's 「元」 names. Only information: whatever goes wrong here must
// not hold a step, so it has its own try and never becomes a finding.
function referenceReport(root, features, id, { config, manifest, mappings, recheck, every, current }, report) {
  if (!manifest) return [];
  try {
    const decided = new Set(mappings.flatMap(m => m.rules).flatMap(r => r.candidateIds));
    const found = evaluateReferences({ root, source: config.source, files: Object.keys(manifest.files), candidates: manifest.candidates, decided, features, id, entryFiles: id ? entryFiles(root, id) : [], verify: recheck });
    report.references = every ? { current, ...found } : { counts: found.counts };
    return referenceNotices(found, id, current);
  } catch (error) { return [`inventory: 「元」との照合ができませんでした（${error.message}）`]; }
}

// The files survey/inventory.md names for the feature's own entry points.
function entryFiles(root, id) {
  const own = readPlan(root).find(p => safeName(p.id).toLowerCase() === safeName(id).toLowerCase())?.entries ?? [];
  return tableRows(readFile(root, 'migration/survey/inventory.md'), null, { all: true })
    .filter(r => own.includes(entryKey(codes(r[0])[0] ?? r[0]))).flatMap(r => codes(r[4] ?? '')).map(f => f.replace(/:.*$/, ''));
}

function inventoryText(i) {
  const sources = i.sources?.map(c => `${c.path} ${c.scope ?? ''} ${c.line}行目`).join(', ');
  return ['inventory:', i.feature, i.ruleId, i.scenario, i.caseId, i.code, i.reason,
    ...Object.values(i.inputs ?? {}), sources && `根拠 ${sources}`, i.nextAction && `次の操作 ${i.nextAction}`].filter(Boolean).join(' ');
}

// A legacy system has thousands of candidates nobody has rated yet. status,
// gaps and finish run at every step, so they give their number only;
// `every` (inventory check) keeps the list in its findings.
function inventoryReport(root, features, id, project = createProjectContext(root), { recheck = true, phase = 'new', every = false } = {}) {
  const context = {};
  const analysis = analysisSummary(root, { recheck, context });
  const mode = analysis?.mode ?? 'off';
  const findings = [];
  const problems = [];
  const notices = [];
  const report = { version: 1, feature: id, mode, findings, problems, notices, code: 0 };
  if (mode === 'off') {
    notices.push('inventory: 解析を使っていません');
    return { analysis, report };
  }
  const { config, manifest } = context;
  if (analysis.state === 'invalid') report.code = 2;
  if (analysis.state !== 'current') findings.push({
    code: analysis.state, reason: analysis.problem ?? '解析結果が最新でないか、解析に失敗しました', nextAction: analysis.state === 'invalid' ? '設定を確認' : 'bdd.mjs inventory scan',
  });
  if (context.unsupportedFiles) findings.push({
    code: 'unsupported-extension', blocking: false, reason: `未対応の拡張子 ${context.unsupportedFiles}ファイル`, nextAction: 'inventory scan で対象を確認',
  });
  if (analysis.counts?.unsupported) findings.push({
    code: 'unsupported-syntax', blocking: false, reason: `未対応の構文 ${analysis.counts.unsupported}件`, nextAction: 'scan.json の位置を確認',
  });
  if (!config) {
    (mode === 'required' ? problems : notices).push(inventoryText(findings[0]));
    report.counts = { required: 0, written: 0, missing: 0, unclassified: null, highRisk: null, unevaluated: null, compared: 0 };
    return { analysis, report };
  }
  try {
    const { highRiskCandidateIds, requiredRuleIds, requiredExtensions, include, exclude, source } = config;
    report.scope = { mode, source, include, exclude, requiredExtensions, highRiskCandidateIds, requiredRuleIds };
    const mappings = readMappings(root, features);
    report.analysisLock = sha(JSON.stringify([config.configHash, manifest?.sealed, mappings]), 64);
    const none = oldSystem(root) === 'none';
    const evidence = features.map(f => mappings.some(m => m.feature === f.id) ? inventoryEvidence(root, f, none, project) : f);
    report.runs = Object.fromEntries(evidence.filter(f => f.runs && (!id || id === f.id)).map(f => [f.id, f.runs]));
    const all = evaluateInventory({ mappings, features: evidence, candidates: manifest?.candidates ?? [], highRiskCandidateIds, requiredRuleIds, none, phase, mode, manifestFiles: manifest?.files ?? {} });
    findings.push(...all.filter(i => !id || !i.feature || i.feature === id));
    if (manifest?.code !== 2) notices.push(...referenceReport(root, features, id, { config, manifest, mappings, recheck, every, current: analysis.state === 'current' }, report));
  } catch (error) {
    findings.push({ code: 'invalid-mapping', reason: error.message, nextAction: '設定と対応表を確認' });
    report.code = 2;
    // The candidate pool does not vanish because the mapping is broken:
    // count it as unclassified instead of reporting a clean zero.
    const pool = manifest?.candidates ?? null;
    report.unclassifiedPool = pool && {
      unclassified: pool.length,
      highRisk: pool.filter(c => (config.highRiskCandidateIds ?? []).includes(c.id)).length,
    };
  }
  const cases = findings.filter(i => i.caseId);
  const written = cases.filter(i => i.exampleKey).length;
  report.counts = {
    required: cases.length, written, missing: cases.length - written,
    unclassified: report.unclassifiedPool?.unclassified ?? findings.filter(i => i.code === 'unclassified').length,
    highRisk: report.unclassifiedPool?.highRisk ?? findings.filter(i => i.code === 'unclassified' && i.blocking).length,
    compared: cases.filter(i => i.code === 'compared').length,
  };
  report.counts.unevaluated = report.counts.unclassified - report.counts.highRisk;
  delete report.unclassifiedPool;
  notices.push(`inventory: 必要な例 ${cases.length}件 記載済み ${written}件 不足 ${cases.length - written}件 未分類 ${report.counts.unclassified}件（高リスク ${report.counts.highRisk}件、リスク未評価 ${report.counts.unevaluated}件）${report.counts.unevaluated ? `。リスク未評価の一覧は inventory check ${id ?? '<ID>'} --json` : ''}`);
  const listed = findings.filter(i => i.code !== 'unclassified' || i.blocking);
  if (!every) report.findings = listed;
  for (const i of listed) {
    if (i.blocking === false && !i.nextAction) continue;
    (mode === 'required' && i.blocking !== false ? problems : notices).push(inventoryText(i));
  }
  if (problems.length && !report.code) report.code = 1;
  return { analysis, report };
}

export function inventoryCheck(root, id) {
  const { features, problems } = readFeatures(root);
  if (problems.length) throw new Error(problems.join('\n'));
  if (reservedName(id) || !features.some(f => f.id === id)) throw new Error(`Invalid inventory feature: ${id}`);
  const { report } = inventoryReport(root, features, id, undefined, { every: true });
  replaceJson(root, `migration/.work/analysis/coverage/${safeName(id)}.json`, report);
  return report;
}

export function gaps(root, feature) {
  const configured = fs.existsSync(path.join(root, 'migration/analysis/config.json'));
  const { report } = inventoryReport(root, configured ? readFeatures(root).features : [], feature.id, undefined, { phase: 'old' });
  const plan = readPlan(root);
  const ownership = assignments(root, plan);
  const g = featureGaps(root, feature, plan, { phase: 'old' });
  g.inventory = report;
  g.notes.push(...report.notices);
  g.problems.push(...report.problems);
  g.issues.push(...report.findings.filter(i => report.mode === 'required' && i.blocking !== false));
  g.issues.push(...ownership.issues);
  g.problems.push(...ownership.issues.map(gapText));
  g.notes.push(...ownership.notices.map(gapText));
  return g;
}

function featureGaps(root, feature, plan, options, context) {
  const planned = plan.find(p => safeName(p.id).toLowerCase() === safeName(feature.id).toLowerCase());
  const entries = planned?.entries ?? [];
  const none = oldSystem(root) === 'none';
  const oldRun = none ? null : readRun(root, 'old', feature.id, context);
  const deps = none ? [] : (context?.outside ?? readOutside(root)).deps;
  const g = findGaps(feature, oldRun, none ? [] : entries, deps, { ...options, oldUnavailable: none });
  if (none) {
    g.entries = entries.map(entry => ({ entry, reached: false, manual: true }));
    for (const s of feature.scenarios) if (!excludedOn(s, 'old')) g.problems.push(`${s.id}: the old system cannot run (migration/kit.json oldSystem: none), so it needs ${TAG.unverified} (or ${TAG.change} or ${TAG.manual})`);
    g.notes.push('元のシステムを動かせないため入口は人が確認し、自動例の結果は新側で検査します。');
  } else {
    const problem = recordProblem(`${RUNS_DIR}/old/${safeName(feature.id)}.json`, oldRun, context);
    if (problem) g.problems.push(problem);
  }
  return g;
}

// The old DDL against the new schema, by name: { code, problems, allowed }.
function ddlNames(root, { old = [], new: nw = [] }) {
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
  return { code: result.problems.length ? 1 : 0, ...result, schemaHash: sha(JSON.stringify([[...before.tables], [...after.tables]]), 64), warnings, counts: { old: before.tables.size, new: after.tables.size } };
}

function detailedSchema(root, { schemaOld, schemaNew }) {
  if (!schemaOld || !schemaNew) return { code: 2, problems: ['SQL Server詳細比較には --schema-old FILE --schema-new FILE が必要です'] };
  try {
    const before = readSchemaJson(path.resolve(root, schemaOld));
    const after = readSchemaJson(path.resolve(root, schemaNew));
    const file = path.join(root, 'migration/schema-exceptions.json');
    const rules = fs.existsSync(file) ? readSchemaJson(file) : undefined;
    const result = compareSchemas(before, after, rules);
    if (result.invalid) return { ...result, code: 2 };
    return { ...result, code: result.problems.length ? 1 : 0,
      counts: { old: before.tables.length, new: after.tables.length },
      schemaHash: sha(JSON.stringify([before, after, rules]), 64) };
  } catch (error) { return { code: 2, problems: [error.message] }; }
}

export function ddl(root, options = {}) {
  const detailRequested = options.schemaOld !== undefined || options.schemaNew !== undefined || options.requireSchema;
  if (!detailRequested) return ddlNames(root, options);
  const detail = detailedSchema(root, options);
  let names = null;
  if (options.old?.length || options.new?.length || DDL_FILE(root)) {
    try { names = ddlNames(root, options); }
    catch (error) { names = { code: 2, problems: [error.message] }; }
  }
  return {
    code: Math.max(names?.code ?? 0, detail.code), names, detail,
    problems: [...(names?.problems ?? []), ...detail.problems.map(p => `SQL Server詳細比較${detail.code === 2 ? '（判定不能）' : ''}: ${p}`)],
    allowed: [...(names?.allowed ?? []), ...(detail.allowed ?? [])],
    warnings: names?.warnings ?? [], counts: { ...names?.counts, schema: detail.counts },
    schemaHash: sha(JSON.stringify([names?.schemaHash, detail.schemaHash]), 64),
  };
}

function databaseReport(root, result) {
  const names = result?.detail ? result.names : result;
  const detail = result?.detail;
  const lines = [names ? (names.code === 0
    ? `元の DDL のテーブル ${names.counts.old} 件の名前・カラム名・カラム数が、新しいスキーマでも同じです。`
    : `元の DDL との比較${names.code === 2 ? '（判定不能）' : ''}：${names.problems.join('、')}`)
    : DDL_FILE(root) ? 'まだ比べていません（--new を渡してください）。' : '元の DDL はありません。'];
  if (names?.allowed?.length) lines.push(`design.md で認めた違い：${names.allowed.join('、')}`);
  if (!detail) return [...lines, 'SQL Server詳細比較は実施していません。'];
  lines.push('', 'SQL Server詳細比較（表・列・型・制約・索引・トリガー）');
  if (detail.code === 2) return [...lines, `判定不能：${detail.problems.join('、')}`];
  return [...lines, `旧 ${detail.counts.old} 表、新 ${detail.counts.new} 表。未承認の差 ${detail.problems.length} 件、判断済み ${detail.allowed.length} 件。`,
    ...detail.problems.map(p => `- 未承認：${p}`), ...detail.allowed.map(p => `- 判断済み：${p}`)];
}

// --- finish -------------------------------------------------------------------------

export const FINISH_REPORT = 'migration/finish.md';
const FINISH_RECORD = 'migration/runs/finish.json';
const DDL_FILE = (root) => oldDdlFiles(root).length > 0;
const LEVELS = { 1: '1 検証環境', 2: '2 記録と再生', 3: '3 契約から作った応答（推定）', 4: '4 送らずに受けるだけ' };

const ACCEPTANCE = 'migration/runs/acceptance.json';
const labels = {
  working: '仕上げ前', blocked: '要修正', failed: '手動確認で不一致・要修正', pending: '自動検査完了・手動確認待ち',
  ready: '最終受入待ち', accepted: '受入済み', stale: '受入の再確認が必要',
};

// Status follows the last explicit declaration only for the same run.
// Both writing commands require fresh DDL paths and build declarations.
function evaluateProject(root, options) {
  const context = createProjectContext(root);
  const previous = readJson(path.join(root, FINISH_RECORD), context);
  const saved = recordSeal(previous, context) === 'sealed' ? previous : null;
  const nw = options ? options.new ?? [] : saved?.newPaths ?? [];
  const { st, features, checks, declaration, runVersions, newRuns } = projectStatus(root, options, saved, context, { recheckAnalysis: options !== undefined });
  const problems = [];
  const reasons = [];
  const plan = readPlan(root);
  const ownership = assignments(root, plan);
  const notices = ownership.notices.map(gapText);
  reasons.push(...ownership.issues);
  problems.push(...ownership.issues.map(gapText));
  problems.push(...st.problems);
  notices.push(...st.inventory.notices);
  if (st.inventory.mode === 'required') reasons.push(...st.inventory.findings.filter(i => i.blocking !== false));
  if (!st.steps.survey.approved || st.steps.survey.changed.length) problems.push('the survey is not approved as it is now');
  if (!st.steps.design.approved || st.steps.design.changed.length) problems.push('the target design is not approved as it is now');
  const running = runningQuestionsFrom(root);
  const openRunning = running.questions.filter((q) => !q.example && isOpenQuestion(q));
  if (openRunning.length) problems.push(`${running.source === 'json' ? QUESTIONS_JSON : QUESTIONS} 「進行中の質問」 not answered yet: ${openRunning.map((q) => q.heading).slice(0, 12).join(', ')}; ask the person and write the answers`);
  for (const r of st.rows.filter((x) => !x.written)) problems.push(`${r.id}: in plan.md, but no scenarios are written`);
  if (!features.length) problems.push(`no feature files under ${FEATURES_DIR}/`);
  const rows = [];
  for (const f of features) {
    const c = checks.get(f.id);
    reasons.push(...c.reasons);
    for (const p of c.problems) problems.push(p);
    const nwRun = newRuns.get(f.id);
    const onNew = f.scenarios.filter((s) => !excludedOn(s, 'new'));
    const passed = c.passedNew;
    const { differences, requirements } = c.decisions;
    if (c.unapproved.length) {
      problems.push(`${f.id}: ${c.unapproved.length} difference(s) between the old and the new system：bdd.mjs decision list ${f.id} で確認し、意図した差だけを decision import で個別承認してください`);
      problems.push(...c.unapproved.map(differenceText));
    }
    const g = featureGaps(root, f, plan, { phase: 'new', newRun: nwRun, outcomes: c.outcomes }, context);
    for (const issue of g.issues) if (!reasons.includes(issue)) reasons.push(issue);
    for (const p of g.problems) if (!problems.includes(p)) problems.push(`gaps: ${p}`);
    const reached = g.entries.filter(e => e.reached).length;
    const manual = g.entries.filter(e => e.manual).length;
    const reach = g.entries.length ? `${reached}/${g.entries.length}${manual ? `（人が確認 ${manual}）` : ''}` : '対象なし';
    const verified = c.outcomes.total ? `${c.outcomes.verified}/${c.outcomes.total}` : '対象なし';
    rows.push({ f, reach, verified, run: nwRun?.run ?? null, passed, onNew: onNew.length, comparison: c.comparison, differences, requirements, open: Object.keys(nwRun?.open ?? {}) });
  }
  // One run for all: a feature built later must not have broken an earlier one.
  const runs = new Set(rows.filter(r => r.onNew).map(r => r.run));
  if (rows.length && (runs.size > 1 || runs.has(null))) problems.push('the features were last run on the new system in separate runs: run them all at once (bdd.mjs run new without --feature), so that a feature built later did not break an earlier one');
  let ddlResult = null;
  const schemaPaths = options ? { schemaOld: options.schemaOld, schemaNew: options.schemaNew } : saved?.schemaPaths ?? {};
  const requireSchema = /^[ \t]*(?:[-*]\s*)?SQL Server詳細比較[ \t]*[:：][ \t]*必要[ \t]*$/mi.test(
    (readFile(root, 'migration/survey/database.md') ?? '').replace(/<!--[\s\S]*?-->/g, ''));
  const hasDdl = DDL_FILE(root);
  if (hasDdl && !nw.length) problems.push('the old system has DDL (survey/database.md): pass --new with the new schema, so its names are checked once more');
  if ((hasDdl && nw.length) || requireSchema || schemaPaths.schemaOld !== undefined || schemaPaths.schemaNew !== undefined) {
    try { ddlResult = ddl(root, { new: hasDdl ? nw : [], ...schemaPaths, requireSchema }); }
    catch (error) { ddlResult = { code: 2, problems: [error.message] }; }
    if (ddlResult.code !== 0) problems.push(...ddlResult.problems.map(x => `ddl: ${x}`));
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
  const legacy = previous?.legacyAcceptedDifferences ?? (previous?.automaticDone === undefined ? previous?.acceptedDifferences : undefined);
  if (legacy && Object.keys(legacy).length) notices.push('旧形式の一括承認は履歴にのみ保持します。decision import で個別に承認してください');
  if (options?.['accept-differences']) notices.push('--accept-differences による一括承認は廃止しました。差は decision import で個別承認してください');
  const automaticDone = !problems.length;
  const manualPending = [...checks.values()].flatMap(c => c.manualPending);
  const failed = manualPending.filter(r => r.failed);
  problems.push(...failed.map(requirementText));
  notices.push(...manualPending.filter(r => !r.failed).map(requirementText));
  const ok = !problems.length;
  const builds = new Set([...checks.values()].map(c => c.buildId));
  const buildId = declaration ?? (builds.size === 1 ? [...builds][0] : null) ?? null;
  const version = sha(JSON.stringify([buildId, [...checks.values()].map(c => c.version), st.steps, st.inventory.scope, st.inventory.analysisLock, ddlResult?.schemaHash, running.questions]), 64);
  const prior = readJson(path.join(root, ACCEPTANCE), context);
  const validPrior = recordSeal(prior, context) === 'sealed' && prior.kind === 'spec-relay-acceptance';
  const accepted = Boolean(ok && !manualPending.length && validPrior && prior.version === version);
  let code = 'ready';
  if (failed.length) code = 'failed';
  else if (accepted) code = 'accepted';
  else if (validPrior && (prior.version !== version || manualPending.length)) code = 'stale';
  else if (!ok) code = 'blocked';
  else if (manualPending.length) code = 'pending';
  const acceptance = { code, label: labels[code] };
  const summary = { automaticDone, manualPending, accepted, acceptance, buildId };
  const acceptedDifferences = Object.fromEntries(rows.filter(r => r.differences.some(d => d.approved))
    .map(r => [r.f.id, r.differences.filter(d => d.approved).map(d => d.differenceId)]));
  // A failed finish must not erase the last successful required scope:
  // the scope-change notice compares against it next time.
  const lastRequiredScope = st.inventory.scope?.mode === 'required' && ok ? st.inventory.scope
    : saved?.lastRequiredScope ?? (saved?.ok && saved?.inventoryScope?.mode === 'required' ? saved.inventoryScope : undefined);
  const record = { kind: 'spec-relay-finish', inventoryScope: st.inventory.scope, previousInventoryScope: st.inventory.previousScope,
    ...(lastRequiredScope ? { lastRequiredScope } : {}),
    analysisLock: st.inventory.analysisLock, at: now(), ok, run: [...runs][0] ?? null, problems: [...new Set(problems)],
    ...summary, version, declaration, runVersions, newPaths: nw, schemaPaths, acceptedDifferences, legacyAcceptedDifferences: legacy };
  return { st, features, rows, ddlResult, signIns, reasons, notices, summary, record, context };
}

export function status(root) {
  const { st, summary, record } = evaluateProject(root);
  for (const row of st.rows) {
    if (!row.done || !(row.unapprovedDifferences || row.manualPending.length)) continue;
    row.next = row.manualPending.some(r => r.failed) ? labels.failed : row.unapprovedDifferences ? '新旧の差の判断待ち' : '手動確認・タグ別の判断の記録待ち';
  }
  // While features are still being written or run, nothing is wrong yet.
  if (summary.acceptance.code === 'blocked' && !(st.rows.length && st.rows.every(r => r.done))) summary.acceptance = { code: 'working', label: labels.working };
  const { acceptance } = summary;
  if (st.nextReason && !st.next?.startsWith('survey:') && st.next === st.nextReason.reason) st.next = `${acceptance.label}（${st.next}）`;
  if (st.next?.startsWith('finished:') || st.next?.startsWith('finish:') || acceptance.code === 'stale') {
    const finished = st.next?.startsWith('finished:') && record.ok;
    const detail = !record.ok ? record.problems[0] : finished ? FINISH_REPORT : 'bdd.mjs finish';
    st.next = `${finished ? 'finished' : 'finish'}: ${acceptance.label}（${detail}）`;
  }
  return { ...st, ...summary, finishProblems: record.problems };
}

export function accept(root, options = {}) {
  const { reviewer, reason, at = now() } = options;
  const project = evaluateProject(root, options);
  const { record } = project;
  const problems = [...record.problems, ...record.manualPending.filter(r => !r.failed).map(requirementText)];
  if (![reviewer, reason].every(v => typeof v === 'string' && v.trim()) || !validTime(at)) problems.push('--reviewer、--reason と正しい日時が必要です');
  if (problems.length) return { code: 1, problems };
  const { run, buildId, version, acceptedDifferences } = record;
  fs.mkdirSync(path.join(root, RUNS_DIR), { recursive: true });
  fs.writeFileSync(path.join(root, ACCEPTANCE), `${JSON.stringify(sealRecord({
    kind: 'spec-relay-acceptance', reviewer, reason, at, run, buildId, version, acceptedDifferences,
  }), null, 2)}\n`);
  const acceptance = { code: 'accepted', label: labels.accepted };
  Object.assign(record, { accepted: true, acceptance });
  return writeFinish(root, project);
}

export function finish(root, options = {}) {
  return writeFinish(root, evaluateProject(root, options));
}

function writeFinish(root, { st, features, rows, ddlResult, signIns, reasons, notices, record, context }) {
  const { ok, problems, acceptance } = record;
  const { deps } = context.outside;
  const tagged = (tag) => features.flatMap((f) => f.scenarios.filter((s) => s.tags.includes(tag)).map((s) => `- ${s.id} ${s.name}（${f.name}）`));
  const decided = (() => {
    const text = readFile(root, PLAN) ?? '';
    const m = text.match(/^##\s*決めたこと\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
    return m ? m[1].replace(/<!--[\s\S]*?-->/g, '').trim() : '';
  })();
  const md = [
    '# 移行の仕上げ',
    '',
    `${now().slice(0, 16).replace('T', ' ')}（UTC）・spec-relay ${kitVersion()}・${record.automaticDone ? '自動検査 **完了**' : '**まだ終わっていません**'}・**${acceptance.label}**・対象ビルド ${record.buildId ?? '未確認'}`,
    '',
    `元のシステム：${OLD_SYSTEM_JA[oldSystem(root)] ?? oldSystem(root)}${oldSystem(root) === 'none' ? '。**すべてのシナリオは、元のプログラムを読んで書き、業務の方のレビューだけで合意したものです。** 元のシステムで同じ動きをすることは確かめていません。' : ''}`,
    '',
    ...(ok ? [] : ['## 残っていること', '', ...problems.map((x) => `- ${x}`), '']),
    ...(notices.length ? ['## 要確認', '', ...notices.map(n => `- ${n}`), ''] : []),
    '## 機能ごとの結果',
    '',
    '新しいシステムで、合意したシナリオを動かした結果です。「違い」は、手順が確かめていない所（画面の流れ・書き込み・データ・外部への送信）で元と違った数です。',
    '',
    '「入口到達」は主担当の入口のうち元で到達した数です。「期待値の検証」は全結果ステップで確認した自動例の数です。元で実行しない自動例は新で数えます。',
    '',
    '| 機能 | 名前 | 新で通過（シナリオ） | 新旧比較（展開例） | 違い | 変更 | 手動 | 元で未確認 | 推定 | 入口到達（元） | 期待値の検証（自動例） |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const n = (tag) => r.f.scenarios.filter((s) => s.tags.includes(tag)).length;
      return `| ${r.f.id} | ${r.f.name} | ${r.onNew ? `${r.passed}/${r.onNew}` : '自動実行対象なし'} | ${comparisonText(r.comparison)} | ${r.differences.length} | ${n(TAG.change)} | ${n(TAG.manual)} | ${n(TAG.unverified)} | ${n(TAG.estimated)} | ${r.reach} | ${r.verified} |`;
    }),
    '',
    '## タグ別の判断記録',
    '',
    ...rows.flatMap(r => [...(r.onNew ? [] : [`- ${r.f.id} 自動実行対象なし`]), ...r.requirements.map(item => `- ${requirementText(item)}`)]),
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
    ...databaseReport(root, ddlResult),
    '',
    ...(rows.some(r => r.differences.length) ? ['## 新旧の違い（手順が見ていない所）', '',
      ...(Object.keys(record.acceptedDifferences).length ? ['承認済みの差は、人が意図したものと判断して認めました。'] : []),
      '未承認の差は compare で確認し、意図した差だけを decision import で個別承認してください。', '',
      ...rows.flatMap(r => r.differences.map(d => `- ${differenceText(d)}`)), ''] : []),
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
  fs.writeFileSync(path.join(root, FINISH_RECORD), `${JSON.stringify(sealRecord(record), null, 2)}\n`);
  const { automaticDone, manualPending, accepted, buildId } = record;
  return { code: ok ? 0 : 1, reasons, problems, notices, file, automaticDone, manualPending, accepted, acceptance, buildId };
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
export { runningQuestions, runningQuestionsFrom };
export const unanswered = (answer) => answer === null || /^(?:[（(]未回答[)）])?$/.test(answer.trim());

// The features plan.md lists: [{ order, id, name, context, entries, references }].
export function readPlan(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, PLAN), 'utf8'); } catch { return []; }
  return tableRows(text, /機能|features/i).map(([order, id, name, context, entries, references]) => ({
    order: Number(order) || null, id: String(id ?? '').replace(/`/g, '').trim().replace(/^@id:/, ''),
    name: name ?? '', context: context ?? '',
    entries: codes(entries).map(entryKey), references: codes(references).map(entryKey),
  })).filter(f => f.id);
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
const LOCATION = /`[^`]*[./\\][^`]*`|[A-Za-z][\w.-]*[\\/][\w./\\-]*\.[A-Za-z]|[\w-]+\.[A-Za-z][A-Za-z0-9]{0,11}:\d+|(?:^|[^\w.])\.?[\w-]*\.(?:php|inc|ctp|ya?ml|json|xml|config|ini|properties|conf|env[\w.]*|example|cs|vb|aspx|java|kt|py|rb|js|ts|go|sql|sh|ps1|toml)\b|\b(?:Dockerfile|Makefile|Jenkinsfile|Procfile|Vagrantfile|Gemfile)\b/;
// What was searched: a term or a path in backticks, a path, or that only a person can know.
const SEARCHED = /`[^`]+`|[A-Za-z][\w.-]*[\\/][\w./\\-]*|人にしか分からない/;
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
// 根拠 of a question may also name a survey file (.md), a feature file or a scenario by its id (ORD-001).
const ADVICE_LOCATION = new RegExp(`${LOCATION.source}|[\\w-]+\\.(?:md|feature)\\b|(?<![\\w-])[A-Za-z][\\w-]*-\\d{3}(?![\\w-])`);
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
  if (source.length) problems.push(`${where} whose ${json ? '"evidence"' : '「- **根拠**：」'} names no file or scenario (the survey file, the source path or the scenario id the recommendation comes from): ${name(source)}`);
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
export const runtimeUntouched = (root) => { const rows = runtimeRows(root); return Boolean(rows?.every((r) => !r.behaviour && !r.evidence && !r.searched)); };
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
const ANALYSIS_CONFIG = 'migration/analysis/config.json';
const STEP_FILES = {
  // The analysis mode and scope are part of what the survey approval covers
  // (not the project rules, not the raw results): relaxing required or
  // narrowing the scope afterwards asks for a fresh approval.
  survey: (root) => [PLAN, ...(() => { try { return fs.readdirSync(path.join(root, 'migration', 'survey')).filter((n) => n.endsWith('.md')).sort().map((n) => `migration/survey/${n}`); } catch { return []; } })(),
    ...(fs.existsSync(path.join(root, ANALYSIS_CONFIG)) ? [ANALYSIS_CONFIG] : [])],
  design: () => ['migration/design.md'],
};
// plan.md counts by its 機能 table only: decisions written below it later do not unsettle the approval.
const filesHash = (root, files) => Object.fromEntries(files.map((rel) => {
  if (rel === ANALYSIS_CONFIG) return [rel, analysisConfigDigest(root)];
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
export function approvalProblems(root, step, notices = []) {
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
      if (reservedName(key)) problems.push(`${PLAN}: Windows reserved name: ${f.id}`);
      if (ids.has(key)) problems.push(`${PLAN}: the id ${f.id} is there twice`);
      ids.set(key, f);
    }
    const ownership = assignments(root, plan);
    if (!ownership.inventory.length) problems.push('migration/survey/inventory.md lists no entry point');
    problems.push(...ownership.issues.map(gapText));
    notices.push(...ownership.notices.map(gapText));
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
export function approvalState(root, step, context) {
  const file = path.join(root, APPROVALS);
  if (!fs.existsSync(file)) return { approved: false, changed: [] };
  const all = readJson(file, context);
  const seal = recordSeal(all, context);
  if (seal === null || seal === 'broken') return { approved: false, changed: [], broken: true };
  const a = all[step];
  if (!a || typeof a !== 'object' || Array.isArray(a) || !a.files || typeof a.files !== 'object' || Array.isArray(a.files)) return { approved: false, changed: [] };
  const now = filesHash(root, STEP_FILES[step](root));
  // A file a later kit's setup added, still its template (runtime.md after 0.99.0), changes nothing that was approved.
  const added = (rel) => !(rel in a.files) && rel !== ANALYSIS_CONFIG && (rel === RUNTIME ? runtimeUntouched(root) : isKitTemplate(root, rel));
  return { approved: true, at: a.at, changed: lockChanges(a.files, now).filter((rel) => !added(rel)) };
}

export function approve(root, step, { out = console.log } = {}) {
  if (!Object.hasOwn(STEP_FILES, String(step))) return { code: 2, problems: ['approve survey or approve design'] };
  const notices = [];
  const problems = approvalProblems(root, step, notices);
  for (const n of notices) out(`Note: ${n}`);
  // Approving keeps the other step's approval from the same file, so a file
  // changed after the kit wrote it is put back first, never sealed as it is.
  const broken = recordState(root).problems.find((p) => p.startsWith(`${APPROVALS} `));
  if (broken) problems.push(broken);
  if (problems.length) return { code: 1, problems, notices };
  const all = readApprovals(root);
  // first: the kit that approved it first (an approval from before 0.99.0 recorded no kit), kept on every approval after.
  const prior = all[step];
  all[step] = { at: now(), kit: kitVersion(), first: prior ? prior.first ?? prior.kit ?? LEGACY : kitVersion(), files: filesHash(root, STEP_FILES[step](root)) };
  fs.mkdirSync(path.join(root, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(root, APPROVALS), `${JSON.stringify(sealRecord(all), null, 2)}\n`);
  out(`${step}: approved (${Object.keys(all[step].files).length} file(s)). A later change to them shows in bdd.mjs status; approve again after the person has read it.`);
  return { code: 0, notices };
}

// Takes an agreement back so that agreed scenarios can change: agreed.json is
// kept as agreed-<time>.json, and the feature goes back to the review.
export function reopen(root, id, { out = console.log } = {}) {
  const file = agreedFile(root, id);
  if (!fs.existsSync(file)) return { code: 1, problems: [`${id} is not agreed; nothing to reopen`] };
  const stamp = now().replace(/[^0-9]/g, '').slice(0, 14);
  let kept = path.join(path.dirname(file), `agreed-${stamp}.json`);
  for (let n = 1; fs.existsSync(kept); n++) kept = path.join(path.dirname(file), `agreed-${stamp}${n}.json`);
  fs.renameSync(file, kept);
  out(`${id}: the agreement is set aside (${posix(path.relative(root, kept))}). Change the scenarios, run them on the old system, and ask the reviewers again.`);
  return { code: 0 };
}

// Where each feature stands and what comes next.
function projectStatus(root, options, saved, context, { recheckAnalysis = false } = {}) {
  const { lib } = context;
  const { features, problems } = lib.problem ? { features: [], problems: [] } : context.parsed;
  if (lib.problem && fs.existsSync(path.join(root, BDD_DIR, 'package.json'))) problems.push(lib.problem);
  const globalLock = lib.problem ? null : testsLock(root, null, context);
  if (globalLock) problems.push(...globalLock.problems);
  const settings = configProblem(root);
  if (settings) problems.push(settings);
  // The records as they are on disk: one changed after the kit wrote it is a
  // problem here and everywhere it would decide; one from before seals is
  // named in `records.legacy` and accepted as it is.
  const { analysis, report: inventory } = inventoryReport(root, features, undefined, context, { recheck: recheckAnalysis });
  problems.push(...inventory.problems);
  // A broken analysis manifest blocks only a required analysis; warn reports
  // it as a notice through finish, off and no config ignore it.
  const records = recordState(root, null, analysis?.mode === 'required', context);
  problems.push(...records.problems);
  const plan = readPlan(root);
  const steps = Object.fromEntries(['survey', 'design'].map((step) => [step, approvalState(root, step, context)]));
  const checks = new Map();
  const newRuns = new Map(features.map(f => [f.id, readRun(root, 'new', f.id, context)]));
  const runVersions = sha(JSON.stringify([...newRuns].map(([id, r]) => [id, r?.run, r?.buildId])), 64);
  const declaration = options ? options.buildId : saved?.runVersions === runVersions ? saved.declaration : undefined;
  const row = (f, planned) => {
    const lock = f && globalLock ? testsLock(root, f, context) : null;
    if (!f) return { id: planned.id, name: planned.name, order: planned.order, written: false, next: 'write the scenarios' };
    const nw = newRuns.get(f.id);
    const input = featureInput(root, f, { lock, newRun: nw, context });
    const old = input.oldRun;
    const checked = checkInput(root, input, declaration, context);
    checks.set(f.id, checked);
    const { state, agreementValid: agreedNow, done, next, reasons, canAgree, canRunNew, findings, changedOpen } = checked;
    const agreed = input.agreed;
    const onOld = f.scenarios.filter((s) => !excludedOn(s, 'old'));
    const onNew = f.scenarios.filter((s) => !excludedOn(s, 'new'));
    const agreedExists = fs.existsSync(agreedFile(root, f.id));
    const agreedSeal = agreedExists ? recordSeal(agreed, context) : null;
    const agreedBroken = agreedExists && agreedSeal !== 'sealed' && agreedSeal !== 'legacy';
    const answered = f.scenarios.filter((s) => state[s.id].current.length).length;
    const oldIssue = executionProblem(old);
    const newIssue = executionProblem(nw);
    return {
      id: f.id, name: f.name, order: planned?.order ?? null, written: true, planned: Boolean(planned), scenarios: f.scenarios.length, comparison: checked.comparison, reasons, canAgree, agreementValid: agreedNow, canRunNew, automaticDone: done, findings,
      manualPending: checked.manualPending, unapprovedDifferences: checked.unapproved.length, noAutomatic: checked.noAutomatic, buildId: checked.buildId,
      old: oldIssue ?? `${checked.passedOld}/${onOld.length}`, answered: `${answered}/${f.scenarios.length}`,
      agreed: agreedNow ? 'yes' : agreedBroken ? 'seal broken' : agreed ? 'changed since' : 'no',
      new: checked.noAutomatic ? '自動実行対象なし' : newIssue ?? (changedOpen.length ? 'stale' : nw ? `${checked.passedNew}/${onNew.length}` : '-'), done, next,
    };
  };
  const plannedIds = new Set(plan.map(p => safeName(p.id).toLowerCase()));
  const rows = [
    ...plan.map((p) => row(context.featuresById.get(safeName(p.id).toLowerCase()), p)),
    ...features.filter((f) => !plannedIds.has(safeName(f.id).toLowerCase())).map((f) => row(f, null)),
  ];
  const fin = saved;
  const lastRequired = fin?.lastRequiredScope ?? (fin?.ok ? fin?.inventoryScope : null);
  if (lastRequired?.mode === 'required' && JSON.stringify(lastRequired) !== JSON.stringify(inventory.scope)) {
    inventory.notices.push('inventory: 前回の required の範囲が変更されました。変更理由を人が記録してください');
    inventory.previousScope = lastRequired;
  }
  let next = null;
  if (!steps.survey.approved) next = 'survey: fill in migration/survey/ and migration/plan.md, ask the person the questions of survey/hearing.md 「調査のあとの質問」 at once, then the person reviews them (bdd.mjs approve survey)';
  else if (steps.survey.changed.length) next = `survey: changed after the approval (${steps.survey.changed.join(', ')}); the person reads the change and approves again (bdd.mjs approve survey)`;
  else if (!steps.design.approved) next = 'target design: fill in migration/design.md (the old behaviour kept; what only the person decides in 「設計の質問」, asked at once), then the person reviews it (bdd.mjs approve design)';
  else if (steps.design.changed.length) next = 'target design: migration/design.md changed after the approval; the person reads the change and approves again (bdd.mjs approve design)';
  else if (rows.some((r) => !r.done)) next = rows.find((r) => !r.done).id;
  else if (rows.length) {
    next = fin?.ok && fin.runVersions === runVersions ? `finished: ${FINISH_REPORT}` : 'finish: bdd.mjs finish';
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
  // 完了報告が残っていても、現在の証拠に対する保留を優先する。
  const finishedBefore = fs.existsSync(path.join(root, FINISH_RECORD));
  const pendingRow = finishedBefore ? rows.find(r => r.reasons?.length) : rows.find(r => r.id === next);
  const pending = pendingRow?.reasons?.[0];
  if (pending && (finishedBefore || pendingRow.agreed === 'changed since' || pendingRow.agreed === 'seal broken')) next = pending.reason;
  else if (next?.startsWith('finished:') && analysis?.mode === 'required' && analysis.state !== 'current') next = 'inventory scan';
  else if (inventory.problems.length && /^finish(ed)?:/.test(next)) next = inventory.findings.find(i => i.blocking !== false)?.nextAction;
  else if (next?.startsWith('finished:') && inventory.mode !== 'off' && fin.analysisLock && fin.analysisLock !== inventory.analysisLock) next = 'bdd.mjs finish';
  else if (next?.startsWith('finished:') && (waiting.questions.length || problems.length)) next = waiting.questions.length ? 'answer questions' : 'check records';
  const st = { inventory, ...(analysis ? { analysis } : {}), oldSystem: oldSystem(root), steps, rows, problems, next, nextReason: pending, waiting, records: { sealed: records.sealed, legacy: records.legacy } };
  return { st, features, checks, declaration, runVersions, newRuns };
}

// Re-exported through a dynamic import to avoid a static cycle with bdd-cli.mjs.
export async function main(argv) {
  const { main: runCli } = await import('./bdd-cli.mjs');
  return runCli(argv);
}

// The command line (scripts/bdd-cli.mjs) is loaded only when run directly,
// so importing this file never pulls it in.
if (invokedDirectly(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error?.stack ?? String(error)); process.exitCode = 2; });
}
