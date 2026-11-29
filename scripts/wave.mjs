#!/usr/bin/env node
// The orchestrator's bookkeeping around subagent work, one command per moment,
// so that it does not spend a model turn on each step (save the guard, list
// git's changes, compare both, merge each part file, save the guard again).
//
//   node wave.mjs start <name> [--root DIR]
//       before the first task: saves the guard snapshot (gate.mjs guard --save)
//       and the paths git reports as changed or untracked. Refuses while any
//       wave is open (one wave at a time: a task started meanwhile joins it).
//   node wave.mjs list [--root DIR]
//       the open waves, oldest first: after a compaction or a resumed session,
//       before any start or end
//   node wave.mjs check <name> [--root DIR]
//       any time: what changed since the snapshot that nobody assigned, the
//       guarded files by hash and, in a git repository, the paths outside the
//       places subagents write (openspec/changes/, the work folder, the guide,
//       the target root) that git now reports and did not at the start. The
//       person's canvas edits move into the snapshot (they are theirs), so an
//       archive right after a check moves files the snapshot holds as they are
//   node wave.mjs merge <name> --into <artifact> --parts <file> [--into ... --parts ...] [--root DIR]
//       while other tasks still run: checks, merges the part files of the
//       tasks that returned with merge.mjs --clean, and takes the merged
//       artifacts into the snapshot. Parts are files, never a folder (another
//       task may still be writing there), except for walkthrough.md: its parts
//       go in one call as their folder, once every walkthrough task of that
//       change has returned, because the rows of one merge for an entry point
//       replace the rows it had (two checkers of a shared handler add up only
//       within one merge). An artifact is merged only if it is still as the
//       snapshot has it, and the snapshot then holds the bytes merge wrote, so
//       a write by someone else just before or after the merge stays reported.
//   node wave.mjs accept <name> <path> [<path> ...] [--root DIR]
//       right after the orchestrator wrote guarded files itself while tasks
//       still run (a tick, a question, an archive, a script that writes one):
//       takes those files into the snapshot. Name files; two folders are
//       allowed, for an archive: a change folder takes only the files the
//       archive moved unchanged (and covers the archived copy for git), and a
//       folder under openspec/specs/ only its spec.md files. Never the source
//       code, the config or a folder that holds more than one change. Run check
//       right before such a write: a path that changed before it was someone else's.
//   node wave.mjs keep <name> <path> [<path> ...] [--root DIR]
//       after the person decided to keep a change nobody assigned (they edited
//       openspec/config.yaml, a source file, a review.md outside the canvas):
//       takes those paths into the snapshot, source and config too
//   node wave.mjs end <name> [--into <artifact> --parts <file-or-folder> ...] [--root DIR]
//       when every task has returned: checks, merges (folders allowed) and
//       removes the snapshot. A part that is gone (merged by an earlier try
//       that stopped) is listed under notFound, not a failure.
//
// The canvas edits the person makes in review.md meanwhile are theirs (listed
// under `canvas`, never a problem), as with gate.mjs guard. A path that changed
// and that nobody named stops merge and end: nothing is merged then, the
// snapshot stays, and the orchestrator asks the person. accept and keep take
// the paths they name in any case and list the others, which stay reported.
// When git worked at the start and fails now, or its list of the start is
// gone, that is a problem too (the files outside the guarded ones went unseen).
//
// Known limit, as with comparing git status by hand: a file outside the
// assigned places that git already reported at the start can change unseen.
//
// Prints { ok, ... , next } as JSON; exit code 0 when ok, 1 when something
// changed or a merge failed, 2 on bad usage.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { guardSave, guardTake, guardDrop, guardSnapshot, openWaves, configValue, cleanValue, sourceFiles, nextSteps, language } from './gate.mjs';
import { merge } from './merge.mjs';

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const FOLD = process.platform === 'win32' || process.platform === 'darwin';
const fold = (p) => (FOLD ? p.toLowerCase() : p);
const rel = (p) => String(p).replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
const gitFile = (root, name) => guardSnapshot(root, name).replace(/\.json$/, '.git.json');
const badName = (name) => ({ ok: false, problems: [`not a wave name: ${name} (letters, digits and hyphens)`] });
// A repository path as the guard writes it, from what the person or a task typed.
const repoPath = (root, p) => rel(path.relative(path.resolve(root), path.resolve(root, String(p))).split(path.sep).join('/'));

function git(root, args) {
  // --no-optional-locks: a status during someone's commit never holds index.lock.
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
}

// Files the system or an indexer drops into any folder: never a subagent's work.
const NOISE = /(^|\/)(desktop\.ini|thumbs\.db|\.ds_store)$/i;

// The paths git reports as changed or untracked under `root` (relative to it,
// also when the repository's top is above it); null outside a git repository
// (or without git); { error } when git is there and fails (on Windows, a
// folder of another user gives "dubious ownership").
export function gitChanges(root) {
  let out;
  let prefix;
  try {
    prefix = git(root, ['rev-parse', '--show-prefix']).trim();
    out = git(root, ['status', '--porcelain', '--untracked-files=all', '-z', '--', '.']);
  } catch (error) {
    if (error.code === 'ENOENT' || /not a git repository/i.test(String(error.stderr ?? ''))) return null;
    return { error: String(error.stderr ?? error.message).trim().split(/\r?\n/)[0] || error.message };
  }
  const paths = new Set();
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const p = rel(entry.slice(3));
    // Under the root by the pathspec; a prefix in another letter case (Windows) still matches,
    // and a path that does not is kept whole, so it is reported rather than lost.
    const local = fold(p).startsWith(fold(prefix)) ? p.slice(prefix.length) : p;
    if (!NOISE.test(local)) paths.add(local);
    // A rename or copy is followed by its old path.
    if (/^(?:[RC].|.[RC])/.test(entry)) i += 1;
  }
  return [...paths].sort();
}

// Where subagents write by assignment: the active changes' folders, the work
// folder, the guide, the local records and the target root. With the target
// root "." (or none), every path outside openspec/ and the top-level dot
// folders (.github, .vscode, .agents...) counts as the target's. Guarded files
// are compared by hash, not here.
function assigned(root) {
  const target = fold(rel(cleanValue(configValue(root, 'Target root', '') ?? '')));
  const places = ['openspec/changes/', 'openspec/spec-relay/work/', 'openspec/spec-relay/local/', 'openspec/spec-relay/guide/'];
  return (p) => {
    const f = fold(p);
    if (places.some((d) => f.startsWith(d)) && !f.startsWith('openspec/changes/archive/')) return true;
    if (target === '' || target === '.') return !f.startsWith('openspec/') && !f.startsWith('.');
    return f === target || f.startsWith(`${target}/`);
  };
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? fallback; } catch { return fallback; }
}

const gitShown = (root, name) => path.relative(root, gitFile(root, name)).split(path.sep).join('/');

// The git paths that are new since the start and lie outside the assigned places.
function outside(root, name, alsoGuarded = []) {
  const before = readJson(gitFile(root, name), null);
  const now = gitChanges(root);
  if (!Array.isArray(before)) {
    // Outside a repository there is no list; inside one, a missing list means nothing outside was compared.
    if (now === null) return { list: [], git: false };
    return { list: [], git: true, problem: `the git list of wave ${name} (${gitShown(root, name)}) is missing, so the files outside the guarded ones were not compared: run git status with the person, and end the wave once they decided` };
  }
  if (!Array.isArray(now)) return { list: [], git: true, problem: `git status worked when the wave started and fails now${now?.error ? ` (${now.error})` : ''}, so the files outside the guarded ones were not compared: fix git, or run git status yourself and then delete ${gitShown(root, name)} to go on without it` };
  const had = new Set(before.map((e) => fold(e)));
  const ok = assigned(root);
  // The snapshot's paths (and the guarded files added since) are compared by hash already.
  const guarded = new Set([...Object.keys(readJson(guardSnapshot(root, name), {})), ...alsoGuarded].map(fold));
  const list = now.filter((p) => !had.has(fold(p)) && !ok(p) && !guarded.has(fold(p)));
  return { list, git: true, now, before };
}

function saveGit(root, name, paths) {
  try { fs.writeFileSync(gitFile(root, name), `${JSON.stringify([...new Set(paths)].sort())}\n`); return null; } catch (error) { return `could not write the git list of wave ${name}: ${error.message}`; }
}

export function start(root, name) {
  if (!NAME.test(name)) return badName(name);
  const open = openWaves(root);
  if (open.length) {
    return { ok: false, open, problems: [`wave ${open.join(', ')} is still open: a task you start now joins it. Run wave.mjs check ${open[0]}, and end ${open[0]} once every task of it has returned (after a compaction or a resumed session, ask which subagents still run first); never start another wave over it`] };
  }
  const paths = gitChanges(root);
  if (paths && !Array.isArray(paths)) return { ok: false, problems: [`git status fails here (${paths.error}), so the files outside the guarded ones could not be compared during the wave: fix git first (for "dubious ownership", the person runs the git config --global --add safe.directory command git prints)`] };
  const saved = guardSave(root, name);
  if (!saved.ok) return saved;
  const failed = paths ? saveGit(root, name, paths) : (fs.rmSync(gitFile(root, name), { force: true }), null);
  if (failed) return { ok: false, problems: [failed] };
  return { ...saved, git: paths !== null };
}

export function list(root) {
  const open = openWaves(root).map((n) => ({ name: n, started: new Date(fs.statSync(guardSnapshot(root, n)).mtimeMs).toISOString() }));
  return { ok: true, open, ...(open.length ? { note: 'a wave is open: ask which subagents still run (the host lists them) before you check, end or start anything' } : {}) };
}

// Folders too wide to name as one's own write: each holds the config or many changes.
const WIDE = new Set(['openspec', 'openspec/changes', 'openspec/changes/archive', 'openspec/specs', 'openspec/spec-relay']);

const sha256 = (file) => { try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; } };

// The paths an own write may cover: { problems, own(path, { guard }) }. With
// `guard`, for the guarded files: the files named, the files of a named change
// folder that an archive moved unchanged (gone, with an archived copy of the
// same bytes), and the spec.md files under a named openspec/specs/ folder.
// Without it, for git's list: whatever is under a named folder, and a change
// folder's archived copy. `kept`: the person decided, so the source code and
// the config may be named too (files only, never the whole repository).
function ownPaths(root, name, list, { kept = false } = {}) {
  const problems = [];
  const sources = kept ? [] : (sourceFiles(root) ?? []).map(fold);
  const files = [];
  const changes = [];
  const specs = [];
  for (const raw of list) {
    const p = repoPath(root, raw);
    if (!p || p === '.' || p.split('/').includes('..')) { problems.push(`not a path inside the repository: ${raw}`); continue; }
    const f = fold(p);
    if (WIDE.has(f) || 'openspec/config.yaml'.startsWith(`${f}/`)) { problems.push(`${p} holds the config or many changes: name the files${kept ? '' : ' or the one change folder you archived'}`); continue; }
    if (!kept && (f === 'openspec/config.yaml' || sources.some((s) => s === f || s.startsWith(`${f}/`)))) {
      problems.push(`${p} holds the source code or the person's settings, which the orchestrator never writes; when the person decided to keep a change there, run wave.mjs keep`);
      continue;
    }
    const change = !kept && f.match(/^openspec\/changes\/([^/]+)$/)?.[1];
    if (change) { changes.push({ dir: f, name: change }); continue; }
    if (!kept && f.startsWith('openspec/specs/') && (isFolder(root, p) || !/\.md$/.test(f))) { specs.push(f); continue; }
    if (isFolder(root, p)) { problems.push(`${p} is a folder: name each file ${kept ? 'the person decided to keep' : 'you wrote (folders: a change folder or one under openspec/specs/, for an archive)'}`); continue; }
    files.push(f);
  }
  const before = readJson(guardSnapshot(root, name), {});
  const archiveDir = path.join(root, 'openspec/changes/archive');
  const archivedCopies = (change) => { try { return fs.readdirSync(archiveDir).filter((d) => fold(d).match(/^\d{4}-\d{2}-\d{2}-(.+)$/)?.[1] === change); } catch { return []; } };
  const underChange = (f) => changes.find((c) => f.startsWith(`${c.dir}/`));
  const own = (file, { guard = false } = {}) => {
    const f = fold(file);
    if (files.includes(f)) return true;
    if (guard) {
      if (specs.some((d) => f.startsWith(`${d}/`)) && /(^|\/)spec\.md$/.test(f)) return true;
      const c = underChange(f);
      if (!c || fs.existsSync(path.join(root, file))) return false;
      const key = Object.keys(before).find((k) => fold(k) === f);
      const rest = file.slice(c.dir.length + 1);
      return Boolean(key) && archivedCopies(c.name).some((d) => sha256(path.join(archiveDir, d, rest)) === before[key]);
    }
    if (specs.some((d) => f.startsWith(`${d}/`)) || underChange(f)) return true;
    const m = f.match(/^openspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-([^/]+)\//);
    return Boolean(m && changes.some((c) => c.name === m[1]));
  };
  return { problems, own };
}

// Compares with the snapshot and git; `own` names the paths the orchestrator
// wrote itself (none for a plain check). With `take`, those move into the
// snapshot (`set`: the hash to store for a path, see guardTake).
// `take` 'canvas' (a check) moves only the person's canvas edits in, so an
// archive right after it carries them as the snapshot does.
function compare(root, name, own = () => false, take = false, set = {}) {
  const guard = guardTake(root, name, (f) => own(f, { guard: true }), { dry: !take, set });
  if (guard.problems) return guard;
  const out = outside(root, name, [...(guard.added ?? []), ...(guard.taken ?? [])]);
  const strangers = out.list.filter((p) => !own(p));
  // Own paths are taken in any case; a stranger stays out of the list, so it keeps being reported.
  const saved = take === true && out.now ? saveGit(root, name, strangers.length ? [...out.before, ...out.now.filter((p) => own(p))] : out.now) : null;
  const gitProblem = out.problem ?? saved ?? undefined;
  const ok = guard.ok && strangers.length === 0 && !gitProblem;
  return { ok, guard, outside: strangers, git: out.git, gitProblem };
}

function report(root, result, extra = {}, agent = []) {
  const { guard, outside: strangers } = result;
  const body = {
    ok: result.ok,
    ...(guard.changed.length + guard.added.length + guard.removed.length ? { changed: guard.changed, added: guard.added, removed: guard.removed } : {}),
    ...(strangers.length ? { outside: strangers } : {}),
    ...(guard.canvas?.length ? { canvas: guard.canvas } : {}),
    ...(result.gitProblem ? { problems: [result.gitProblem] } : {}),
    ...(result.git ? {} : { note: 'not a git repository (or no git): only the guarded files were compared' }),
    ...extra,
  };
  // The person hears only about paths nobody assigned; a merge's own problems are the agent's.
  const strangersOk = guard.ok && strangers.length === 0;
  const forNext = { ok: strangersOk, ...(strangersOk ? {} : { changed: [...guard.changed, ...strangers], added: guard.added, removed: guard.removed }), canvas: guard.canvas, problems: [...(result.gitProblem ? [result.gitProblem] : []), ...agent] };
  return { ...body, next: nextSteps('guard', forNext, language(root)) };
}

export function check(root, name) {
  if (!NAME.test(name)) return badName(name);
  const result = compare(root, name, () => false, 'canvas');
  if (result.problems) return result;
  return report(root, result);
}

const isFolder = (root, p) => { try { return fs.statSync(path.resolve(root, p)).isDirectory(); } catch { return false; } };
const isWalkthrough = (into) => /(^|[\\/])walkthrough\.md$/i.test(into);

// One merge per artifact: parts named under the same --into twice go in one call
// (rows of one walkthrough entry point add up only within one merge).
function coalesce(root, pairs) {
  const byInto = new Map();
  for (const { into, parts } of pairs) {
    const key = fold(repoPath(root, into));
    if (!byInto.has(key)) byInto.set(key, { into, parts: [] });
    byInto.get(key).parts.push(...parts);
  }
  return [...byInto.values()];
}

const exists = (root, p) => { try { fs.statSync(path.resolve(root, p)); return true; } catch { return false; } };

// `expected(into)`: the hash merge.mjs must read (see merge's `expect`).
function runMerges(root, pairs, { midWave, expected }) {
  return coalesce(root, pairs).map(({ into, parts: named }) => {
    // A part that is gone was merged and cleaned by an earlier try (or is mistyped: then the gate finds its rows missing).
    const notFound = named.filter((p) => !exists(root, p));
    const parts = named.filter((p) => exists(root, p));
    if (parts.length === 0) return { ok: true, into, skipped: true, notFound };
    if (midWave && isWalkthrough(into) && !parts.every((p) => isFolder(root, p))) {
      return { ok: false, into, notFound, problems: [`${into}: merge the walkthrough parts of this change in one call, as their folder, once every walkthrough task of it has returned (the rows of one merge for an entry point replace the rows it had)`] };
    }
    const folder = midWave && !isWalkthrough(into) && parts.find((p) => isFolder(root, p));
    if (folder) return { ok: false, into, notFound, problems: [`${folder} is a folder: while tasks still run, merge the part files of the tasks that returned, by name (wave.mjs end merges folders)`] };
    return { into, notFound, ...merge(root, { into, parts, clean: true, expect: expected(into) }) };
  });
}

function mergeAndTake(root, name, pairs, { midWave, end }) {
  if (!NAME.test(name)) return badName(name);
  // Nothing is written while something nobody assigned changed: the person decides first.
  const first = compare(root, name);
  if (first.problems) return first;
  if (!first.ok) return report(root, first, { merged: [], note: 'nothing merged: decide about the changes listed first' });
  // Each artifact is merged only from the bytes the snapshot holds (or, for a
  // guarded one not written yet, only while it does not exist).
  const before = readJson(guardSnapshot(root, name), {});
  const key = (into) => Object.keys(before).find((k) => fold(k) === fold(repoPath(root, into)));
  const expected = (into) => {
    const k = key(into);
    if (k) return before[k];
    return exists(root, into) ? undefined : null;
  };
  const merged = runMerges(root, pairs, { midWave, expected });
  // Only what merged is taken, at the hash of the bytes merge wrote.
  const done = merged.filter((m) => m.ok && !m.skipped);
  const set = {};
  for (const m of done) set[key(m.into) ?? repoPath(root, m.into)] = m.sha256;
  const targets = done.map((m) => fold(repoPath(root, m.into)));
  const taken = compare(root, name, (f) => targets.includes(fold(f)), true, set);
  if (taken.problems) return taken;
  const ok = taken.ok && merged.every((m) => m.ok);
  if (end && ok) { guardDrop(root, name); fs.rmSync(gitFile(root, name), { force: true }); }
  const brief = merged.map((m) => ({ ok: m.ok, ...(m.into ? { into: m.into } : {}), ...(m.rows !== undefined ? { rows: m.rows, added: m.added, replaced: m.replaced } : {}), ...(m.skipped ? { skipped: true } : {}), ...(m.notFound?.length ? { notFound: m.notFound } : {}), ...(m.dropped ? { dropped: m.dropped, droppedNote: m.note } : {}), ...(m.problems?.length ? { problems: m.problems } : {}) }));
  const failed = merged.filter((m) => !m.ok).flatMap((m) => (m.problems ?? []).map((p) => `merge ${m.into ?? ''}: ${p}`));
  const notFound = merged.flatMap((m) => m.notFound ?? []);
  const extra = { merged: brief, ...(notFound.length ? { notFound, notFoundNote: 'these parts are gone: merged by an earlier try, or mistyped (then the gate finds their rows missing)' } : {}) };
  return { ...report(root, { ...taken, ok }, extra, failed), ...(end && ok ? { ended: true } : {}) };
}

export function mergeParts(root, name, pairs) {
  return mergeAndTake(root, name, pairs, { midWave: true, end: false });
}

export function end(root, name, pairs = []) {
  if (pairs.length === 0) {
    if (!NAME.test(name)) return badName(name);
    const result = compare(root, name);
    if (result.problems) return result;
    if (result.ok) { guardDrop(root, name); fs.rmSync(gitFile(root, name), { force: true }); }
    return { ...report(root, result), ...(result.ok ? { ended: true } : {}) };
  }
  return mergeAndTake(root, name, pairs, { midWave: false, end: true });
}

function take(root, name, list, kept) {
  if (!NAME.test(name)) return badName(name);
  if (list.length === 0) return { ok: false, problems: [kept ? 'name the paths the person decided to keep' : 'name the paths you wrote yourself'] };
  const { problems, own } = ownPaths(root, name, list, { kept });
  if (problems.length) return { ok: false, problems };
  const taken = compare(root, name, own, true);
  if (taken.problems) return taken;
  return report(root, taken, { taken: taken.guard.taken });
}

export const accept = (root, name, list) => take(root, name, list, false);
export const keep = (root, name, list) => take(root, name, list, true);

export function main(argv) {
  const [command, name, ...rest] = argv;
  let root = process.cwd();
  const pairs = [];
  const paths = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    const value = rest[i + 1];
    if (arg === '--root' && value !== undefined) { root = value; i += 1; continue; }
    if (arg === '--into' && value !== undefined) { pairs.push({ into: value, parts: [] }); i += 1; continue; }
    if (arg === '--parts' && value !== undefined && pairs.length) { pairs.at(-1).parts.push(value); i += 1; continue; }
    if (arg.startsWith('--')) return usage();
    paths.push(arg);
  }
  if (command === 'list' && !pairs.length && (!name || name === '--root')) {
    const listRoot = name === '--root' ? rest[0] : root;
    if (!listRoot) return usage();
    console.log(JSON.stringify(list(listRoot), null, 2));
    return 0;
  }
  if (!name || name.startsWith('--')) return usage();
  if (pairs.some((p) => p.parts.length === 0)) return usage();
  if (!fs.existsSync(path.join(root, 'openspec'))) {
    console.error(`wave: no openspec/ folder in ${path.resolve(root)}. Run this from the repository root or pass --root DIR.`);
    return 2;
  }
  let result;
  if (command === 'start' && !pairs.length && !paths.length) result = start(root, name);
  else if (command === 'check' && !pairs.length && !paths.length) result = check(root, name);
  else if (command === 'merge' && pairs.length && !paths.length) result = mergeParts(root, name, pairs);
  else if (command === 'accept' && !pairs.length && paths.length) result = accept(root, name, paths);
  else if (command === 'keep' && !pairs.length && paths.length) result = keep(root, name, paths);
  else if (command === 'end' && !paths.length) result = end(root, name, pairs);
  else return usage();
  console.log(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

function usage() {
  console.error([
    'Usage: node wave.mjs start NAME',
    '       node wave.mjs list',
    '       node wave.mjs check NAME',
    '       node wave.mjs merge NAME --into ARTIFACT --parts PART_FILE [--parts ...] [--into ... --parts ...]',
    '       node wave.mjs accept NAME PATH [PATH ...]',
    '       node wave.mjs keep NAME PATH [PATH ...]',
    '       node wave.mjs end NAME [--into ARTIFACT --parts PART_FILE_OR_FOLDER ...]',
    '       (each also takes --root DIR)',
  ].join('\n'));
  return 2;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
