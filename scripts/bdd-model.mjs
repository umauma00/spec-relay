// The scenarios of a migration as the kit sees them: the Japanese Gherkin
// feature files under migration/features/, read with the Gherkin parser that
// playwright-bdd installs in tests/bdd/ (the kit itself installs nothing), and
// the records bdd.mjs keeps beside them:
//
//   migration/features/<context>/<feature>/*.feature   the agreed behaviour (one feature per folder)
//   migration/runs/<old|new>/<feature id>.json          the last run on each system, with evidence
//   migration/runs/<old|new>/<feature id>/*.jpg         its screenshots
//   migration/review/<feature id>/answers/*.json        the answers the reviewers sent back
//   migration/review/<feature id>/resolutions.json     feature decision history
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
import { indexTests, summarizeRecords } from './bdd-context.mjs';
import { readOutside, STUBS_FILE } from './outside.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { validDecision, validTime } from './bdd-decisions.mjs';
import { posix } from './util.mjs';
import { CHOICES, TAG, answerState, excludedOn, executionProblem, lockChanges, reviewedLocks, evaluateFeature } from './bdd-state.mjs';
import { runningQuestionsFrom } from './questions.mjs';
export { CHOICES, TAG, answerState, excludedOn, executionProblem, lockChanges, reviewedLocks };

export const FEATURES_DIR = 'migration/features';
export const RUNS_DIR = 'migration/runs';
export const REVIEW_DIR = 'migration/review';
export const BDD_DIR = 'tests/bdd';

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

// The columns of a scenario's example tables that none of its steps uses, with
// their values: [[table number, header, [values]]].
function unusedColumns(s) {
  const used = s.steps.flatMap((st) => [st.text, st.docString ?? '', ...(st.table ?? []).flat()]).join('\n');
  return s.examples.flatMap((ex, n) => ex.header.flatMap((h, i) => (used.includes(`<${h}>`) ? [] : [[n, h, ex.rows.map((r) => r.values[i])]])));
}

// The places in the old code the comments of a scenario name: 「# 元: old/a.php:5」
// above its first line (or among its tags), with indented comment lines going on.
// A scenario someone commented out ends the block at its title or id: its 「元」 is not this one's.
const OFF = /^\s*#\s*(?:@id:|(?:機能|フィーチャ|背景|ルール|シナリオ|シナリオアウトライン|(?:シナリオ)?テンプレ(?:ート)?)\s*[:：])/;
function sourcesAbove(lines, line) {
  let top = line - 1;
  while (top > 0 && /^\s*(?:[#@]|$)/.test(lines[top - 1]) && !OFF.test(lines[top - 1])) top--;
  const found = [];
  let open = false;
  for (const text of lines.slice(top, line - 1)) {
    const m = text.match(/^\s*#\s*元\s*[:：]\s*(\S.*)$/);
    const more = open && text.match(/^\s*#(?:\s{2,}|　)\s*(\S.*)$/);
    if (m) found.push(m[1].trim());
    else if (more) found[found.length - 1] += `、${more[1].trim()}`;
    open = Boolean(m || more);
  }
  return found;
}

// Reads every feature file: { features, problems }. A problem is something
// the kit cannot work with (no id, the same id twice, a file Gherkin cannot
// read); nothing is run or reviewed while there is one.
export function readFeatures(root, lib = gherkinLib(root), headerIds) {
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
    if (reservedName(key)) problems.push(`${where}: Windows reserved name: ${id}`);
    if (seen.has(key)) problems.push(`${where}: the id @id:${id} is also used at ${seen.get(key)} (ids that differ only in upper and lower case or in \\/:*?"<>| count as the same); every feature and scenario needs its own`);
    else seen.set(key, where);
  };
  const folders = new Map();
  for (const file of featureFiles(base)) {
    const rel = posix(path.relative(root, file));
    const source = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    headerIds?.set(file, featureFileId(source));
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
    const lines = source.split(/\r?\n/);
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
        // Every 「元:」 line of the comment block above it, however long (inventory/references.mjs).
        sources: sourcesAbove(lines, sc.location.line),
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
      // A column of an example table that no step uses is on the review page too,
      // but not in the steps: it counts on its own (only then, so that the hash
      // of every other scenario stays what it was).
      const unused = unusedColumns(s);
      s.hash = sha(JSON.stringify({ name: s.name, description: s.description, rule: s.rule, ruleDescription: s.ruleDescription, tags: [...s.tags].sort(), examples: s.examples.map((ex) => ex.name), pickles: s.pickles.map((p) => p.steps), ...(unused.length ? { unused } : {}) }));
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

export const tagFilter = (side) => (side === 'old' ? `not ${TAG.manual} and not ${TAG.change} and not ${TAG.unverified}` : `not ${TAG.manual}`);

// --- the tests the scenarios run with ---------------------------------------------

// Everything in tests/bdd/ that decides whether a scenario passes: the steps,
// the shared support, the old adapter, the configuration, the locked
// dependencies, the test data. Not node_modules or what a run writes, and not
// what the new system's implementer writes: adapters/new.mjs, adapters/new/
// and paths.json. { hash, files: { path: hash } }.
const LOCK_SKIP_DIRS = new Set(['node_modules', '.features-gen', 'test-results', '.git']);
const LOCK_OPEN = new Set(['adapters/new.mjs', 'paths.json']);
const isOpen = (rel) => LOCK_OPEN.has(rel) || rel.startsWith('adapters/new/');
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
export function featureDirs(root, headerIds) {
  const found = [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.feature$/i.test(e.name)) {
        let id = headerIds?.get(full);
        if (id === undefined) {
          try { id = featureFileId(fs.readFileSync(full, 'utf8')); } catch { continue; }
        }
        if (id) found.push({ id, dir: posix(path.relative(root, d)) });
      }
    }
  };
  walk(path.join(root, FEATURES_DIR));
  return found;
}

// The feature a file under tests/bdd/ belongs to: steps/<ID>.mjs and
// everything under steps/<ID>/ are that feature's own steps,
// adapters/<old|new>/<ID>.mjs and adapters/<old|new>/<ID>/ its own part of the adapters, and
// stubs/<name>/<ID>.json, <ID>.recorded.json and stubs/<name>/<ID>/ its own
// replies of the outside systems; every other file is shared by all features.
export function stepOwner(rel, ids) {
  const m = String(rel).match(/^(?:steps|adapters\/(?:old|new))\/([^/]+?)(?:\/.+|\.[^./]+)$/)
    ?? String(rel).match(/^stubs\/[^/]+\/([^/]+?)(?:\/.+|\.recorded\.json|\.json)$/i);
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (ids instanceof Map) return ids.get(name) ?? null;
  return ids.find((id) => safeName(id).toLowerCase() === name) ?? null;
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

const ownerKey = id => safeName(id).toLowerCase();

// One snapshot per command (and a fresh one after running the scenarios).
// Load each part on demand so a post-run lock never reads old run records.
export function createProjectContext(root, { lib, featureId = null, keepImages = false } = {}) {
  const headerIds = new Map();
  let parsed, tests, records, outside, featuresById;
  const context = {
    get lib() { lib ??= gherkinLib(root); return lib; },
    get parsed() { parsed ??= readFeatures(root, context.lib, headerIds); return parsed; },
    get featuresById() {
      if (!featuresById) {
        featuresById = new Map();
        for (const f of context.parsed.features) {
          const key = ownerKey(f.id);
          if (!featuresById.has(key)) featuresById.set(key, f);
        }
      }
      return featuresById;
    },
    get tests() { tests ??= scanTests(root, featureId, context); return tests; },
    get outside() { outside ??= readOutside(root, undefined, [], context.stubs); return outside; },
    get recordState() { records ??= scanRecords(root, featureId, context); return records; },
    headerIds, stubs: {},
    json: new Map(), seals: new WeakMap(), evidenceHashes: new Map(), images: keepImages ? new Map() : null,
  };
  return context;
}

// problems: what makes the lock untrustworthy: a link (its target is not
// hashed), a step that asks which system it runs on.
// With a feature (its id), the lock leaves out the step files other features
// own, so writing the next feature's steps does not unsettle one already run,
// reviewed or agreed; without one it covers all of tests/bdd/.
export function testsLock(root, feature = null, context) {
  const id = feature && typeof feature === 'object' ? feature.id : feature;
  const tests = context?.tests ?? scanTests(root, id);
  const files = {};
  const problems = [];
  for (const entry of tests.select(id ? ownerKey(id) : null)) {
    if (entry.hash) files[entry.rel] = entry.hash;
    if (entry.problem) problems.push(entry.problem);
  }
  return { hash: sha(JSON.stringify(files)), files, problems };
}

// What the code of a file in steps/ or adapters/ must not do, or undefined.
function codeProblem(rel, code, owner, stepOwners) {
  const adapter = rel.startsWith('adapters/');
  if (adapter && usesOutside(code)) return `${BDD_DIR}/${rel} uses outside (or SPEC_RELAY_OUTSIDE): an adapter must not set what the outside systems answer; replies go in tests/bdd/stubs/ or in a step`;
  if (!adapter && asksSide(code)) return `${BDD_DIR}/${rel} uses \`side\` or SPEC_RELAY_SIDE: a step must do the same on both systems; put what differs in adapters/old.mjs and adapters/new.mjs`;
  // Not what a comment says.
  const text = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/\s.*$/gm, '');
  for (const [all, spec] of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
    const target = path.posix.join(path.posix.dirname(rel), spec);
    // support.mjs waits for the adapter it loads: neither would ever finish.
    // An import() inside a function comes later and does no harm.
    if (adapter && target === 'support.mjs' && !all.includes('(')) return `${BDD_DIR}/${rel} imports support.mjs, which loads the adapters itself: no test would start. Read a login value with process.env.NAME (signIn gets secret() as an argument)`;
    if (target.startsWith('../') && !isOpen(rel)) return `${BDD_DIR}/${rel} imports ${spec}, a file outside ${BDD_DIR}/ that the kit cannot lock; put a copy in ${BDD_DIR}/`;
    const other = stepOwner(target, stepOwners);
    if (other && ownerKey(other) !== owner) return `${BDD_DIR}/${rel} imports ${spec}, a file of feature ${other} alone: a change there would not send ${owner ? 'this feature' : 'the other features'} back; put what both need in a shared file, or write it in both`;
    if (!isOpen(rel) && isOpen(target)) return `${BDD_DIR}/${rel} imports ${spec}, which may change after the review; the steps and the old adapter must not depend on it`;
  }
  return undefined;
}

function scanTests(root, id, context) {
  const dir = path.join(root, BDD_DIR);
  const entriesInOrder = [];
  const stepOwners = new Map();
  // Include even half-written files and hidden folders, just like the hook.
  if (id || context) {
    for (const f of featureDirs(root, context?.headerIds)) stepOwners.set(ownerKey(f.id), f.id);
  }
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort(byName)) {
      const full = path.join(d, e.name);
      const rel = posix(path.relative(dir, full));
      if (LOCK_SKIP_DIRS.has(e.name)) continue;
      const owned = stepOwner(e.isDirectory() ? `${rel}/x` : rel, stepOwners);
      const owner = owned ? ownerKey(owned) : null;
      if (id && owner && owner !== ownerKey(id)) continue;
      if (e.isSymbolicLink()) {
        entriesInOrder.push({ rel, owner, problem: `${BDD_DIR}/${rel} is a link (or a junction): the kit cannot lock what it points to; put the file itself there` });
        continue;
      }
      if (e.isDirectory()) { walk(full); continue; }
      // paths.json is read only by openFiles.
      if (!e.isFile() || rel === 'paths.json') continue;
      const stubs = rel === STUBS_FILE ? context?.stubs : undefined;
      const bytes = stubs?.bytes ?? fs.readFileSync(full);
      if (stubs) stubs.bytes = bytes;
      const hash = sha(bytes.toString('latin1').replace(/\r\n/g, '\n'));
      const problem = /^(?:adapters|steps)\/.+\.(?:m|c)?[jt]s$/.test(rel) ? codeProblem(rel, bytes.toString('utf8'), owner, stepOwners) : undefined;
      entriesInOrder.push({ rel, owner, ...(isOpen(rel) ? { open: hash } : { hash }), problem });
    }
  };
  walk(dir);
  return { ...indexTests(entriesInOrder), stepOwners };
}

// '' when it is not written yet.
function pathsHash(root) {
  try { return sha(fs.readFileSync(path.join(root, BDD_DIR, 'paths.json')).toString('latin1').replace(/\r\n/g, '\n')); } catch { return ''; }
}

// What the new system's implementer writes, which the lock leaves out:
// { path: hash }. A person reads it before a feature is done, since a
// translation there can also make a step pass that should not. With a feature,
// the shared files and its own; without one, every feature's.
export function openFiles(root, context, feature = null) {
  const tests = context?.tests ?? scanTests(root, feature?.id ?? null);
  const out = {};
  for (const entry of tests.select(feature ? ownerKey(feature.id) : null)) if (entry.open) out[entry.rel] = entry.open;
  const paths = context?.pathsHash ?? pathsHash(root);
  if (context) context.pathsHash = paths;
  return paths ? { ...out, 'paths.json': paths } : out;
}

// The feature's own part of the adapter of a side, relative to tests/bdd/:
// adapters/<side>/<ID>.mjs, whatever its case on disk; null when it has none.
export function ownAdapter(root, side, feature, context) {
  const tests = context?.tests ?? scanTests(root, feature.id);
  return tests.select(ownerKey(feature.id)).find((e) => e.owner && new RegExp(`^adapters/${side}/[^/]+\\.mjs$`).test(e.rel))?.rel ?? null;
}
// --- records ------------------------------------------------------------------------

export const readJson = (file, context) => {
  if (context?.json.has(file)) return context.json.get(file);
  let record = null;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* missing or invalid */ }
  context?.json.set(file, record);
  return record;
};
export const runFile = (root, side, id) => path.join(root, RUNS_DIR, side, `${safeName(id)}.json`);
export const runImages = (root, side, id) => path.join(root, RUNS_DIR, side, safeName(id));
export const readRun = (root, side, id, context) => readJson(runFile(root, side, id), context);
export const reviewDir = (root, id) => path.join(root, REVIEW_DIR, safeName(id));
export const agreedFile = (root, id) => path.join(reviewDir(root, id), 'agreed.json');
export const readAgreed = (root, id, context) => readJson(agreedFile(root, id), context);
// The tests/bdd/ files a review page's evidence came from (written with the page).
export const pageLockFile = (root, id, lock) => path.join(reviewDir(root, id), 'pages', `${safeName(String(lock))}.json`);
// A name that is safe as one file or folder name on Windows too.
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows forbids ASCII control characters in file names.
export const safeName = (text) => String(text).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || '_';

export const reservedName = (id) => /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)|[. ]$/i.test(safeName(id));
export const resolutionFile = (root, id) => path.join(reviewDir(root, id), 'resolutions.json');

// Validate every component before opening the file, including on rechecks.
export function evidenceHash(root, ref, context) {
  const parts = ref.split(/[\\/]/);
  let file = root;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || reservedName(part) || /[<>:"|?*]|[. ]$/.test(part) || [...part].some(c => c.charCodeAt(0) < 32)) throw new Error('evidenceRef はリポジトリ内の相対パスを指定してください');
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) throw new Error('evidenceRef に存在しないパスやリンクは使えません');
  }
  if (!fs.lstatSync(file).isFile()) throw new Error('evidenceRef は通常ファイルを指定してください');
  const cached = context?.evidenceHashes.get(file);
  if (cached) return cached;
  const hash = shaBytes(fs.readFileSync(file));
  context?.evidenceHashes.set(file, hash);
  return hash;
}

// Every answer file of a feature, oldest first.
export function readAnswers(root, id, context) {
  const dir = path.join(reviewDir(root, id), 'answers');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => readJson(path.join(dir, n), context)).filter((a) => a && a.kind === ANSWERS_KIND && a.feature === id)
    .sort((a, b) => String(a.exportedAt).localeCompare(String(b.exportedAt)));
}
export const ANSWERS_KIND = 'spec-relay-review-answers';
// --- seals on the records -------------------------------------------------------------
//
// The hook (scripts/hook.mjs) refuses the writes it can recognise, but a shell
// command can write a file in ways no pattern reads. So every record the kit
// writes (approvals, runs, answers, resolutions, agreements, the page locks, finish) carries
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
export function recordSeal(record, context) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (!('sealed' in record)) return 'legacy';
  if (context?.seals.has(record)) return context.seals.get(record);
  const { sealed, ...rest } = record;
  const state = typeof sealed === 'string' && sealed === sha(JSON.stringify(rest), 64) ? 'sealed' : 'broken';
  context?.seals.set(record, state);
  return state;
}
// The problem for one broken or non-object record, or null. `label` names it as
// the person would find it (a path, or whose answers they are).
export const recordProblem = (label, record, context) => {
  if (record === null || record === undefined) return null;
  const seal = recordSeal(record, context);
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

function validHistory(record, context) {
  return recordSeal(record, context) === 'sealed' && record.kind === 'spec-relay-decisions'
    && typeof record.feature === 'string' && record.feature.trim() && !reservedName(record.feature)
    && Array.isArray(record.decisions) && record.decisions.every(d => validDecision(d)
      && (d.differenceId === undefined || d.difference?.feature === record.feature));
}

// Every record on disk: { problems, legacy: [paths], sealed: count }. With a
// feature id, only that feature's records (its runs, answers, agreements and
// page locks, and the screenshots its runs kept); without one, also
// approvals.json and runs/finish.json. A record file that is not JSON any more
// is a problem too: it was changed after the kit wrote it, or never was one.
export function recordState(root, featureId = null, includeManifest = true, context) {
  const index = context?.recordState ?? scanRecords(root, featureId);
  const entries = featureId === null ? index.all : index.byFeature.get(ownerKey(featureId)) ?? [];
  return summarizeRecords(includeManifest && featureId === null ? [...index.manifest, ...entries] : entries, featureId);
}

function scanRecords(root, featureId, context) {
  const all = [];
  const manifest = [];
  const byFeature = new Map();
  const hashes = context?.evidenceHashes ?? new Map();
  const checkFile = (rel, owner) => {
    const entry = { problems: [], legacy: [], sealed: 0 };
    (rel === 'migration/analysis/manifest.json' ? manifest : all).push(entry);
    if (owner !== undefined) {
      const key = owner.toLowerCase();
      if (!byFeature.has(key)) byFeature.set(key, []);
      byFeature.get(key).push(entry);
    }
    const { problems, legacy } = entry;
    const file = path.join(root, rel);
    let record;
    try {
      record = JSON.parse(fs.readFileSync(file, 'utf8'));
      context?.json.set(file, record);
    } catch {
      context?.json.set(file, null);
      problems.push(`${rel} is not the JSON the kit wrote (it cannot be read): records are written only by bdd.mjs, so put it back as it was (git) or make it again with the command that wrote it`);
      return { record: null, entry };
    }
    const state = recordSeal(record, context);
    if (state === 'sealed') entry.sealed = 1;
    else if (state === 'legacy' && rel === 'migration/analysis/manifest.json') problems.push(`${rel} has no seal: rerun bdd.mjs inventory scan`);
    else if (state === 'legacy') legacy.push(rel);
    else problems.push(recordProblem(rel, record, context) ?? `${rel} is not a record the kit wrote: put it back as it was (git) or make it again with the command that wrote it`);
    return { record, entry };
  };
  const mine = (name) => featureId === null || name.toLowerCase() === safeName(featureId).toLowerCase();
  if (featureId === null && fs.existsSync(path.join(root, 'migration', 'approvals.json'))) checkFile('migration/approvals.json');
  for (const side of ['old', 'new']) {
    for (const name of jsonFiles(path.join(root, RUNS_DIR, side))) {
      const owner = name.slice(0, -5);
      if (!mine(owner)) continue;
      const { record, entry } = checkFile(`${RUNS_DIR}/${side}/${name}`, owner);
      // The screenshots the run kept, by the hash it recorded for each.
      if (record?.images && typeof record.images === 'object') {
        for (const [image, hash] of Object.entries(record.images)) {
          const rel = `${RUNS_DIR}/${side}/${owner}/${path.basename(image)}`;
          const file = path.join(root, rel);
          if (!hashes.has(file)) {
            try {
              const bytes = fs.readFileSync(file);
              hashes.set(file, shaBytes(bytes));
              context?.images?.set(file, bytes);
            } catch { hashes.set(file, null); }
          }
          if (hashes.get(file) === null) entry.problems.push(`${rel} is missing: the run record ${RUNS_DIR}/${side}/${name} kept it as evidence; put it back (git) or run the scenarios again`);
          else if (hashes.get(file) !== hash) entry.problems.push(`${rel} was changed after the run kept it (its hash does not match ${RUNS_DIR}/${side}/${name}): put it back as it was (git) or run the scenarios again`);
        }
      }
    }
  }
  if (featureId === null && fs.existsSync(path.join(root, RUNS_DIR, 'finish.json'))) checkFile(`${RUNS_DIR}/finish.json`);
  if (featureId === null && fs.existsSync(path.join(root, RUNS_DIR, 'acceptance.json'))) {
    const rel = `${RUNS_DIR}/acceptance.json`;
    const { record, entry } = checkFile(rel);
    if (recordSeal(record, context) !== 'sealed' || record.kind !== 'spec-relay-acceptance' || !validTime(record.at)
      || ![record.reason, record.reviewer, record.version].every(v => typeof v === 'string' && v.trim())) entry.problems.push(`${rel}: 受入記録または封印が不正です`);
  }
  for (const dir of folders(path.join(root, REVIEW_DIR))) {
    if (!mine(dir)) continue;
    for (const name of jsonFiles(path.join(root, REVIEW_DIR, dir))) {
      if (name === 'resolutions.json') {
        const rel = `${REVIEW_DIR}/${dir}/${name}`;
        const { record, entry } = checkFile(rel, dir);
        const problem = `${rel}: invalid resolution record or missing seal`;
        if (!validHistory(record, context) || safeName(record.feature) !== dir) entry.problems.push(problem);
        else entry.resolution = { id: record.feature, problem };
      }
      if (/^agreed(-\d+)?\.json$/.test(name)) checkFile(`${REVIEW_DIR}/${dir}/${name}`, dir);
    }
    for (const name of jsonFiles(path.join(root, REVIEW_DIR, dir, 'answers'))) checkFile(`${REVIEW_DIR}/${dir}/answers/${name}`, dir);
    for (const name of jsonFiles(path.join(root, REVIEW_DIR, dir, 'pages'))) checkFile(`${REVIEW_DIR}/${dir}/pages/${name}`, dir);
  }
  return {
    all, byFeature,
    get manifest() {
      if (!manifest.length && fs.existsSync(path.join(root, 'migration/analysis/manifest.json'))) checkFile('migration/analysis/manifest.json');
      return manifest;
    },
  };
}

// 判定に必要な記録をここで読み、表示や判定からファイル操作を切り離す。
export function featureInput(root, feature, options = {}) {
  const id = feature.id;
  const context = options.context ?? createProjectContext(root, { featureId: id });
  const records = recordState(root, id, true, context).problems;
  const answers = options.answers ?? readAnswers(root, id, context);
  for (const file of answers) {
    const problem = recordProblem(`the answers of ${file.reviewer} for ${id} (${REVIEW_DIR}/${safeName(id)}/answers/)`, file, context);
    if (problem) records.push(problem);
  }
  const validAnswers = answers.filter(a => recordSeal(a, context) !== 'broken');
  const resolutions = readJson(resolutionFile(root, id), context);
  const decisions = validHistory(resolutions, context) && resolutions.feature === id ? resolutions.decisions : [];
  const questions = decisions.length ? runningQuestionsFrom(root).questions : [];
  return {
    feature, answers: validAnswers, lock: options.lock ?? testsLock(root, feature, context),
    oldRun: Object.hasOwn(options, 'oldRun') ? options.oldRun : readRun(root, 'old', id, context),
    newRun: Object.hasOwn(options, 'newRun') ? options.newRun : readRun(root, 'new', id, context),
    agreed: readAgreed(root, id, context), open: openFiles(root, context, feature), records, decisions, questions, acceptTestChanges: options.acceptTestChanges,
  };
}

export function agreementProblems(root, feature, options = {}) {
  return evaluateFeature(featureInput(root, feature, options)).agreementReasons.map(r => r.reason);
}
