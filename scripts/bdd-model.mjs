// The scenarios of a migration as the kit sees them: the Japanese Gherkin
// feature files under migration/features/, read with the Gherkin parser that
// playwright-bdd installs in tests/bdd/ (the kit itself installs nothing), and
// the records bdd.mjs keeps beside them:
//
//   migration/features/<context>/<feature>/*.feature   the agreed behaviour (one feature per folder)
//   migration/runs/<old|new>/<feature id>.json          the last run on each system, with evidence
//   migration/runs/<old|new>/<feature id>/*.jpg         its screenshots
//   migration/review/<feature id>/answers/*.json        the answers the reviewers sent back
//   migration/review/<feature id>/agreed.json           the scenarios as they were agreed
//
// Every such record carries a seal (`sealed`, below), so a record changed
// after the kit wrote it is named instead of trusted.
//
// A feature carries a tag @id:<ID>; each scenario its own @id:<ID>, unique in
// the whole migration. The hash of a scenario covers everything a reviewer
// reads: its name, its rule, its tags, and every step of every example as
// Gherkin compiles it (the background included), so any change to what the
// scenario says asks for a new answer.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { posix } from './util.mjs';

export const FEATURES_DIR = 'migration/features';
export const RUNS_DIR = 'migration/runs';
export const REVIEW_DIR = 'migration/review';
export const BDD_DIR = 'tests/bdd';

// Tags with a meaning for the kit. Any other tag is kept and shown as it is.
export const TAG = {
  change: '@変更', // the new system behaves differently on purpose: not run on the old system
  unverified: '@元で未確認', // could not be run on the old system: the reason is in notes.md
  manual: '@手動', // checked by a person (printouts and the like): not run on either system
  estimated: '@推定', // an outside system answers from a contract, not from a recording
};
const ID = /^@id:(.+)$/;
const MEANING = new Set([TAG.change, TAG.unverified, TAG.manual]);
export const sha = (text, size = 16) => crypto.createHash('sha256').update(text).digest('hex').slice(0, size);
export const shaBytes = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// --- the parser -------------------------------------------------------------------

// @cucumber/gherkin and @cucumber/messages from tests/bdd/node_modules, or
// { problem } when they are not installed there yet.
export function gherkinLib(root) {
  const bdd = path.join(root, BDD_DIR);
  if (!fs.existsSync(path.join(bdd, 'package.json'))) return { problem: `${BDD_DIR}/ is not there yet: run \`node <kit>/scripts/bdd.mjs init\` first` };
  try {
    const fromBdd = createRequire(path.join(bdd, 'package.json'));
    let req = fromBdd;
    try { req.resolve('@cucumber/gherkin'); } catch { req = createRequire(fromBdd.resolve('playwright-bdd')); }
    return { gherkin: req('@cucumber/gherkin'), messages: req('@cucumber/messages') };
  } catch {
    return { problem: `the scenario tools are not installed in ${BDD_DIR}/: run \`npm ci\` in that folder once` };
  }
}

// --- reading the features ---------------------------------------------------------

function featureFiles(dir) {
  const out = [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(path.join(d, e.name)); } else if (/\.feature$/i.test(e.name)) out.push(path.join(d, e.name));
    }
  };
  walk(dir);
  return out;
}

const stepKind = (type, previous) => (type === 'Context' || type === 'Action' || type === 'Outcome' ? type : previous ?? 'Context');
const stepsOf = (steps) => {
  let previous;
  return steps.map((s) => {
    previous = stepKind(s.keywordType, previous);
    return {
      kind: previous,
      keyword: s.keyword.trim(),
      text: s.text,
      line: s.location.line,
      table: s.dataTable ? s.dataTable.rows.map((r) => r.cells.map((c) => c.value)) : null,
      docString: s.docString ? s.docString.content : null,
    };
  });
};

// Reads every feature file: { features, problems }. A problem is something
// the kit cannot work with (no id, the same id twice, a file Gherkin cannot
// read); nothing is run or reviewed while there is one.
export function readFeatures(root, lib = gherkinLib(root)) {
  if (lib.problem) return { features: [], problems: [lib.problem] };
  const { Parser, AstBuilder, GherkinClassicTokenMatcher, compile } = lib.gherkin;
  const { IdGenerator } = lib.messages;
  const base = path.join(root, FEATURES_DIR);
  const problems = [];
  const features = [];
  const seen = new Map();
  // Ids name files (runs, answers), and Windows does not tell ORD-1 from ord-1.
  const claim = (id, where) => {
    const key = safeName(id).toLowerCase();
    if (seen.has(key)) problems.push(`${where}: the id @id:${id} is also used at ${seen.get(key)} (ids that differ only in upper and lower case or in \\/:*?"<>| count as the same); every feature and scenario needs its own`);
    else seen.set(key, where);
  };
  const folders = new Map();
  for (const file of featureFiles(base)) {
    const rel = posix(path.relative(root, file));
    const source = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    let doc;
    const newId = IdGenerator.incrementing();
    try { doc = new Parser(new AstBuilder(newId), new GherkinClassicTokenMatcher('ja')).parse(source); } catch (error) { problems.push(`${rel}: Gherkin cannot read it: ${String(error.message).split('\n')[0]}`); continue; }
    if (!doc.feature) { problems.push(`${rel}: no 機能 (Feature) in the file`); continue; }
    const pickles = compile(doc, rel, newId);
    const f = doc.feature;
    const featureId = f.tags.map((t) => t.name.match(ID)?.[1]).find(Boolean);
    const where = `${rel}:${f.location.line}`;
    if (!featureId) { problems.push(`${where}: the feature has no @id: tag (write @id:<ID> on the line above 機能)`); continue; }
    claim(featureId, where);
    const folder = posix(path.relative(base, path.dirname(file)));
    if (folders.has(folder)) problems.push(`${rel}: ${FEATURES_DIR}/${folder}/ already holds ${folders.get(folder)}; keep one feature file per folder`);
    folders.set(folder, rel);
    const comments = doc.comments.map((c) => ({ line: c.location.line, text: c.text.trim().replace(/^#\s?/, '') })).filter((c) => !/^language\s*:/.test(c.text));
    const exampleRows = new Map();
    const featureBackground = f.children.find((c) => c.background)?.background ?? null;
    const scenarios = [];
    const rules = [];
    const featureTags = f.tags.map((t) => t.name).filter((t) => !ID.test(t));
    const addScenario = (sc, rule, ruleBackground) => {
      const own = sc.tags.map((t) => t.name);
      // Gherkin passes the tags of the feature and the rule on to each scenario
      // (playwright-bdd filters with them), so they count as the scenario's.
      const inherited = [...featureTags, ...(rule?.tags ?? []).map((t) => t.name).filter((t) => !ID.test(t))];
      const id = own.map((t) => t.match(ID)?.[1]).find(Boolean);
      const at = `${rel}:${sc.location.line}`;
      if (!id) { problems.push(`${at}: the scenario 「${sc.name}」 has no @id: tag`); return null; }
      claim(id, at);
      if (!sc.steps.length) problems.push(`${at}: the scenario 「${sc.name}」 has no steps`);
      const examples = sc.examples.map((ex, index) => {
        const header = ex.tableHeader?.cells.map((c) => c.value) ?? [];
        if (new Set(header).size !== header.length) problems.push(`${rel}:${ex.tableHeader.location.line}: 例の列名が重複しています`);
        const rows = ex.tableBody.map((r) => {
          const row = { line: r.location.line, values: r.cells.map((c) => c.value) };
          exampleRows.set(r.id, { index, row });
          return row;
        });
        return { name: ex.name, header, rows };
      });
      if (sc.examples.length && !examples.some((ex) => ex.rows.length)) problems.push(`${at}: the scenario outline 「${sc.name}」 has no example rows`);
      for (const ex of sc.examples) for (const t of ex.tags) if (MEANING.has(t.name)) problems.push(`${rel}:${t.location.line}: ${t.name} on 例 (Examples) is not supported: write it on the scenario, or make the rows that differ a scenario of their own`);
      const first = own.length ? sc.tags[0].location.line : sc.location.line;
      const scenario = {
        id,
        name: sc.name,
        description: (sc.description || '').trim(),
        line: sc.location.line,
        tags: [...new Set([...inherited, ...own.filter((t) => !ID.test(t))])],
        ruleDescription: (rule?.description || '').trim(),
        rule: rule?.name ?? null,
        outline: sc.examples.length > 0,
        steps: stepsOf(sc.steps),
        background: [...(featureBackground ? stepsOf(featureBackground.steps) : []), ...(ruleBackground ? stepsOf(ruleBackground.steps) : [])],
        examples,
        // Comments right above the scenario, such as `# 元: src/Order.cs:120`.
        notes: comments.filter((c) => c.line < first && c.line >= first - 3).map((c) => c.text),
        astId: sc.id,
        pickles: [],
      };
      scenarios.push(scenario);
      return scenario;
    };
    for (const child of f.children) {
      if (child.scenario) {
        const s = addScenario(child.scenario, null, null);
        if (s) { let top = rules.find((r) => r.name === null); if (!top) { top = { name: null, description: '', scenarios: [] }; rules.unshift(top); } top.scenarios.push(s); }
      } else if (child.rule) {
        const rb = child.rule.children.find((c) => c.background)?.background ?? null;
        if (child.rule.tags.some((t) => ID.test(t.name))) problems.push(`${rel}:${child.rule.location.line}: an @id: tag on a ルール (Rule); ids go on the feature and on scenarios`);
        const r = { name: child.rule.name, description: (child.rule.description || '').trim(), scenarios: [] };
        for (const rc of child.rule.children) if (rc.scenario) { const s = addScenario(rc.scenario, child.rule, rb); if (s) r.scenarios.push(s); }
        rules.push(r);
      }
    }
    const byAst = new Map(scenarios.map((s) => [s.astId, s]));
    const occurrences = new Map();
    for (const p of pickles) {
      const s = byAst.get(p.astNodeIds[0]);
      if (!s) continue;
      const example = exampleRows.get(p.astNodeIds[1]);
      const table = example && s.examples[example.index];
      const columns = table ? table.header.map((h, i) => [h, example.row.values[i]]) : null;
      const pickle = {
        line: example?.row.line ?? s.line,
        values: columns ? Object.fromEntries(columns) : null,
        exampleTableIndex: example?.index ?? null,
        exampleTableName: table?.name ?? null,
        steps: p.steps.map((st) => ({
          type: st.type ?? null,
          text: st.text,
          table: st.argument?.dataTable ? st.argument.dataTable.rows.map((r) => r.cells.map((c) => c.value)) : null,
          docString: st.argument?.docString ? st.argument.docString.content : null,
        })),
      };
      const content = JSON.stringify([featureId, s.id, pickle.exampleTableIndex, pickle.exampleTableName, columns, pickle.steps]);
      const occurrence = (occurrences.get(content) ?? 0) + 1;
      occurrences.set(content, occurrence);
      pickle.exampleKey = sha(JSON.stringify([content, occurrence]), 64);
      if (example) example.row.exampleKey = pickle.exampleKey;
      s.pickles.push(pickle);
    }
    for (const s of scenarios) {
      // Everything the reviewers read about the scenario: its name, text, rule,
      // the rule's explanation, tags (also the feature's and rule's), the names
      // of its example tables, and every step as it runs, background and rows included.
      s.hash = sha(JSON.stringify({ name: s.name, description: s.description, rule: s.rule, ruleDescription: s.ruleDescription, tags: [...s.tags].sort(), examples: s.examples.map((ex) => ex.name), pickles: s.pickles.map((p) => p.steps) }));
      s.text = scenarioText(s);
      delete s.astId;
    }
    if (!scenarios.length) problems.push(`${where}: the feature 「${f.name}」 has no scenario`);
    const context = folder.split('/')[0] || '';
    features.push({
      id: featureId,
      name: f.name,
      description: (f.description || '').trim(),
      file: rel,
      sourceHash: sha(source, 64),
      folder: `${FEATURES_DIR}/${folder}`,
      context,
      tags: f.tags.map((t) => t.name).filter((t) => !ID.test(t)),
      rules,
      scenarios,
    });
  }
  return { features, problems };
}

// The scenario as lines of text, for showing what changed since an answer.
export function scenarioText(s) {
  const lines = [];
  if (s.rule) lines.push(`ルール: ${s.rule}`);
  if (s.ruleDescription) lines.push(...s.ruleDescription.split('\n').map((l) => `  ${l.trim()}`));
  lines.push(`シナリオ: ${s.name}`);
  if (s.description) lines.push(...s.description.split('\n').map((l) => `  ${l.trim()}`));
  if (s.tags.length) lines.push(`タグ: ${s.tags.join(' ')}`);
  for (const st of s.steps) {
    lines.push(`${st.keyword} ${st.text}`);
    if (st.table) for (const r of st.table) lines.push(`  | ${r.join(' | ')} |`);
    if (st.docString !== null) lines.push(...st.docString.split('\n').map((l) => `  ${l}`));
  }
  for (const ex of s.examples) {
    lines.push(`例: ${ex.name}`.trim());
    lines.push(`  | ${ex.header.join(' | ')} |`);
    for (const r of ex.rows) lines.push(`  | ${r.values.join(' | ')} |`);
  }
  return lines;
}

// 例が通っていても、後処理を含む実行全体の終了を別に確認する。
export function executionProblem(run) {
  if (!run) return null;
  const e = run.execution;
  if (e?.status === 'passed' || e?.status === 'not-required') return null;
  const why = !e || e.status === 'running' ? '全体終了未確認'
    : `実行失敗（${e.stage ?? '検査'}、${e.reason}${e.launchError ? `、${e.launchError}` : ''}）`;
  return `${run.feature} (${run.side})：${why}。bdd.mjs run ${run.side} で再実行してください`;
}

// Whether a scenario runs on a side, or the tag that keeps it off.
export function excludedOn(scenario, side) {
  if (scenario.tags.includes(TAG.manual)) return TAG.manual;
  if (side === 'old' && scenario.tags.includes(TAG.change)) return TAG.change;
  if (side === 'old' && scenario.tags.includes(TAG.unverified)) return TAG.unverified;
  return null;
}
export const tagFilter = (side) => (side === 'old' ? `not ${TAG.manual} and not ${TAG.change} and not ${TAG.unverified}` : `not ${TAG.manual}`);

// --- the tests the scenarios run with ---------------------------------------------

// Everything in tests/bdd/ that decides whether a scenario passes: the steps,
// the shared support, the old adapter, the configuration, the locked
// dependencies, the test data. Not node_modules or what a run writes, and not
// the two files the new system's implementer writes: adapters/new.mjs and
// paths.json. { hash, files: { path: hash } }.
const LOCK_SKIP_DIRS = new Set(['node_modules', '.features-gen', 'test-results', '.git']);
const LOCK_OPEN = new Set(['adapters/new.mjs', 'paths.json']);
function asksSide(code) {
  if (/\bSPEC_RELAY_SIDE\b/.test(code) || /import\s*\{[^}]*\bside\b[^}]*\}\s*from/.test(code)) return true;
  const ns = code.match(/import\s*\*\s*as\s+(\w+)\s+from\s*['"][^'"]*support\.mjs['"]/);
  return Boolean(ns && new RegExp(`\\b${ns[1]}\\.side\\b`).test(code));
}

// An adapter that sets the outside systems' replies could answer differently
// for one system only.
function usesOutside(code) {
  if (/\bSPEC_RELAY_OUTSIDE\b/.test(code) || /import\s*\{[^}]*\boutside\b[^}]*\}\s*from/.test(code)) return true;
  const ns = code.match(/import\s*\*\s*as\s+(\w+)\s+from\s*['"][^'"]*support\.mjs['"]/);
  return Boolean(ns && new RegExp(`\\b${ns[1]}\\.outside\\b`).test(code));
}

// The id of a feature file: the @id: among the tags above its 機能 line
// (comments and blank lines may come first). Read without the parser, so the
// hook and the lock can use it on a file that is half written.
export function featureFileId(text) {
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    if (!t.startsWith('@')) return null;
    const m = t.match(/(?:^|\s)@id:(\S+)/);
    if (m) return m[1];
  }
  return null;
}

// Every feature file under migration/features/: [{ id, dir }] (dir relative to the repository).
export function featureDirs(root) {
  const found = [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.feature$/i.test(e.name)) {
        let text = '';
        try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
        const id = featureFileId(text);
        if (id) found.push({ id, dir: posix(path.relative(root, d)) });
      }
    }
  };
  walk(path.join(root, FEATURES_DIR));
  return found;
}

// The feature a file under tests/bdd/ belongs to: steps/<ID>.mjs and
// everything under steps/<ID>/ are that feature's own steps, and
// stubs/<name>/<ID>.json, <ID>.recorded.json and stubs/<name>/<ID>/ its own
// replies of the outside systems; every other file is shared by all features.
export function stepOwner(rel, ids) {
  const m = String(rel).match(/^steps\/([^/]+?)(?:\/.+|\.[^./]+)$/)
    ?? String(rel).match(/^stubs\/[^/]+\/([^/]+?)(?:\/.+|\.recorded\.json|\.json)$/i);
  if (!m) return null;
  const name = m[1].toLowerCase();
  return ids.find((id) => safeName(id).toLowerCase() === name) ?? null;
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// problems: what makes the lock untrustworthy: a link (its target is not
// hashed), a step that asks which system it runs on.
// With a feature (its id), the lock leaves out the step files other features
// own, so writing the next feature's steps does not unsettle one already run,
// reviewed or agreed; without one it covers all of tests/bdd/.
export function testsLock(root, feature = null) {
  const dir = path.join(root, BDD_DIR);
  const files = {};
  const problems = [];
  const id = feature && typeof feature === 'object' ? feature.id : feature;
  const ids = id ? featureDirs(root).map((f) => f.id) : [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort(byName)) {
      const full = path.join(d, e.name);
      const rel = posix(path.relative(dir, full));
      if (LOCK_SKIP_DIRS.has(e.name)) continue;
      if (id) {
        const owner = stepOwner(e.isDirectory() ? `${rel}/x` : rel, ids);
        if (owner && safeName(owner).toLowerCase() !== safeName(id).toLowerCase()) continue;
      }
      if (e.isSymbolicLink()) { problems.push(`${BDD_DIR}/${rel} is a link (or a junction): the kit cannot lock what it points to; put the file itself there`); continue; }
      if (e.isDirectory()) walk(full);
      else if (/^adapters\/.+\.(m|c)?[jt]s$/.test(rel) && e.isFile() && usesOutside(fs.readFileSync(full, 'utf8'))) {
        problems.push(`${BDD_DIR}/${rel} uses outside (or SPEC_RELAY_OUTSIDE): an adapter must not set what the outside systems answer; replies go in tests/bdd/stubs/ or in a step`);
      }
      if (!e.isDirectory() && !LOCK_OPEN.has(rel) && e.isFile()) {
        const bytes = fs.readFileSync(full);
        // Line endings do not change what a test checks (git on Windows may turn LF into CRLF).
        files[rel] = sha(bytes.toString('latin1').replace(/\r\n/g, '\n'));
        // The same steps judge both systems: a step that branches on the side would not.
        if (/^steps\//.test(rel) && /\.(m|c)?[jt]s$/.test(rel) && asksSide(bytes.toString('utf8'))) {
          problems.push(`${BDD_DIR}/${rel} uses \`side\` or SPEC_RELAY_SIDE: a step must do the same on both systems; put what differs in adapters/old.mjs and adapters/new.mjs`);
        }
      }
    }
  };
  walk(dir);
  return { hash: sha(JSON.stringify(files)), files, problems };
}

// The two files the new system's implementer writes, which the lock leaves
// out: { path: hash }. A person reads them before a feature is done, since a
// translation there can also make a step pass that should not.
export function openFiles(root) {
  const out = {};
  for (const rel of LOCK_OPEN) {
    try { out[rel] = sha(fs.readFileSync(path.join(root, BDD_DIR, rel)).toString('latin1').replace(/\r\n/g, '\n')); } catch { /* not written yet */ }
  }
  return out;
}
export const lockChanges = (before = {}, after = {}) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]).sort();

// --- records ------------------------------------------------------------------------

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
export const runFile = (root, side, id) => path.join(root, RUNS_DIR, side, `${safeName(id)}.json`);
export const runImages = (root, side, id) => path.join(root, RUNS_DIR, side, safeName(id));
export const readRun = (root, side, id) => readJson(runFile(root, side, id));
export const reviewDir = (root, id) => path.join(root, REVIEW_DIR, safeName(id));
export const agreedFile = (root, id) => path.join(reviewDir(root, id), 'agreed.json');
export const readAgreed = (root, id) => readJson(agreedFile(root, id));
// The tests/bdd/ files a review page's evidence came from (written with the page).
export const pageLockFile = (root, id, lock) => path.join(reviewDir(root, id), 'pages', `${safeName(String(lock))}.json`);
// A name that is safe as one file or folder name on Windows too.
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows forbids ASCII control characters in file names.
export const safeName = (text) => String(text).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || '_';

// Every answer file of a feature, oldest first.
export function readAnswers(root, id) {
  const dir = path.join(reviewDir(root, id), 'answers');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => readJson(path.join(dir, n))).filter((a) => a && a.kind === ANSWERS_KIND && a.feature === id)
    .sort((a, b) => String(a.exportedAt).localeCompare(String(b.exportedAt)));
}
export const ANSWERS_KIND = 'spec-relay-review-answers';
export const CHOICES = { keep: 'このままでよい', change: '変えたい', unused: '使っていない', unsure: '分からない' };

// --- seals on the records -------------------------------------------------------------
//
// The hook (scripts/hook.mjs) refuses the writes it can recognise, but a shell
// command can write a file in ways no pattern reads. So every record the kit
// writes (approvals, runs, answers, agreements, the page locks, finish) carries
// a seal: the SHA-256 of the record without the seal itself, in a `sealed`
// field. A record edited afterwards no longer matches its seal, and the
// commands that decide on it (status, check, agree, run new, review, finish)
// say so instead of trusting it. A run record also names the hash of each
// screenshot it kept (`images`), so the evidence is covered too.
//
// This is tamper-evidence, not a boundary: the seal is computed from the record
// alone, so someone who rewrites a record and recomputes its seal (the code is
// here to read) is not caught, and deleting the seal makes a record look like
// one from before seals existed. Records from before seals have no `sealed`
// field and are accepted as they are (status names them), so a migration that
// was approved with an older kit keeps working; the next command that writes a
// record seals what it writes. The anchor that does catch a recomputed seal is
// outside the record: the records committed to git, whose history shows the
// change. docs/SAFEGUARDS.md says this where the person reads it.

export const sealRecord = (record) => {
  const { sealed, ...rest } = record;
  return { ...rest, sealed: sha(JSON.stringify(rest), 64) };
};
// 'sealed', 'legacy' (written before seals), 'broken' (changed since), or null.
export function recordSeal(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (!('sealed' in record)) return 'legacy';
  const { sealed, ...rest } = record;
  return typeof sealed === 'string' && sealed === sha(JSON.stringify(rest), 64) ? 'sealed' : 'broken';
}
// The problem for one broken or non-object record, or null. `label` names it as
// the person would find it (a path, or whose answers they are).
export const recordProblem = (label, record) => {
  if (record === null || record === undefined) return null;
  const seal = recordSeal(record);
  if (seal === 'broken') return `${label} was changed after the kit wrote it (its seal does not match): records are written only by bdd.mjs, so put it back as it was (git) or make it again with the command that wrote it; do not edit it by hand`;
  if (seal === null) return `${label} is not a record the kit wrote: put it back as it was (git) or make it again with the command that wrote it`;
  return null;
};

const jsonFiles = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name).sort(); } catch { return []; }
};
const folders = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return []; }
};

// Every record on disk: { problems, legacy: [paths], sealed: count }. With a
// feature id, only that feature's records (its runs, answers, agreements and
// page locks, and the screenshots its runs kept); without one, also
// approvals.json and runs/finish.json. A record file that is not JSON any more
// is a problem too: it was changed after the kit wrote it, or never was one.
export function recordState(root, featureId = null) {
  const problems = [];
  const legacy = [];
  let sealed = 0;
  const checkFile = (rel) => {
    const file = path.join(root, rel);
    let record;
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
      problems.push(`${rel} is not the JSON the kit wrote (it cannot be read): records are written only by bdd.mjs, so put it back as it was (git) or make it again with the command that wrote it`);
      return null;
    }
    const state = recordSeal(record);
    if (state === 'sealed') sealed += 1;
    else if (state === 'legacy') legacy.push(rel);
    else problems.push(recordProblem(rel, record) ?? `${rel} is not a record the kit wrote: put it back as it was (git) or make it again with the command that wrote it`);
    return record;
  };
  const mine = (name) => featureId === null || name.toLowerCase() === safeName(featureId).toLowerCase();
  if (featureId === null && fs.existsSync(path.join(root, 'migration', 'approvals.json'))) checkFile('migration/approvals.json');
  for (const side of ['old', 'new']) {
    for (const name of jsonFiles(path.join(root, RUNS_DIR, side))) {
      if (!mine(name.replace(/\.json$/, ''))) continue;
      const record = checkFile(`${RUNS_DIR}/${side}/${name}`);
      // The screenshots the run kept, by the hash it recorded for each.
      if (record?.images && typeof record.images === 'object') {
        for (const [image, hash] of Object.entries(record.images)) {
          const rel = `${RUNS_DIR}/${side}/${name.replace(/\.json$/, '')}/${path.basename(image)}`;
          let bytes = null;
          try { bytes = fs.readFileSync(path.join(root, rel)); } catch { /* named below */ }
          if (bytes === null) problems.push(`${rel} is missing: the run record ${RUNS_DIR}/${side}/${name} kept it as evidence; put it back (git) or run the scenarios again`);
          else if (shaBytes(bytes) !== hash) problems.push(`${rel} was changed after the run kept it (its hash does not match ${RUNS_DIR}/${side}/${name}): put it back as it was (git) or run the scenarios again`);
        }
      }
    }
  }
  if (featureId === null && fs.existsSync(path.join(root, RUNS_DIR, 'finish.json'))) checkFile(`${RUNS_DIR}/finish.json`);
  for (const dir of folders(path.join(root, REVIEW_DIR))) {
    if (!mine(dir)) continue;
    for (const name of jsonFiles(path.join(root, REVIEW_DIR, dir))) {
      if (/^agreed(-\d+)?\.json$/.test(name)) checkFile(`${REVIEW_DIR}/${dir}/${name}`);
    }
    for (const name of jsonFiles(path.join(root, REVIEW_DIR, dir, 'answers'))) checkFile(`${REVIEW_DIR}/${dir}/answers/${name}`);
    for (const name of jsonFiles(path.join(root, REVIEW_DIR, dir, 'pages'))) checkFile(`${REVIEW_DIR}/${dir}/pages/${name}`);
  }
  return { problems, legacy, sealed };
}

// For each scenario of a feature, the latest answer of each reviewer to the
// scenario as it is now (the same hash), and whether anyone answered an
// earlier version: { [id]: { current: [{ reviewer, choice, comment, at }], earlier: { text, at } | null } }.
export function answerState(feature, answers) {
  const out = {};
  for (const s of feature.scenarios) out[s.id] = { current: [], earlier: null };
  const latest = new Map();
  for (const file of answers) {
    for (const a of file.answers ?? []) {
      const entry = out[a.id];
      if (!entry) continue;
      const s = feature.scenarios.find((x) => x.id === a.id);
      if (a.hash === s.hash) latest.set(`${a.id}\u0000${file.reviewer}`, { reviewer: file.reviewer, choice: a.choice, comment: a.comment ?? '', at: file.exportedAt, lock: file.lock ?? null });
      else if (Array.isArray(a.text)) entry.earlier = { text: a.text, at: file.exportedAt };
    }
  }
  for (const [key, value] of latest) out[key.split('\u0000')[0]].current.push(value);
  return out;
}

// The tests (lock hashes) of the pages whose answers count now; null for an
// answer file without one.
export const reviewedLocks = (state) => [...new Set(Object.values(state).flatMap((s) => s.current.map((a) => a.lock ?? null)))];

// What still stands between a feature and its agreement: a list of problems,
// empty when it can be agreed. Every scenario needs at least one answer
// "このままでよい" to its current text and no other answer to it; a scenario
// that runs on the old system must have passed there as it is now.
export function agreementProblems(root, feature, { answers = readAnswers(root, feature.id), oldRun = readRun(root, 'old', feature.id), lock = testsLock(root, feature), acceptTestChanges = false } = {}) {
  const problems = [...lock.problems];
  // The answers and the old run are records: one changed after the kit wrote
  // it (its seal no longer matches) decides nothing.
  for (const file of answers) {
    const problem = recordProblem(`the answers of ${file.reviewer} for ${feature.id} (${REVIEW_DIR}/${safeName(feature.id)}/answers/)`, file);
    if (problem) problems.push(problem);
  }
  const runProblem = recordProblem(`${RUNS_DIR}/old/${safeName(feature.id)}.json`, oldRun);
  if (runProblem) problems.push(runProblem);
  const issue = executionProblem(oldRun);
  if (issue) problems.push(issue);
  const state = answerState(feature, answers);
  // The reviewers judged what the old system showed with the tests of their
  // page. Tests changed since then (a step that checks less passes the old
  // system just as well) need the page made again, or a person who read the change.
  const stale = reviewedLocks(state).filter((l) => l !== lock.hash);
  if (stale.length && !acceptTestChanges) problems.push(`${feature.id}: tests/bdd/ changed after the review page the answers came from was made. Make the page again (bdd.mjs review) and ask again, or, when a person has read the change and it checks no less, agree with --tests-changed-after-review (it is recorded)`);
  for (const s of feature.scenarios) {
    const { current } = state[s.id];
    const label = `${s.id} 「${s.name}」`;
    const others = current.filter((a) => a.choice !== 'keep');
    if (others.length) for (const a of others) problems.push(`${label}: ${a.reviewer} answered 「${CHOICES[a.choice] ?? a.choice}」${a.comment ? `: ${a.comment}` : ''} (change the scenario and ask again, or delete it)`);
    else if (!current.length) problems.push(`${label}: no reviewer has answered it as it is now`);
    if (!excludedOn(s, 'old')) {
      const r = oldRun?.scenarios?.[s.id];
      if (!r || r.hash !== s.hash) problems.push(`${label}: not run on the old system as it is now (run \`bdd.mjs run old\`)`);
      else if (r.status !== 'passed') problems.push(`${label}: failed on the old system`);
    }
  }
  return problems;
}
