#!/usr/bin/env node
// Sets up spec-relay in the repository being migrated:
//   1. writes migration/kit.json, the migration's settings (config.mjs)
//   2. copies the kit's documents to fill in: migration/plan.md,
//      migration/design.md and migration/survey/*.md
//   3. copies the scenario tools to tests/bdd/ and makes migration/features/
//      (bdd.mjs init), then installs them there with `npm ci`
// Without --apply it only prints the plan. It never overwrites a file that is
// already there; a second run adds what is missing and records the kit
// version. Settings given again on the command line replace those in kit.json.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, DEFAULTS, EFFORTS, KIT_ROOT, KIT_VERSION, OLD_SYSTEM, ROLES, configProblem, folder, readConfig, withRoles } from './config.mjs';
import { findNpm, runCommand } from './command.mjs';
import { checkInstallation } from './inventory/index.mjs';
import { init as initBdd } from './bdd.mjs';
import { invokedDirectly } from './util.mjs';

const USAGE = `Usage: node scripts/setup.mjs [--target DIR] --source-language LANG --target-language LANG
         --target-root DIR [--source-root DIR] [--language ja|en] [--parallel N]
         [--subagent-model ID] [--analyst-model ID] [--checker-model ID] [--reviewer-model ID] [--implementer-model ID]
         [--subagent-effort E] [--analyst-effort E] [--checker-effort E] [--reviewer-effort E] [--implementer-effort E]
         [--old-system runs|partly|none|unknown] [--hooks on|off] [--skip-install] [--apply]

  --target           repository being migrated (default: current directory)
  --source-language  language of the existing code, e.g. "C#"
  --target-language  language of the new code, e.g. "TypeScript"
  --source-root      folder of the existing code, relative to --target (default: .)
  --target-root      folder for the new code, relative to --target
  --language         default display language for doctor (--lang overrides) and value saved in
                     migration/kit.json; templates, HTML pages, canvas, finish.md and Gherkin
                     are currently Japanese only (default: ja)
  --parallel         subagents at once, 1-32 (default: 4; Copilot Business allows 16)
  --subagent-model   model of every subagent: a model id as Copilot names it, or session (default:
                     the kit names no model, so Copilot's /subagents setting or the session's model)
  --analyst-model, --checker-model, --reviewer-model, --implementer-model   model of one role
  --subagent-effort  reasoning effort of every subagent: ${EFFORTS.join(', ')} or session
                     (default: session; the reviewer's default is high)
  --analyst-effort, --checker-effort, --reviewer-effort, --implementer-effort   effort of one role
  --old-system       whether a test copy of the old system can run: runs, partly (some screens
                     or jobs only), none, unknown (default; the survey must settle it)
  --hooks            on: the plugin hook denies the edits docs/SAFEGUARDS.md lists (default: off)
  --skip-install     do not run npm ci in tests/bdd/ (for tests)
  --apply            make the changes; without it only the plan is printed`;

class UsageError extends Error {}
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const RESERVED_TOP = ['migration', 'tests', '.github', '.agents', '.git', 'node_modules'];

export function parseArgs(argv) {
  const opts = { target: process.cwd(), apply: false, skipInstall: false, given: {} };
  const keys = {
    '--target': 'target', '--source-language': 'sourceLanguage', '--target-language': 'targetLanguage',
    '--source-root': 'sourceRoot', '--target-root': 'targetRoot', '--language': 'language', '--parallel': 'parallel',
    '--subagent-model': 'subagentModel', '--subagent-effort': 'subagentEffort', '--hooks': 'hooks', '--old-system': 'oldSystem',
    ...Object.fromEntries(ROLES.flatMap((role) => [[`--${role}-model`, `${role}Model`], [`--${role}-effort`, `${role}Effort`]])),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--skip-install') opts.skipInstall = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (keys[arg]) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      i += 1;
      if (keys[arg] === 'target') opts.target = value; else opts.given[keys[arg]] = value;
    } else throw new UsageError(`unknown option: ${arg}`);
  }
  opts.target = path.resolve(opts.target);
  return opts;
}

// Whether version a ("1.2.3") is later than b.
function newer(a, b) {
  const parse = (v) => (/^\d+\.\d+\.\d+/.test(String(v ?? '')) ? String(v).split('.').slice(0, 3).map((n) => parseInt(n, 10)) : null);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// The settings to write: what kit.json holds, then what was given now.
export function settings(opts, existing = readConfig(opts.target)) {
  const g = opts.given;
  // Written over, a broken file would lose the person's settings.
  const broken = configProblem(opts.target);
  if (broken) throw new UsageError(`${broken}. Nothing was changed: ask the person to correct the file (or to restore it from git), then run setup again`);
  if (existing && newer(existing.kit, KIT_VERSION)) {
    throw new UsageError(`spec-relay ${existing.kit} set this repository up, a newer kit than this one (${KIT_VERSION}): update the kit (the plugin) instead of running this setup`);
  }
  const out = withRoles({ ...DEFAULTS, ...(existing ?? {}) });
  for (const key of ['sourceLanguage', 'targetLanguage', 'sourceRoot', 'targetRoot', 'language', 'hooks', 'oldSystem']) if (g[key] !== undefined) out[key] = g[key];
  if (g.parallel !== undefined) out.parallel = g.parallel;
  for (const role of ROLES) {
    const model = g[`${role}Model`] ?? g.subagentModel;
    if (model !== undefined) out.models[role] = model.trim().toLowerCase() === 'session' ? 'session' : model.trim();
    const effort = g[`${role}Effort`] ?? g.subagentEffort;
    if (effort !== undefined) out.efforts[role] = effort.trim().toLowerCase();
  }
  for (const [flag, key] of [['--source-language', 'sourceLanguage'], ['--target-language', 'targetLanguage'], ['--target-root', 'targetRoot']]) {
    if (!String(out[key] ?? '').trim()) throw new UsageError(`${flag} is required`);
  }
  for (const key of ['sourceLanguage', 'targetLanguage', 'sourceRoot', 'targetRoot']) {
    if (/[\r\n]/.test(out[key])) throw new UsageError(`${key} must be one line`);
    out[key] = String(out[key]).trim();
  }
  if (!['ja', 'en'].includes(out.language)) throw new UsageError('--language must be ja or en');
  const n = Number(out.parallel);
  if (!/^\d+$/.test(String(out.parallel)) || n < 1 || n > 32) throw new UsageError('--parallel must be a whole number from 1 to 32');
  out.parallel = n;
  out.hooks = String(out.hooks).trim().toLowerCase();
  // The values the hook also reads as on or off (config.mjs hooksOn), from a hand-edited kit.json.
  if (['true', 'yes', 'enforce'].includes(out.hooks)) out.hooks = 'on';
  if (['false', 'no'].includes(out.hooks)) out.hooks = 'off';
  if (!['on', 'off'].includes(out.hooks)) throw new UsageError('--hooks must be on or off');
  out.oldSystem = String(out.oldSystem).trim().toLowerCase();
  if (!OLD_SYSTEM.includes(out.oldSystem)) throw new UsageError(`--old-system must be one of ${OLD_SYSTEM.join(', ')}`);
  for (const role of ROLES) {
    // A value the person did not give now came from a hand-edited kit.json: name it there.
    const where = (kind, flag) => (g[`${role}${kind}`] ?? g[`subagent${kind}`]) !== undefined ? `--${flag}` : `${CONFIG} ${kind.toLowerCase()}s.${role}`;
    if (!/^[^\r\n#{}"'`]{1,80}$/.test(out.models[role])) throw new UsageError(`${where('Model', `${role}-model`)} must be a model name on one line, or "session"`);
    out.efforts[role] = String(out.efforts[role]).trim().toLowerCase();
    if (![...EFFORTS, 'session'].includes(out.efforts[role])) throw new UsageError(`${where('Effort', `${role}-effort`)} must be one of ${EFFORTS.join(', ')} or session`);
  }
  for (const key of ['sourceRoot', 'targetRoot']) {
    const flag = key === 'sourceRoot' ? '--source-root' : '--target-root';
    if (path.isAbsolute(out[key]) || /^([A-Za-z]:|[\\/])/.test(out[key]) || out[key].split(/[\\/]/).includes('..')) throw new UsageError(`${flag} must be a relative path inside --target`);
    for (const part of folder(out[key]).split('/').filter(Boolean)) {
      if (/[<>:"|?*]/.test(part) || /[. ]$/.test(part) || WINDOWS_RESERVED.test(part)) throw new UsageError(`${flag} contains a name Windows cannot use: "${part}"`);
    }
    out[key] = folder(out[key]) || '.';
  }
  const source = out.sourceRoot === '.' ? [] : out.sourceRoot.split('/');
  const target = out.targetRoot.split('/');
  if (out.targetRoot === '.' || RESERVED_TOP.includes(target[0].toLowerCase())) throw new UsageError(`--target-root must be a new folder, not the repository itself or ${RESERVED_TOP.join(', ')}`);
  const within = (a, b) => a.length <= b.length && a.every((p, i) => p.toLowerCase() === b[i].toLowerCase());
  if (source.length && (within(source, target) || within(target, source))) throw new UsageError('--target-root and --source-root must not contain each other (only --source-root . may contain the target)');
  if (source.length && RESERVED_TOP.slice(0, 2).includes(source[0].toLowerCase())) throw new UsageError('--source-root must not be migration/ or tests/: the kit writes there');
  delete out.kit;
  return { kit: KIT_VERSION, ...out };
}

function listFiles(dir, base = dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]));
}

// What setup would do: { config, create: [paths], keep: [paths], notes: [] }.
export function plan(opts) {
  const config = settings(opts);
  const create = [];
  const keep = [];
  const add = (rel) => (fs.existsSync(path.join(opts.target, rel)) ? keep : create).push(rel);
  add(CONFIG);
  // init (bdd.mjs) also appends missing machine-local lines.
  add('migration/.gitignore');
  for (const rel of listFiles(path.join(KIT_ROOT, 'templates', 'migration'))) add(`migration/${rel}`);
  for (const rel of listFiles(path.join(KIT_ROOT, 'templates', 'bdd')).filter((r) => !r.startsWith('node_modules/'))) add(`tests/bdd/${rel}`);
  const notes = [];
  if (fs.existsSync(path.join(opts.target, 'migration/analysis/config.json'))) {
    try {
      const issue = checkInstallation(opts.target);
      if (issue) notes.push(issue);
    } catch (error) { notes.push(error.message); }
  }
  const ignore = path.join(opts.target, 'migration', '.gitignore');
  if (fs.existsSync(ignore)) {
    try {
      if (!fs.readFileSync(ignore, 'utf8').includes('.local/')) notes.push('migration/.gitignore will have .local/ and .work/ appended');
    } catch { /* reported when applied */ }
  }
  if (fs.existsSync(path.join(opts.target, 'openspec', 'config.yaml'))) notes.push('openspec/ from spec-relay 0.x is here. This kit does not read it and changes nothing in it; see docs/UPGRADING.md of the kit.');
  if (config.sourceRoot !== '.' && !fs.existsSync(path.join(opts.target, config.sourceRoot))) notes.push(`the source root ${config.sourceRoot}/ does not exist`);
  return { config, create, keep, notes };
}

// Whether tests/bdd/node_modules already holds every package of tests/bdd's
// lockfile at its version (npm's own record, node_modules/.package-lock.json),
// so that a run of setup that only changes settings (a model, the old system)
// does not reinstall them: npm ci deletes node_modules first, which takes
// minutes and fails on Windows while a run holds a file there.
export function installed(target) {
  const read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(target, 'tests', 'bdd', rel), 'utf8')); } catch { return null; } };
  const lock = read('package-lock.json');
  const have = read('node_modules/.package-lock.json');
  if (!lock?.packages || !have?.packages) return false;
  const wanted = Object.entries(lock.packages).filter(([key]) => key.startsWith('node_modules/'));
  // An optional package (one for another operating system) may be absent.
  return wanted.length > 0 && wanted.every(([key, value]) => (value.optional && !have.packages[key])
    || (have.packages[key]?.version === value.version && fs.existsSync(path.join(target, 'tests', 'bdd', key, 'package.json'))));
}

function install(target) {
  const npm = findNpm();
  if (!npm) return 'npm was not found: install Node.js (winget install OpenJS.NodeJS.LTS) and open a new terminal';
  const r = runCommand(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: path.join(target, 'tests', 'bdd'), stdio: 'inherit', timeout: 15 * 60 * 1000 });
  if (r.notFound) return 'npm was not found: install Node.js (winget install OpenJS.NodeJS.LTS) and open a new terminal';
  if (r.error || r.status !== 0) return `npm ci in tests/bdd/ failed (${r.error?.message ?? `exit code ${r.status}`}); fix what npm printed above and run setup again`;
  return null;
}

export function apply(opts, p = plan(opts)) {
  const { config } = p;
  fs.mkdirSync(path.join(opts.target, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(opts.target, CONFIG), `${JSON.stringify(config, null, 2)}\n`);
  const copyTree = (from, to) => {
    for (const rel of listFiles(from)) {
      const dst = path.join(to, rel);
      if (fs.existsSync(dst)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(from, rel), dst);
    }
  };
  copyTree(path.join(KIT_ROOT, 'templates', 'migration'), path.join(opts.target, 'migration'));
  initBdd(opts.target);
  if (opts.skipInstall || installed(opts.target)) return null;
  return install(opts.target);
}

export function main(argv) {
  let opts;
  let p;
  try {
    opts = parseArgs(argv);
    if (opts.help) { console.log(USAGE); return 0; }
    p = plan(opts);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`setup: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  console.log(`spec-relay ${KIT_VERSION} in ${opts.target}`);
  console.log(`  ${p.config.sourceLanguage} (${p.config.sourceRoot}/) -> ${p.config.targetLanguage} (${p.config.targetRoot}/), language ${p.config.language} (doctor default), ${p.config.parallel} subagent(s) at once, hooks ${p.config.hooks}, old system: ${p.config.oldSystem}`);
  console.log(`  subagents (model / effort): ${ROLES.map((role) => `${role} ${p.config.models[role]} / ${p.config.efforts[role]}`).join(', ')}`);
  for (const rel of p.create) console.log(`  create ${rel}`);
  if (p.keep.length) console.log(`  keep ${p.keep.length} file(s) already there${p.keep.includes(CONFIG) ? ` (${CONFIG} is updated with the settings above)` : ''}`);
  for (const n of p.notes) console.log(`  note: ${n}`);
  if (!opts.apply) { console.log('Nothing was changed. Run again with --apply to make these changes.'); return 0; }
  const already = !opts.skipInstall && installed(opts.target);
  const problem = apply(opts, p);
  if (problem) { console.error(`setup: ${problem}`); return 1; }
  if (already) console.log('  tests/bdd/ already has the scenario tools its lockfile names: npm ci was not run again.');
  console.log(`Done. Commit migration/ and tests/bdd/ (tests/bdd/node_modules/ stays out of git).${opts.skipInstall ? ' tests/bdd/ was not installed (--skip-install): run npm ci there.' : ''}`);
  return 0;
}

if (invokedDirectly(import.meta.url)) process.exitCode = main(process.argv.slice(2));
