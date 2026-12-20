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
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const digest = (value) => sha(JSON.stringify(value), 64);

export function ensureIgnore(root) {
  const file = path.join(root, 'migration/.gitignore');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const exists = fs.existsSync(file);
  const text = exists ? fs.readFileSync(file, 'utf8') : '';
  const lines = text.split(/\r?\n/);
  const missing = ['runs/.work/', '.local/', '.work/'].filter((line) => !lines.includes(line));
  if (missing.length) fs.appendFileSync(file, `${(text && !text.endsWith('\n') ? '\n' : '') + missing.join('\n')}\n`);
  return !exists;
}

export function initInventory(root) {
  ensureIgnore(root);
  const config = path.join(root, configFile);
  fs.mkdirSync(path.dirname(config), { recursive: true });
  if (!fs.existsSync(config)) {
    const name = String(readConfig(root)?.sourceLanguage ?? '').toLowerCase().replace('c#', 'csharp');
    const language = Object.keys(languages).find((key) => new RegExp(`^${key}(?:\\b|\\d)`).test(name));
    const requiredExtensions = language ? [languages[language].extensions[0]] : [];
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

const within = (rel, base) => base === '.' || rel === base || rel.startsWith(`${base}/`);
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

export function replaceJson(file, data) {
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
  const result = runCommand(findCommand('git'), ['ls-files', '--', `${local}/node_modules`], {
    cwd: root, timeout: 20000, env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.notFound || /not a git repository/i.test(result.stderr)) diagnostics.push({ code: result.notFound ? 'git-unavailable' : 'not-git-repository' });
  else if (result.error || result.status !== 0) throw new Error('Cannot verify git ls-files for analysis/node_modules');
  const issue = analysisTools(root, KIT_ROOT, result.stdout || '');
  return issue ? `${issue.message}. ${issue.fix}` : null;
}

async function analyze(root, config, input, parse) {
  const { files, diagnostics, failures } = input;
  const candidates = [];
  const complete = new Set();
  let analyzed = 0;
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
    if (!text.trim()) { fail('empty-file'); continue; }
    const spec = languages[language];
    const result = await parse(spec.grammar?.(ext) ?? language, text, { ...file, spec, rules: config.rules });
    for (const item of result.candidates) candidates.push({ path: name, language, ...item });
    for (const item of result.diagnostics) diagnostics.push({ path: name, ...item });
    if (result.partial) { fail('partial'); continue; }
    file.state = 'complete';
    complete.add(ext);
    analyzed++;
  }
  if (!files.length) diagnostics.push({ code: 'no-targets' });
  const missing = config.requiredExtensions.filter((ext) => !complete.has(ext));
  for (const extension of missing) diagnostics.push({ code: 'missing-required-extension', extension });
  const failed = !analyzed || missing.length || failures.some((name) => config.mode === 'required' || config.requiredExtensions.includes(path.extname(name).toLowerCase()));
  const counts = {
    targets: files.length, analyzed, errors: failures.length,
    conditions: candidates.filter((item) => item.kind === 'condition').length,
    effects: candidates.filter((item) => item.kind === 'effect').length,
    unsupported: diagnostics.filter((d) => d.code === 'unsupported-syntax').length,
  };
  return { code: failed ? 1 : 0, counts, files, candidates, diagnostics };
}

export async function scan(root) {
  const marker = path.join(root, work, 'incomplete');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, '');
  const config = settings(root);
  const diagnostics = [];
  const issue = checkInstallation(root, diagnostics);
  if (issue) throw new Error(issue);
  const input = snapshot(root, config);
  const fingerprintBefore = fingerprint(config, input);
  input.diagnostics.unshift(...diagnostics);
  const { withParsers } = await import('./parse.mjs');
  const result = await withParsers(path.join(root, local), (parse) => analyze(root, config, input, parse));
  const checkedAt = new Date().toISOString();
  const candidates = result.candidates.map(({ path, id, scope, occurrence, ambiguous, line, column, kind, syntax, tag, category, basis, confidence }) =>
    ({ path, id, scope, occurrence, ambiguous, line, column, kind, syntax, tag, category, basis, confidence }));
  const manifest = sealRecord({ ...fingerprintBefore, checkedAt, code: result.code, counts: result.counts, candidates });
  replaceJson(path.join(root, work, 'scan.json'), { checkedAt, ...result });
  replaceJson(path.join(root, manifestFile), manifest);
  fs.unlinkSync(marker);
  return result;
}

export function analysisSummary(root, context = {}) {
  if (!fs.existsSync(path.join(root, configFile))) return null;
  let mode = 'required';
  try {
    const config = settings(root);
    mode = config.mode;
    context.config = config;
    if (mode === 'off') return { mode, state: 'off' };
    const file = path.join(root, manifestFile);
    if (!fs.existsSync(file)) return { mode, state: 'missing' };
    const manifest = read(file);
    if (recordSeal(manifest) !== 'sealed') return { mode, state: 'broken' };
    context.manifest = manifest;
    const input = snapshot(root, config);
    context.unsupportedFiles = input.diagnostics.filter(d => d.code === 'unsupported-extension').length;
    const current = fingerprint(config, input);
    const stale = fs.existsSync(path.join(root, work, 'incomplete')) ||
      Object.entries(current).some(([key, value]) => digest(manifest[key]) !== digest(value));
    const { checkedAt, counts } = manifest;
    const state = stale ? 'stale' : manifest.code || counts.errors ? 'failed' : 'current';
    return { mode, state, checkedAt, counts };
  } catch (error) { return { mode, state: 'invalid', problem: error.message }; }
}

// Mappings are human decisions. Read all features together so a candidate cannot
// disappear from the project list just by selecting a single feature.
export function readMappings(root, features) {
  const dir = path.join(root, 'migration/analysis/features');
  if (!fs.existsSync(dir)) return [];
  const names = new Set();
  return fs.readdirSync(dir).filter(name => /\.json$/i.test(name)).sort().map(name => {
    const mapping = read(path.join(dir, name));
    const id = mapping?.feature;
    const key = safeName(id).toLowerCase();
    if (!features.some(f => f.id === id) || reservedName(id) || name !== `${safeName(id)}.json` || names.has(key)) {
      throw new Error(`Invalid or duplicate inventory feature: ${name}`);
    }
    names.add(key);
    return mapping;
  });
}
