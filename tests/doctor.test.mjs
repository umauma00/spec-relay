import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  main, parseVersion, compareVersions, toolchainFor, checkNode, checkTools,
  checkGit, checkTarget, checkClient, checkPowershell, TRIAL_RECORD, TRIAL_DIR, KIT_ROOT,
} from '../scripts/doctor.mjs';
import { main as setup } from '../scripts/setup.mjs';
import { findCommand } from '../scripts/command.mjs';
import { tempDir, write, quiet } from './helpers.mjs';

const en = { lang: 'en', t: (_ja, english) => english };
const ja = { lang: 'ja', t: (japanese) => japanese };

// A machine where every tool is present and current, unless a test says otherwise.
const tools = (answers = {}) => (name, args) => {
  const key = `${name} ${args.join(' ')}`;
  if (key in answers) return answers[key];
  const defaults = {
    'git --version': { found: true, status: 0, stdout: 'git version 2.47.0\n' },
    'git rev-parse --show-toplevel': { found: true, status: 0, stdout: '' },
    'git status --porcelain': { found: true, status: 0, stdout: '' },
    'copilot --version': { found: true, status: 0, stdout: 'GitHub Copilot CLI 1.0.109\n' },
    'npm --version': { found: true, status: 0, stdout: '10.9.0\n' },
  };
  return defaults[key] || { found: false, status: null, stdout: '', stderr: '' };
};

function machine(_dir, extra = {}) {
  return {
    exec: tools(),
    trackedModules: () => [],
    home: tempDir('spec-relay-home-'),
    samePath: () => true,
    machine: 'test-machine',
    // No PowerShell processes per test on Windows CI.
    executionPolicy: () => [],
    ...extra,
  };
}

// Runs doctor and returns its exit code and parsed JSON (or text).
async function doctor(argv, overrides) {
  const out = [];
  const { log, error } = console;
  console.log = (line) => out.push(String(line)); console.error = (line) => out.push(String(line));
  try {
    const code = await main(argv, overrides);
    const text = out.join('\n');
    let json = null;
    try { json = JSON.parse(text); } catch { /* text output */ }
    return { code, text, json };
  } finally { console.log = log; console.error = error; }
}

const byId = (json, id) => json.checks.find((c) => c.id === id);
const SETUP = ['--source-language', 'C#', '--target-language', 'TypeScript', '--source-root', 'src', '--target-root', 'ts', '--skip-install', '--apply'];

function setUpRepo(args = SETUP) {
  const dir = tempDir();
  write(dir, 'src/Invoice.cs', 'class Invoice {}\n');
  assert.equal(quiet(() => setup(['--target', dir, ...args])), 0);
  return dir;
}

// What npm ci puts in tests/bdd: only the package.json files doctor looks for.
function installed(dir) {
  for (const name of ['playwright-bdd', '@playwright/test', '@cucumber/gherkin']) write(dir, `tests/bdd/node_modules/${name}/package.json`, '{}\n');
  return dir;
}

test('versions compare numerically', () => {
  assert.deepEqual(parseVersion('v22.12.0'), [22, 12, 0]);
  assert.deepEqual(parseVersion('GitHub Copilot CLI 1.0.109.'), [1, 0, 109]);
  assert.deepEqual(parseVersion('1.143'), [1, 143, 0]);
  assert.equal(parseVersion('none'), null);
  assert.equal(compareVersions('1.0.99', '1.0.109'), -1);
  assert.equal(compareVersions('22.12.0', 'v22.12.0'), 0);
  assert.equal(compareVersions('24.0.0', '22.12.0'), 1);
});

test('an old Node.js gets one clear failure, before any other module loads', async () => {
  for (const version of ['v18.19.0', 'v20.19.5', 'v21.7.3', 'v22.0.0']) assert.equal(checkNode({ ...en, nodeVersion: version }).level, 'fail', version);
  for (const [version, level] of [['v22.1.0', 'ok'], ['v22.23.5', 'ok'], ['v23.4.0', 'ok'], ['v24.0.0', 'ok'], ['v26.0.0', 'ok']]) {
    assert.equal(checkNode({ ...en, nodeVersion: version }).level, level, version);
  }
  const { code, json } = await doctor(['--target', tempDir(), '--json', '--lang', 'en'], { nodeVersion: 'v18.19.0' });
  assert.equal(code, 1);
  assert.deepEqual(json.checks.map((c) => c.id), ['node']);
  assert.match(json.checks[0].fix, /winget install OpenJS\.NodeJS\.LTS/);
});

test('doctor.mjs uses no syntax newer than Node.js 14 reads', () => {
  const text = fs.readFileSync(path.join(KIT_ROOT, 'scripts/doctor.mjs'), 'utf8');
  for (const newer of [/\?\?=/, /\|\|=/, /&&=/, /\.replaceAll\(/, /\.at\(/, /Object\.hasOwn/, /^await /m, /\bstatic \{/, /#[a-z]\w*\s*[=;(]/]) {
    assert.doesNotMatch(text, newer);
  }
  // The modules that need Node.js 22 are loaded only after the check.
  assert.doesNotMatch(text, /^import .* from '\.\/(setup|config|command|bdd)\.mjs'/m);
});

test('a fresh machine and folder: ready, with what is still to do', async () => {
  const dir = tempDir();
  const { code, json } = await doctor(['--target', dir, '--client', 'cli', '--json', '--lang', 'en'], machine(dir));
  assert.equal(code, 0, JSON.stringify(json, null, 2));
  assert.equal(json.ok, true);
  for (const id of ['node', 'kit', 'bdd-tools', 'client', 'git', 'git-repo', 'target']) assert.equal(byId(json, id).level, 'ok', id);
  assert.equal(byId(json, 'setup').level, 'info');
  assert.ok(json.checks.every((c) => c.level === 'ok' || c.fix), 'every problem says what to do');
});

test('git: missing, refused, not a repository, a subfolder, long paths', () => {
  const ctx = (answers, extra = {}) => ({ ...en, target: '/work/proj', platform: 'linux', exec: tools(answers), samePath: () => true, ...extra });
  assert.equal(checkGit(ctx({ 'git --version': { found: false } }))[0].level, 'warn');
  const refused = checkGit(ctx({ 'git rev-parse --show-toplevel': { found: true, status: 128, stderr: "fatal: detected dubious ownership in repository at '/work/proj'" } }));
  assert.match(refused[1].fix, /safe\.directory/);
  const notRepo = checkGit(ctx({ 'git rev-parse --show-toplevel': { found: true, status: 128, stderr: 'fatal: not a git repository' } }));
  assert.equal(notRepo[1].level, 'warn');
  assert.match(notRepo[1].fix, /git init/);
  assert.equal(checkGit(ctx({}, { samePath: () => false }))[1].level, 'warn');
  assert.equal(checkGit(ctx({ 'git status --porcelain': { found: true, status: 0, stdout: ' M a.cs\n' } }))[1].level, 'info');
  const long = `C:\\${'x'.repeat(120)}`;
  assert.ok(checkGit(ctx({}, { platform: 'win32', target: long })).some((c) => c.id === 'long-paths'));
  assert.ok(!checkGit(ctx({ 'git config --get core.longpaths': { found: true, status: 0, stdout: 'true\n' } }, { platform: 'win32', target: long })).some((c) => c.id === 'long-paths'));
});

test('the folder: must be writable, should not be synchronised', () => {
  const ctx = (extra) => ({ ...en, target: 'C:\\Users\\a\\OneDrive\\proj', env: {}, isDir: () => true, tryWrite: () => null, ...extra });
  assert.equal(checkTarget(ctx({ tryWrite: () => 'EPERM' }))[0].level, 'fail');
  assert.match(checkTarget(ctx({ tryWrite: () => 'EPERM' }))[0].fix, /Controlled folder access/);
  assert.equal(checkTarget(ctx({}))[1].id, 'sync-folder');
  assert.equal(checkTarget(ctx({ target: 'D:\\Sync\\proj', env: { OneDriveCommercial: 'D:\\Sync' } }))[1].id, 'sync-folder');
  assert.equal(checkTarget(ctx({ target: 'C:\\work\\proj' })).length, 1);
  assert.equal(checkTarget(ctx({ isDir: () => false }))[0].level, 'fail');
});

test('a folder that does not exist fails without running tools in it', async () => {
  const missing = path.join(tempDir(), 'nope');
  let ran = false;
  const { code, json } = await doctor(['--target', missing, '--json', '--lang', 'en'], machine(missing, { exec: () => { ran = true; return { found: false }; } }));
  assert.equal(code, 1);
  assert.equal(byId(json, 'target').level, 'fail');
  assert.equal(ran, false);
});

test('clients: Copilot CLI and VS Code versions, nothing to read for the app', () => {
  const ctx = (client, answers = {}, env = {}) => ({ ...en, client, target: '.', env, exec: tools(answers) });
  assert.equal(checkClient(ctx('cli')).level, 'ok');
  assert.equal(checkClient(ctx('cli', { 'copilot --version': { found: true, status: 0, stdout: '1.0.100' } })).level, 'warn');
  assert.equal(checkClient(ctx('cli', { 'copilot --version': { found: false } })).level, 'info');
  assert.equal(checkClient(ctx('vscode', {}, { TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1.140.2' })).level, 'warn');
  assert.equal(checkClient(ctx(undefined, {}, { TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1.146.0' })).level, 'ok');
  assert.equal(checkClient(ctx('app')).level, 'info');
  assert.equal(checkClient(ctx(undefined)).level, 'info');
});

test('PowerShell: a policy that blocks npm.ps1 is mentioned, never changed', () => {
  const ctx = (policies, platform = 'win32') => ({ ...ja, platform, findInPath: () => 'C:\\Program Files\\nodejs\\npm.ps1', executionPolicy: () => policies });
  const both = checkPowershell(ctx([{ shell: 'PowerShell 7', policy: 'RemoteSigned' }, { shell: 'Windows PowerShell', policy: 'Restricted' }]));
  assert.match(both.fix, /npm\.cmd/);
  assert.match(both.message, /Windows PowerShell Restricted/);
  assert.doesNotMatch(both.message, /PowerShell 7/);
  assert.equal(checkPowershell(ctx([{ shell: 'PowerShell 7', policy: 'RemoteSigned' }])), null);
  assert.equal(checkPowershell(ctx([])), null);
  assert.equal(checkPowershell(ctx([{ shell: 'Windows PowerShell', policy: 'Restricted' }], 'linux')), null);
});

test('scenario tools: npm before setup, installed in tests/bdd after it', () => {
  const before = (answers) => checkTools({ ...en, target: '.', setUp: false, exec: tools(answers), exists: () => { throw new Error('not looked at before setup'); } });
  assert.equal(before({}).level, 'ok');
  const noNpm = before({ 'npm --version': { found: false } });
  assert.equal(noNpm.level, 'fail');
  assert.match(noNpm.fix, /winget install OpenJS\.NodeJS\.LTS/);
  assert.equal(before({ 'npm --version': { found: true, status: 1, stdout: '' } }).level, 'fail');

  const dir = setUpRepo();
  const after = (extra = {}) => checkTools({ ...en, target: dir, setUp: true, exists: (f) => fs.existsSync(f), trackedModules: () => [], ...extra });
  const clone = after();
  assert.equal(clone.level, 'fail');
  assert.match(clone.message, /right after a clone/);
  assert.match(clone.fix, /npm ci/);
  installed(dir);
  assert.equal(after().level, 'ok');
  // Code that came with the repository is never run.
  const tracked = after({ trackedModules: () => ['tests/bdd/node_modules/playwright-bdd/package.json'] });
  assert.equal(tracked.level, 'fail');
  assert.match(tracked.fix, /git rm -r --cached tests\/bdd\/node_modules/);
});

test('after setup: a newer kit, the source root, the toolchain, the trial and old OpenSpec files', async () => {
  const dir = installed(setUpRepo());
  const run = async (extra) => (await doctor(['--target', dir, '--json', '--lang', 'en'], machine(dir, extra))).json;
  const json = await run();
  assert.equal(byId(json, 'bdd-tools').level, 'ok');
  assert.equal(byId(json, 'toolchain').level, 'ok');
  assert.equal(byId(json, 'trial').level, 'warn');
  assert.equal(byId(json, 'kit-version'), undefined);
  assert.equal(byId(json, 'openspec-leftover'), undefined);
  assert.equal(json.ok, true);

  const config = path.join(dir, 'migration/kit.json');
  const saved = JSON.parse(fs.readFileSync(config, 'utf8'));
  fs.writeFileSync(config, JSON.stringify({ ...saved, kit: '99.0.0' }));
  assert.equal(byId(await run(), 'kit-version').level, 'warn');
  fs.writeFileSync(config, JSON.stringify(saved));

  write(dir, 'openspec/config.yaml', 'schema: spec-driven\n');
  assert.equal(byId(await run(), 'openspec-leftover').level, 'info');

  assert.equal(byId(await run(), 'bdd-support'), undefined);
  const support = path.join(dir, 'tests/bdd/support.mjs');
  const kept = fs.readFileSync(support, 'utf8');
  fs.writeFileSync(support, `${kept}// an older copy\n`);
  assert.equal(byId(await run(), 'bdd-support').level, 'warn');
  fs.writeFileSync(support, kept.replace(/\n/g, '\r\n'));
  assert.equal(byId(await run(), 'bdd-support'), undefined);

  // Windows PowerShell 5.1 needs a BOM only where there is Japanese.
  write(dir, 'migration/scripts/ascii.ps1', 'Write-Host "ok"\n');
  write(dir, 'migration/scripts/bom.ps1', '\uFEFFWrite-Host "済み"\n');
  assert.equal(byId(await run(), 'script-bom'), undefined);
  write(dir, 'migration/scripts/no-bom.ps1', 'Write-Host "済み"\n');
  const bom = byId(await run(), 'script-bom');
  assert.equal(bom.level, 'warn');
  assert.match(bom.message, /migration\/scripts\/no-bom\.ps1/);
  assert.doesNotMatch(bom.message, /ascii|\/bom/);

  fs.writeFileSync(config, '{ "sourceRoot": "legacy\\src" }');
  const broken = await run();
  assert.equal(byId(broken, 'setup').level, 'fail');
  assert.equal(broken.ok, false);
  fs.writeFileSync(config, JSON.stringify(saved));

  fs.rmSync(path.join(dir, 'src'), { recursive: true });
  assert.equal(byId(await run(), 'source-root').level, 'fail');

  assert.equal(byId(await run({ exec: tools({ 'npm --version': { found: false } }) }), 'toolchain').level, 'warn');
});

test('toolchains follow the target language', () => {
  assert.equal(toolchainFor('Java').name, 'JDK');
  assert.equal(toolchainFor('JavaScript').name, 'npm');
  assert.equal(toolchainFor('TypeScript').name, 'npm');
  assert.equal(toolchainFor('Python 3').name, 'Python');
  assert.equal(toolchainFor('C#').name, '.NET SDK');
  assert.equal(toolchainFor('COBOL'), null);
});

test('the subagent trial: tasks, check, record, and when to run it again', async () => {
  const dir = setUpRepo([...SETUP, '--checker-model', 'claude-opus-5.5']);
  installed(dir);
  assert.equal((await doctor(['--target', tempDir(), '--trial'], machine(dir))).code, 1, 'not set up: no trial');

  // A file left by an earlier trial must not count.
  write(dir, `${TRIAL_DIR}/analyst.md`, 'spec-relay trial: analyst\n');
  const plan = await doctor(['--target', dir, '--trial'], machine(dir));
  assert.equal(plan.code, 0);
  assert.equal(fs.existsSync(path.join(dir, `${TRIAL_DIR}/analyst.md`)), false);
  const tasks = plan.json.tasks;
  assert.deepEqual(tasks.map((t) => [t.agent, t.model, t.effort]), [['spec-relay-analyst', 'session', 'session'], ['spec-relay-checker', 'claude-opus-5.5', 'session'], ['spec-relay-reviewer', 'session', 'high'], ['spec-relay-implementer', 'session', 'session']]);
  assert.equal(tasks[2].file, `${TRIAL_DIR}/reviewer.md`);
  // The implementer writes where it writes during a port, and runs a command.
  assert.equal(tasks[3].file, 'ts/spec-relay-trial.md');
  assert.match(tasks[3].task, /node --version/);
  for (const t of tasks) assert.ok(t.task.startsWith('spec-relay environment trial') && t.task.includes(t.file) && t.task.includes(t.line));

  const check = (client = 'cli', extra) => doctor(['--target', dir, '--trial-check', '--client', client, '--json', '--lang', 'en'], machine(dir, extra));
  write(dir, tasks[0].file, `${tasks[0].line}\n`);
  // A checker that did its usual job instead of the trial: its own verdict, not the line.
  write(dir, tasks[1].file, '問題なし\n');
  write(dir, tasks[2].file, `${tasks[2].line}\n`);
  write(dir, tasks[3].file, `${tasks[3].line}\r\n`);
  let result = await check();
  assert.equal(result.code, 1);
  assert.deepEqual(result.json.checks.map((c) => c.level), ['ok', 'fail', 'ok', 'fail']);
  assert.match(result.json.checks[1].message, /unexpected content/);
  assert.match(result.json.checks[1].fix, /--checker-model session/);
  assert.match(result.json.checks[1].fix, /--checker-effort session/);
  assert.match(result.json.checks[2].message, /model: session, effort: high/);
  assert.match(result.json.checks[3].message, /node --version/);
  assert.equal(fs.existsSync(path.join(dir, TRIAL_RECORD)), false);
  // A failed trial is cleaned up too; the next one starts with --trial.
  assert.equal(fs.existsSync(path.join(dir, 'ts')), false);

  await doctor(['--target', dir, '--trial'], machine(dir));
  // A model may wrap the line (quotes, a heading, a period); the trial checks that it wrote, not how it copies.
  write(dir, tasks[0].file, `"${tasks[0].line}".\n`);
  write(dir, tasks[1].file, `# ${tasks[1].line}\n`);
  write(dir, tasks[2].file, `「${tasks[2].line}」\n`);
  write(dir, tasks[3].file, `${tasks[3].line}\r\n\`v22.12.0\`\r\n`);
  result = await check();
  assert.equal(result.code, 0, JSON.stringify(result.json));
  const runs = JSON.parse(fs.readFileSync(path.join(dir, TRIAL_RECORD), 'utf8')).runs;
  assert.deepEqual(Object.keys(runs), ['test-machine/cli']);
  assert.equal(runs['test-machine/cli'].models.checker, 'claude-opus-5.5');
  assert.equal(runs['test-machine/cli'].efforts.reviewer, 'high');
  // migration/.gitignore keeps the record out of git.
  assert.match(fs.readFileSync(path.join(dir, 'migration/.gitignore'), 'utf8'), /^\.local\/$/m);
  // The trial leaves nothing behind, not even the target root it created.
  assert.equal(fs.existsSync(path.join(dir, TRIAL_DIR)), false);
  assert.equal(fs.existsSync(path.join(dir, 'ts')), false);
  // Checking again (after a compaction, say) still passes.
  assert.equal((await check()).code, 0);

  const trial = async (argv, extra) => byId((await doctor(['--target', dir, '--json', '--lang', 'en', ...argv], machine(dir, extra))).json, 'trial').level;
  assert.equal(await trial(['--client', 'cli']), 'ok');
  assert.equal(await trial([]), 'ok');
  assert.equal(await trial(['--client', 'vscode']), 'warn');
  assert.equal(await trial(['--client', 'cli'], { machine: 'other-machine' }), 'warn');
  // A second client on the same machine keeps the first one's result.
  await doctor(['--target', dir, '--trial'], machine(dir));
  for (const t of tasks) write(dir, t.file, `${t.line}\nv24.1.0\n`);
  assert.equal((await check('vscode')).code, 0);
  assert.equal(await trial(['--client', 'vscode']), 'ok');
  assert.equal(await trial(['--client', 'cli']), 'ok');
  // Leftovers of an unfinished trial ask for the check.
  await doctor(['--target', dir, '--trial'], machine(dir));
  assert.equal(await trial(['--client', 'cli']), 'warn');
  await check();
  const config = path.join(dir, 'migration/kit.json');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('"checker": "claude-opus-5.5"', '"checker": "session"'));
  assert.equal(await trial(['--client', 'cli']), 'warn');
  // So does another effort.
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('"checker": "session"', '"checker": "claude-opus-5.5"'));
  assert.equal(await trial(['--client', 'cli']), 'ok');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('"reviewer": "high"', '"reviewer": "max"'));
  assert.equal(await trial(['--client', 'cli']), 'warn');
});

// A repository set up before 0.98.0: kit.json and the trial record
// have no reviewer and no efforts. The new role must run the trial once.
test('a trial made before 0.98.0 asks for the new reviewer once', async () => {
  const dir = setUpRepo(SETUP);
  installed(dir);
  const config = path.join(dir, 'migration/kit.json');
  const saved = JSON.parse(fs.readFileSync(config, 'utf8'));
  delete saved.efforts;
  delete saved.models.reviewer;
  fs.writeFileSync(config, `${JSON.stringify(saved, null, 2)}\n`);
  fs.mkdirSync(path.join(dir, 'migration/.local'), { recursive: true });
  const models = { analyst: 'session', checker: 'session', implementer: 'session' };
  fs.writeFileSync(path.join(dir, TRIAL_RECORD), JSON.stringify({ runs: { 'test-machine/cli': { date: '2026-12-01', kit: '0.95.0', client: 'cli', models } } }));
  const result = (await doctor(['--target', dir, '--client', 'cli', '--json', '--lang', 'en'], machine(dir))).json;
  assert.equal(byId(result, 'trial').level, 'warn');
  assert.match(byId(result, 'trial').message, /new subagent role \(reviewer\)/);
  assert.match(byId(result, 'trial').fix, /4 tiny tasks/);
  const plan = await doctor(['--target', dir, '--trial'], machine(dir));
  assert.deepEqual(plan.json.tasks.map((t) => t.effort), ['session', 'session', 'high', 'session']);
});

test('the trial removes only the folders it created', async () => {
  const dir = setUpRepo(['--source-language', 'PHP', '--target-language', 'Java', '--target-root', 'apps/new', '--skip-install', '--apply']);
  const java = { 'java -version': { found: true, status: 0, stderr: 'openjdk version "21.0.2"' }, 'javac -version': { found: true, status: 0, stdout: 'javac 21.0.2' } };
  const plan = await doctor(['--target', dir, '--trial'], machine(dir, { exec: tools(java) }));
  for (const t of plan.json.tasks) write(dir, t.file, `${t.line}\nv22.12.0\n`);
  assert.equal(plan.json.tasks[3].file, 'apps/new/spec-relay-trial.md');
  assert.equal((await doctor(['--target', dir, '--trial-check', '--json'], machine(dir))).code, 0);
  assert.equal(fs.existsSync(path.join(dir, 'apps')), false);

  // A target root the person already made stays.
  fs.mkdirSync(path.join(dir, 'apps/new'), { recursive: true });
  const again = await doctor(['--target', dir, '--trial'], machine(dir));
  for (const t of again.json.tasks) write(dir, t.file, `${t.line}\nv22.12.0\n`);
  await doctor(['--target', dir, '--trial-check', '--json'], machine(dir, { machine: 'second' }));
  assert.ok(fs.existsSync(path.join(dir, 'apps/new')));
  assert.equal(fs.existsSync(path.join(dir, 'apps/new/spec-relay-trial.md')), false);
  const json = (await doctor(['--target', dir, '--json', '--lang', 'en'], machine(dir, { exec: tools(java) }))).json;
  assert.match(byId(json, 'toolchain').message, /javac 21/);
});

test('review findings: git status, safe.directory, Box, network folders', async () => {
  const ctx = (answers) => ({ ...en, target: '/work/proj', platform: 'linux', exec: tools(answers), samePath: () => true });
  assert.equal(checkGit(ctx({ 'git --version': { found: true, status: 1, stdout: '' } })).length, 1);
  // A timeout or a full buffer says nothing about the changes.
  assert.equal(checkGit(ctx({ 'git status --porcelain': { found: true, status: null, stdout: '' } }))[1].level, 'ok');
  const share = checkGit(ctx({ 'git rev-parse --show-toplevel': { found: true, status: 128, stderr: "fatal: detected dubious ownership in repository at '//server/share/proj'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory '%(prefix)///server/share/proj'\n" } }));
  assert.match(share[1].fix, /safe\.directory '%\(prefix\)\/\/\/server\/share\/proj'/);
  // After setup, uncommitted changes are normal.
  assert.equal(checkGit({ ...ctx({ 'git status --porcelain': { found: true, status: 0, stdout: '?? migration/\n' } }), setUp: true })[1].level, 'ok');

  const folder = (target, extra = {}) => checkTarget({ ...en, target, env: {}, home: 'C:\\Users\\a', platform: 'win32', isDir: () => true, tryWrite: () => null, ...extra }).map((c) => c.id);
  assert.deepEqual(folder('C:\\Users\\a\\Box\\proj'), ['target', 'sync-folder']);
  assert.deepEqual(folder('C:\\work\\box\\proj'), ['target']);
  assert.deepEqual(folder('\\\\server\\share\\proj'), ['target', 'network-folder']);
});

test('the text report: one line per check and the fix under each problem', async () => {
  const dir = tempDir();
  const { code, text } = await doctor(['--target', dir, '--lang', 'ja'], machine(dir, { exec: tools({ 'npm --version': { found: false } }) }));
  assert.equal(code, 1);
  assert.match(text, /^FAIL {2}npm が見つかりません。/m);
  assert.match(text, /^ {6}-> .*npm は Node\.js に含まれます。/m);
  assert.match(text, /止まります: FAIL の 1 件/);
});

test('--json is ASCII only and bad options are usage errors', async () => {
  const dir = tempDir();
  const { text } = await doctor(['--target', dir, '--json', '--lang', 'ja'], machine(dir));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: verifies JSON output stays strictly ASCII.
  assert.match(text, /^[\x00-\x7f]*$/);
  assert.match(JSON.parse(text).checks[0].message, /Node\.js/);
  assert.equal((await doctor(['--client', 'jetbrains'])).code, 2);
  assert.equal((await doctor(['--bogus'])).code, 2);
  assert.equal((await doctor(['--lang'])).code, 2);
});

test('on Windows a tool installed by npm runs as node + its script', () => {
  const npm = 'C:\\Users\\Taro Yamada\\AppData\\Roaming\\npm';
  const loader = `${npm}\\node_modules\\@github\\copilot\\npm-loader.js`;
  const find = (files, PATH) => findCommand('copilot', { npmScript: '@github/copilot/npm-loader.js', platform: 'win32', env: { PATH }, exists: (f) => files.includes(f) });
  assert.deepEqual(find([`${npm}\\copilot.cmd`, loader], npm), { command: process.execPath, prefixArgs: [loader] });
  assert.deepEqual(find(['C:\\WinGet\\Links\\copilot.exe'], `C:\\WinGet\\Links;${npm}`), { command: 'C:\\WinGet\\Links\\copilot.exe', prefixArgs: [] });
  assert.equal(find(['.\\copilot.exe'], '.'), null);
});

// The real machine, nothing replaced: in CI (Windows and Ubuntu) every tool the kit needs is installed.
test('the real machine runs every check without an error', { timeout: 300000 }, async () => {
  // In CI, a full setup: npm ci installs the pinned scenario tools, so that check can pass.
  const dir = setUpRepo(process.env.CI ? SETUP.filter((a) => a !== '--skip-install') : SETUP);
  // A git repository, so the real path comparison (git's C:/... against a short 8.3 temp path) runs.
  const git = spawnSync('git', ['init', '-q'], { cwd: dir });
  const { code, json } = await doctor(['--target', dir, '--client', 'cli', '--json', '--lang', 'en']);
  assert.ok(json, 'JSON output');
  for (const id of ['node', 'kit', 'target', 'toolchain']) assert.equal(byId(json, id).level, 'ok', `${id}: ${JSON.stringify(byId(json, id))}`);
  if (git.status === 0) assert.equal(byId(json, 'git-repo').level, 'ok', JSON.stringify(byId(json, 'git-repo')));
  if (process.env.CI) {
    assert.equal(byId(json, 'bdd-tools').level, 'ok', JSON.stringify(byId(json, 'bdd-tools')));
    assert.equal(byId(json, 'git').level, 'ok');
    assert.equal(code, 0, JSON.stringify(json.checks.filter((c) => c.level === 'fail')));
  }
});
