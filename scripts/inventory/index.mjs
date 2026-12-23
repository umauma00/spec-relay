import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CONFIG, DEFAULTS, KIT_ROOT, readConfig, posix } from '../config.mjs';
import { recordSeal, reservedName, safeName, sealRecord, sha, shaBytes } from '../bdd-model.mjs';
import { findCommand, runCommand } from '../command.mjs';
import { analysisInstall, analysisTools } from '../doctor.mjs';
import php from './languages/php.mjs';
import java from './languages/java.mjs';
import csharp from './languages/csharp.mjs';
import javascript from './languages/javascript.mjs';
import typescript from './languages/typescript.mjs';
import python from './languages/python.mjs';
import go from './languages/go.mjs';
import ruby from './languages/ruby.mjs';

const languages = { php, java, csharp, javascript, typescript, python, go, ruby };
const extensions = new Map(Object.entries(languages).flatMap(([name, spec]) => spec.extensions.map((ext) => [ext, name])));
const configFile = 'migration/analysis/config.json';
const manifestFile = 'migration/analysis/manifest.json';
const work = 'migration/.work/analysis';
const local = 'migration/.local/analysis';
const defaults = {
  version: 1, mode: 'warn', encoding: 'utf-8', include: ['.'], exclude: ['vendor', 'node_modules', 'dist'],
  requiredExtensions: [], highRiskCandidateIds: [], requiredRuleIds: [], maxFileBytes: 2097152, rules: [],
};
const read = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error(`Invalid JSON: ${path.basename(file)}`); }
};
const digest = (value) => sha(JSON.stringify(value), 64);

// Writing must not follow a link or junction: a planted link at an output
// path would otherwise truncate or overwrite whatever it points at, the old
// source included. Every ancestor below the root and the file itself are
// checked before anything is written.
export function rejectWriteLinks(root, rel) {
  let current = root;
  for (const part of rel.split('/')) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to write through a link: ${rel}`);
    }
  }
}

export function ensureIgnore(root) {
  rejectWriteLinks(root, 'migration/.gitignore');
  const file = path.join(root, 'migration/.gitignore');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const exists = fs.existsSync(file);
  const text = exists ? fs.readFileSync(file, 'utf8') : '';
  const lines = text.split(/\r?\n/);
  const missing = ['runs/.work/', '.local/', '.work/'].filter((line) => !lines.includes(line));
  if (missing.length) fs.appendFileSync(file, `${(text && !text.endsWith('\n') ? '\n' : '') + missing.join('\n')}\n`);
  return !exists || missing.length > 0;
}

// Extensions of the source language that actually occur under the source
// root, so a TSX-only or .mjs-only project is not failed for lacking .ts/.js,
// and a .ts-only project is not failed for lacking .tsx either.
function presentExtensions(root, language) {
  const kit = readConfig(root) ?? DEFAULTS;
  const wanted = new Set(languages[language].extensions);
  const found = new Set();
  const skip = new Set(['migration', 'tests', '.git', 'node_modules', 'vendor', 'dist']);
  const visit = (dir, depth) => {
    if (depth > 12 || found.size === wanted.size) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (!skip.has(entry.name)) visit(path.join(dir, entry.name), depth + 1); }
      else if (wanted.has(path.extname(entry.name).toLowerCase())) found.add(path.extname(entry.name).toLowerCase());
    }
  };
  visit(path.join(root, kit.sourceRoot || '.'), 0);
  return [...found].sort();
}

export function initInventory(root) {
  ensureIgnore(root);
  rejectWriteLinks(root, configFile);
  rejectWriteLinks(root, local);
  const config = path.join(root, configFile);
  fs.mkdirSync(path.dirname(config), { recursive: true });
  if (!fs.existsSync(config)) {
    const name = String(readConfig(root)?.sourceLanguage ?? '').toLowerCase().replace('c#', 'csharp');
    const language = Object.keys(languages).find((key) => new RegExp(`^${key}(?:\\b|\\d)`).test(name));
    const requiredExtensions = !language ? []
      : languages[language].extensions.length === 1 ? languages[language].extensions
      : presentExtensions(root, language);
    fs.writeFileSync(config, `${JSON.stringify({ ...defaults, requiredExtensions }, null, 2)}\n`, { flag: 'wx' });
  }
  fs.mkdirSync(path.join(root, local), { recursive: true });
  const messages = [];
  for (const name of ['package.json', 'package-lock.json']) {
    const src = path.join(KIT_ROOT, 'templates/analysis', name);
    const dst = path.join(root, local, name);
    if (!fs.existsSync(dst)) fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
    else if (!fs.readFileSync(dst).equals(fs.readFileSync(src))) messages.push(`Kept different ${local}/${name}. Move it aside and rerun bdd.mjs inventory init.`);
  }
  return { code: 0, messages: [...messages, analysisInstall] };
}

function relative(value) {
  if (typeof value !== 'string' || !value.trim() || /[:*?\0]/.test(value) || path.win32.isAbsolute(value) || posix(value).split('/').includes('..')) {
    throw new Error(`Expected a relative path within the source: ${value}`);
  }
  return path.posix.normalize(posix(value)).replace(/\/$/, '');
}

function settings(root) {
  const kit = readConfig(root);
  if (!kit && fs.existsSync(path.join(root, CONFIG))) throw new Error(`Invalid ${CONFIG}`);
  const { sourceRoot, targetRoot } = kit ?? DEFAULTS;
  const raw = read(path.join(root, configFile));
  const config = { ...defaults, ...raw };
  const invalid = (key) => { throw new Error(`Invalid ${configFile}: ${key}`); };
  if (raw?.version !== 1) invalid('version');
  for (const key of Object.keys(raw)) if (!Object.hasOwn(defaults, key)) invalid(key);
  if (!['off', 'warn', 'required'].includes(config.mode)) invalid('mode');
  if (!['utf-8', 'shift_jis', 'euc-jp'].includes(config.encoding)) invalid('encoding');
  if (!Number.isSafeInteger(config.maxFileBytes) || config.maxFileBytes <= 0) invalid('maxFileBytes');
  for (const key of ['include', 'exclude', 'requiredExtensions', 'rules']) if (!Array.isArray(config[key])) invalid(key);
  if (config.requiredExtensions.some((ext) => !extensions.has(ext))) invalid('requiredExtensions');
  for (const key of ['highRiskCandidateIds', 'requiredRuleIds']) {
    const list = config[key];
    if (!Array.isArray(list) || new Set(list).size !== list.length ||
      list.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || (key === 'highRiskCandidateIds' && !/^[a-f0-9]{64}$/.test(id)))) invalid(key);
  }
  const ids = new Set();
  const calls = new Set();
  for (const rule of config.rules) {
    if (!rule || ['id', 'language', 'callee', 'category'].some((k) => typeof rule[k] !== 'string' || !rule[k].trim()) || !Object.hasOwn(languages, rule.language)) invalid('rules');
    const key = JSON.stringify([rule.language, rule.callee]);
    if (ids.has(rule.id) || calls.has(key)) invalid('duplicate rule id or language + callee');
    ids.add(rule.id);
    calls.add(key);
  }
  const source = relative(sourceRoot);
  const target = targetRoot === '' ? '' : relative(targetRoot);
  const exclude = config.exclude.map(relative);
  if (source === '.') exclude.push('migration', 'tests/bdd', '.git', ...(target ? [target] : []));
  return { ...config, source, include: config.include.map(relative), exclude, configHash: digest([raw, source, target]) };
}

// Oversize files still participate in freshness checks, with bounded memory.
function hashFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(65536);
    const hash = createHash('sha256');
    for (;;) {
      const size = fs.readSync(fd, buffer);
      if (!size) return hash.digest('hex');
      hash.update(buffer.subarray(0, size));
    }
  } finally { fs.closeSync(fd); }
}

// Windows and macOS file systems fold case: excluding "app" must also
// exclude the folder spelled "App", or the new code is scanned as old code.
const foldPath = ['win32', 'darwin'].includes(process.platform) ? (s) => s.toLowerCase() : (s) => s;
const within = (rel, base) => base === '.' || foldPath(rel) === foldPath(base) || foldPath(rel).startsWith(`${foldPath(base)}/`);
function snapshot(root, config) {
  const files = [];
  const diagnostics = [];
  const names = new Map();
  const failures = [];
  function visit(rel) {
    const name = path.posix.join(config.source, rel);
    const file = path.join(root, name);
    const report = (code) => diagnostics.push({ path: name, code });
    if (config.exclude.some((base) => within(rel, base))) return report('excluded');
    const included = config.include.some((base) => within(rel, base));
    if (!included && !config.include.some((base) => within(base, rel))) return;
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) return report('link-skipped');
      if (stat.isDirectory()) {
        for (const entry of fs.readdirSync(file).sort()) visit(path.posix.join(rel, entry));
        return;
      }
      if (!included || !stat.isFile()) return;
      const folded = name.toLowerCase();
      if (names.has(folded)) diagnostics.push({ path: name, code: 'path-collision', other: names.get(folded) });
      names.set(folded, name);
      const ext = path.extname(name).toLowerCase();
      const language = extensions.get(ext);
      if (!language) return report('unsupported-extension');
      files.push({ path: name, ext, language, hash: hashFile(file), size: stat.size });
    } catch {
      failures.push(name);
      report('read-error');
    }
  }
  // Inspect every ancestor before opening a nested source root.
  let prefix = '';
  for (const part of config.source.split('/')) {
    prefix = path.posix.join(prefix, part);
    if (fs.lstatSync(path.join(root, prefix), { throwIfNoEntry: false })?.isSymbolicLink()) {
      diagnostics.push({ path: prefix, code: 'link-skipped' });
      return { files, diagnostics, failures };
    }
  }
  visit('.');
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files, diagnostics, failures };
}

function fingerprint(config, snapshot) {
  return {
    version: 1, analyzer: 1, grammar: '0.3.1', configHash: config.configHash,
    lockHash: shaBytes(fs.readFileSync(path.join(KIT_ROOT, 'templates/analysis/package-lock.json'))),
    files: Object.fromEntries(snapshot.files.map((f) => [f.path, f.hash])),
    unreadable: digest(snapshot.failures),
  };
}

export function replaceJson(root, rel, data) {
  rejectWriteLinks(root, rel);
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx' });
    const saved = read(temp);
    if (digest(saved) !== digest(data) || (data.sealed && recordSeal(saved) !== 'sealed')) throw new Error(`Invalid output: ${file}`);
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temp, file); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY'].includes(error.code) || attempt >= 4) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } finally { fs.rmSync(temp, { force: true }); }
}

export function checkInstallation(root, diagnostics = []) {
  const git = findCommand('git');
  const run = (args) => runCommand(git, args, { cwd: root, timeout: 20000, env: { ...process.env, LC_ALL: 'C' } });
  const tracked = run(['ls-files', '--', local, 'migration/.work/analysis']);
  const inRepo = !/not a git repository/i.test(tracked.stderr ?? '');
  if (tracked.notFound) {
    // Without git the tracked-code check cannot run. In a repository that is
    // a hard stop; a plain folder with no .git has nothing tracked to fear.
    if (fs.existsSync(path.join(root, '.git'))) throw new Error('Cannot verify git ls-files for analysis tools: git is unavailable');
    diagnostics.push({ code: 'git-unavailable' });
  } else if (!inRepo) diagnostics.push({ code: 'not-git-repository' });
  else if (tracked.error || tracked.status !== 0) throw new Error('Cannot verify git ls-files for analysis tools');
  const files = inRepo && !tracked.notFound ? String(tracked.stdout || '').split(/\r?\n/).filter(Boolean) : [];
  const modules = files.filter((f) => f.startsWith(`${local}/node_modules/`));
  const workFiles = files.filter((f) => f.startsWith('migration/.work/analysis/'));
  const localFiles = files.filter((f) => f.startsWith(`${local}/`) && !modules.includes(f));
  const issues = [];
  const tools = analysisTools(root, KIT_ROOT, modules);
  if (tools) issues.push(`${tools.message}. ${tools.fix}`);
  if (workFiles.length) issues.push(`git tracks migration/.work/analysis (${workFiles.length} file(s)); scan results are work files, not records. Remove them with git rm -r --cached migration/.work/analysis`);
  if (localFiles.length) issues.push(`git tracks ${local} (${localFiles.length} file(s) besides node_modules); the installed analysis tools stay local. Remove them with git rm -r --cached ${local}`);
  if (inRepo && !tracked.notFound && !files.length) {
    // Tracked files ignore .gitignore; untracked ones must really be ignored,
    // negation patterns included, or scan output lands in the next commit.
    const probes = ['migration/.work/analysis/scan.json', `${local}/node_modules/probe.js`];
    const ignored = run(['check-ignore', '--no-index', '--', ...probes]);
    if (ignored.error || ![0, 1].includes(ignored.status)) throw new Error('Cannot verify git check-ignore for analysis output');
    const covered = new Set(String(ignored.stdout || '').split(/\r?\n/).filter(Boolean));
    const uncovered = probes.filter((probe) => !covered.has(probe));
    if (uncovered.length) issues.push(`git does not ignore ${uncovered.join(', ')}; keep .local/ and .work/ in migration/.gitignore with no negation after them`);
  }
  return issues.length ? issues.join('; ') : null;
}

async function analyze(root, config, input, parse) {
  const { files, diagnostics, failures } = input;
  const candidates = [];
  const complete = new Set();
  let analyzed = 0;
  let unsupportedFiles = 0;
  for (const file of files) {
    const { path: name, ext, language, size, hash } = file;
    const fail = (code) => {
      file.state = code;
      failures.push(name);
      diagnostics.push({ path: name, code });
    };
    if (size > config.maxFileBytes) { fail('too-large'); continue; }
    let bytes;
    try { bytes = fs.readFileSync(path.join(root, name)); }
    catch { fail('read-error'); continue; }
    if (shaBytes(bytes) !== hash) { fail('source-changed'); continue; }
    let text;
    try { text = new TextDecoder(config.encoding, { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); }
    catch { fail('invalid-encoding'); continue; }
    // An empty file (a package marker such as __init__.py) holds no branch
    // to miss; it is named in diagnostics but is not a failure and does not
    // satisfy a required extension either.
    if (!text.trim()) { file.state = 'empty-file'; diagnostics.push({ path: name, code: 'empty-file' }); continue; }
    const spec = languages[language];
    let result;
    try { result = await parse(spec.grammar?.(ext) ?? language, text, { ...file, spec, rules: config.rules }); }
    catch { fail('parse-error'); continue; }
    for (const item of result.candidates) candidates.push({ path: name, language, ...item });
    for (const item of result.diagnostics) diagnostics.push({ path: name, ...item });
    if (result.partial) { fail('partial'); continue; }
    // Parsed, but part of the file is syntax the extractor does not cover:
    // what was found is kept, yet the file is not fully analyzed and must
    // not count toward a required extension or a clean result.
    if (result.diagnostics.some((d) => d.code === 'unsupported-syntax')) {
      file.state = 'unsupported-syntax';
      unsupportedFiles++;
      continue;
    }
    file.state = 'complete';
    complete.add(ext);
    analyzed++;
  }
  if (!files.length) diagnostics.push({ code: 'no-targets' });
  const missing = config.requiredExtensions.filter((ext) => !complete.has(ext));
  for (const extension of missing) diagnostics.push({ code: 'missing-required-extension', extension });
  const counts = {
    targets: files.length, analyzed, errors: failures.length,
    conditions: candidates.filter((item) => item.kind === 'condition').length,
    effects: candidates.filter((item) => item.kind === 'effect').length,
    unsupported: diagnostics.filter((d) => d.code === 'unsupported-syntax').length,
    unsupportedFiles,
  };
  // The scan's own verdict: anything not fully analyzed is unmet (1),
  // whatever the mode. The mode only decides what finish does with it.
  const failed = !analyzed || missing.length || failures.length || unsupportedFiles;
  return { code: failed ? 1 : 0, counts, files, candidates, diagnostics };
}

const zeroCounts = { targets: 0, analyzed: 0, errors: 0, conditions: 0, effects: 0, unsupported: 0, unsupportedFiles: 0 };

export async function scan(root) {
  const config = settings(root);
  rejectWriteLinks(root, `${work}/incomplete`);
  rejectWriteLinks(root, `${work}/scan.json`);
  rejectWriteLinks(root, manifestFile);
  const marker = path.join(root, work, 'incomplete');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.rmSync(marker, { force: true });
  fs.writeFileSync(marker, '', { flag: 'wx' });
  let print = null;
  try {
    const diagnostics = [];
    const issue = checkInstallation(root, diagnostics);
    if (issue) throw new Error(issue);
    const input = snapshot(root, config);
    print = fingerprint(config, input);
    input.diagnostics.unshift(...diagnostics);
    const { withParsers } = await import('./parse.mjs');
    const result = await withParsers(path.join(root, local), (parse) => analyze(root, config, input, parse));
    // A file added or changed while scanning is not in the result; say so
    // instead of sealing a success the next status immediately calls stale.
    if (digest(fingerprint(config, snapshot(root, config))) !== digest(print)) {
      result.diagnostics.push({ code: 'source-changed' });
      result.code = 1;
    }
    const checkedAt = new Date().toISOString();
    const candidates = result.candidates.map(({ path, id, scope, occurrence, ambiguous, line, column, kind, syntax, tag, category, basis, confidence }) =>
      ({ path, id, scope, occurrence, ambiguous, line, column, kind, syntax, tag, category, basis, confidence }));
    const unsupportedExtensions = result.diagnostics.filter((d) => d.code === 'unsupported-extension').length;
    const manifest = sealRecord({ ...print, checkedAt, code: result.code, counts: result.counts, unsupportedExtensions, candidates });
    replaceJson(root, `${work}/scan.json`, { checkedAt, ...result });
    replaceJson(root, manifestFile, manifest);
    fs.unlinkSync(marker);
    return result;
  } catch (error) {
    // The shared manifest records the failure, so a previous success does
    // not come back as current on another machine or after .work is cleaned.
    try {
      const base = print ?? { version: 1, analyzer: 1, grammar: '0.3.1', configHash: config.configHash, lockHash: fingerprint(config, { files: [], failures: [] }).lockHash, files: {}, unreadable: digest([]) };
      replaceJson(root, manifestFile, sealRecord({
        ...base, checkedAt: new Date().toISOString(), code: 2, counts: zeroCounts, candidates: [],
      }));
    } catch { /* the marker still says incomplete */ }
    throw error;
  }
}

// What the survey approval covers of the analysis settings: the mode and the
// scope, normalized. Project rules are left out (they grow while scenarios
// are written) and so are the raw results. Deleting the file, relaxing
// required to warn/off, or narrowing the scope changes this digest and asks
// for a fresh approval, exactly like a changed survey file.
export function analysisConfigDigest(root) {
  const file = path.join(root, configFile);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return sha(text); }
  const kit = readConfig(root) ?? DEFAULTS;
  const sorted = (value) => Array.isArray(value) ? [...new Set(value.map(String))].sort() : value;
  return digest({
    version: raw?.version, mode: raw?.mode ?? defaults.mode, encoding: raw?.encoding ?? defaults.encoding,
    include: sorted(raw?.include ?? defaults.include), exclude: sorted(raw?.exclude ?? defaults.exclude),
    requiredExtensions: sorted((raw?.requiredExtensions ?? []).map((e) => String(e).toLowerCase())),
    // Empty lists stay out of the digest: a survey approved before these
    // fields existed keeps its approval until a required scope is added.
    ...(sorted(raw?.highRiskCandidateIds ?? []).length ? { highRiskCandidateIds: sorted(raw.highRiskCandidateIds) } : {}),
    ...(sorted(raw?.requiredRuleIds ?? []).length ? { requiredRuleIds: sorted(raw.requiredRuleIds) } : {}),
    maxFileBytes: raw?.maxFileBytes ?? defaults.maxFileBytes,
    sourceRoot: kit.sourceRoot, targetRoot: kit.targetRoot,
  });
}

// The saved state, without rereading the source tree: status and the canvas
// poll this, and hashing every source file each time is the plan's opposite.
// finish (and inventory check later) passes recheck to verify the actual
// files before trusting the result.
export function analysisSummary(root, { recheck = false, context = null } = {}) {
  if (!fs.existsSync(path.join(root, configFile))) return null;
  // The declared mode decides even when another setting is broken: an
  // explicit off/warn must not turn into required over a typo elsewhere.
  let mode = 'required';
  try {
    const raw = read(path.join(root, configFile));
    if (['off', 'warn', 'required'].includes(raw?.mode)) mode = raw.mode;
  } catch { /* unreadable config: stay on the safe side */ }
  if (mode === 'off') return { mode, state: 'off' };
  try {
    const config = settings(root);
    mode = config.mode;
    if (context) context.config = config;
    if (mode === 'off') return { mode, state: 'off' };
    const file = path.join(root, manifestFile);
    if (!fs.existsSync(file)) return { mode, state: 'missing' };
    const manifest = read(file);
    if (recordSeal(manifest) !== 'sealed') return { mode, state: 'broken' };
    if (context) {
      context.manifest = manifest;
      context.unsupportedFiles = manifest.unsupportedExtensions ?? 0;
    }
    let stale = fs.existsSync(path.join(root, work, 'incomplete'));
    if (recheck && mode !== 'off') {
      const input = snapshot(root, config);
      if (context) context.unsupportedFiles = input.diagnostics.filter((d) => d.code === 'unsupported-extension').length;
      const current = fingerprint(config, input);
      stale = stale || Object.entries(current).some(([key, value]) => digest(manifest[key]) !== digest(value));
    } else {
      const meta = { version: 1, analyzer: 1, grammar: '0.3.1', configHash: config.configHash };
      stale = stale || Object.entries(meta).some(([key, value]) => manifest[key] !== value);
      // A changed local lockfile, when one is installed here, also stales the
      // result; a machine without the tools installed is not penalized.
      const lock = path.join(root, local, 'package-lock.json');
      if (fs.existsSync(lock)) {
        stale = stale || shaBytes(fs.readFileSync(lock)) !== manifest.lockHash;
      }
    }
    const { checkedAt, counts } = manifest;
    const state = manifest.code === 2 ? 'failed'
      : stale ? 'stale'
      : counts?.errors ? 'failed'
      : counts?.unsupported ? 'incomplete'
      : manifest.code ? 'failed' : 'current';
    return { mode, state, checkedAt, counts };
  } catch (error) { return { mode, state: 'invalid', problem: error.message }; }
}

// Mappings are human decisions. Read all features together so a candidate cannot
// disappear from the project list just by selecting a single feature.
export function readMappings(root, features) {
  const dir = path.join(root, 'migration/analysis/features');
  if (!fs.existsSync(dir)) return [];
  rejectWriteLinks(root, 'migration/analysis/features');
  const names = new Set();
  return fs.readdirSync(dir).filter(name => /\.json$/i.test(name)).sort().map(name => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Invalid inventory mapping file: ${name}`);
    const mapping = read(file);
    const id = mapping?.feature;
    const key = safeName(id).toLowerCase();
    if (!features.some(f => f.id === id) || reservedName(id) || name !== `${safeName(id)}.json` || names.has(key)) {
      throw new Error(`Invalid or duplicate inventory feature: ${name}`);
    }
    names.add(key);
    return mapping;
  });
}
