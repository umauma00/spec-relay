import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { main, plan, settings, parseArgs, installed } from '../scripts/setup.mjs';
import { DEFAULTS, KIT_ROOT, KIT_VERSION, configProblem, readConfig, withRoles } from '../scripts/config.mjs';
import { tempDir, write, quiet } from './helpers.mjs';

const BASE = ['--source-language', 'PHP', '--target-language', 'Java', '--target-root', 'app', '--skip-install'];
const run = (dir, args) => quiet(() => main(['--target', dir, ...args]));
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

function output(fn) {
  const lines = [];
  const { log, error } = console;
  console.log = (l) => lines.push(String(l)); console.error = (l) => lines.push(String(l));
  try { return { code: fn(), text: lines.join('\n') }; } finally { console.log = log; console.error = error; }
}

test('without --apply only the plan is printed and nothing is written', () => {
  const dir = tempDir();
  const { code, text } = output(() => main(['--target', dir, ...BASE]));
  assert.equal(code, 0);
  assert.match(text, /PHP \(\.\/\) -> Java \(app\/\)/);
  assert.match(text, /create migration\/kit\.json/);
  assert.match(text, /create migration\/plan\.md/);
  assert.match(text, /create tests\/bdd\/package-lock\.json/);
  assert.match(text, /create migration\/\.gitignore/, 'the plan names every file apply writes');
  assert.match(text, /Nothing was changed/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('--apply writes the settings, the documents to fill in and the scenario tools', () => {
  const dir = tempDir();
  assert.equal(run(dir, [...BASE, '--parallel', '16', '--checker-model', 'claude-opus-5.5', '--apply']), 0);
  const config = readConfig(dir);
  assert.deepEqual(config, {
    kit: KIT_VERSION, sourceRoot: '.', targetRoot: 'app', sourceLanguage: 'PHP', targetLanguage: 'Java', language: 'ja', parallel: 16,
    models: { analyst: 'session', checker: 'claude-opus-5.5', reviewer: 'session', implementer: 'session' },
    efforts: { analyst: 'session', checker: 'session', reviewer: 'high', implementer: 'session' }, hooks: 'off', oldSystem: 'unknown',
  });
  for (const rel of ['migration/plan.md', 'migration/design.md', 'migration/survey/inventory.md', 'migration/survey/context-map.md', 'migration/survey/dependencies.md', 'migration/survey/database.md', 'migration/survey/glossary.md', 'migration/survey/hearing.md', 'migration/survey/runtime.md', 'migration/questions.md']) {
    assert.equal(read(dir, rel), fs.readFileSync(path.join(KIT_ROOT, 'templates', rel), 'utf8'), rel);
  }
  for (const rel of ['tests/bdd/package.json', 'tests/bdd/package-lock.json', 'tests/bdd/playwright.config.mjs', 'tests/bdd/support.mjs', 'tests/bdd/adapters/old.mjs', 'tests/bdd/adapters/new.mjs']) {
    assert.ok(fs.existsSync(path.join(dir, rel)), rel);
  }
  assert.ok(fs.statSync(path.join(dir, 'migration/features')).isDirectory());
  assert.match(read(dir, 'migration/.gitignore'), /^\.local\/$/m);
  assert.match(read(dir, 'migration/.gitignore'), /^\.work\/$/m);
});

test('a second run keeps the person\'s files and changes only the settings given again', () => {
  const dir = tempDir();
  assert.equal(run(dir, [...BASE, '--source-root', 'legacy', '--apply']), 0);
  write(dir, 'migration/plan.md', '# 自分で書いた計画\n');
  write(dir, 'tests/bdd/steps/ORD.mjs', '// steps\n');
  fs.rmSync(path.join(dir, 'migration/survey/glossary.md'));
  const ignore = read(dir, 'migration/.gitignore');
  // Only the number of subagents is given now; the languages and roots stay.
  assert.equal(run(dir, ['--parallel', '8', '--skip-install', '--apply']), 0);
  const config = readConfig(dir);
  assert.equal(config.parallel, 8);
  assert.equal(config.sourceRoot, 'legacy');
  assert.equal(config.sourceLanguage, 'PHP');
  assert.equal(read(dir, 'migration/plan.md'), '# 自分で書いた計画\n');
  assert.equal(read(dir, 'tests/bdd/steps/ORD.mjs'), '// steps\n');
  assert.ok(fs.existsSync(path.join(dir, 'migration/survey/glossary.md')), 'a missing template comes back');
  assert.equal(read(dir, 'migration/.gitignore'), ignore, 'the ignore lines are not added twice');
  // The hook can be turned on later the same way.
  assert.equal(run(dir, ['--hooks', 'on', '--skip-install', '--apply']), 0);
  assert.equal(readConfig(dir).hooks, 'on');
  assert.equal(readConfig(dir).parallel, 8);
});

test('the kit version is this kit\'s, also over an older one', () => {
  const dir = tempDir();
  write(dir, 'migration/kit.json', JSON.stringify({ kit: '0.34.0', sourceRoot: '.', targetRoot: 'app', sourceLanguage: 'PHP', targetLanguage: 'Java' }));
  assert.equal(run(dir, ['--skip-install', '--apply']), 0);
  assert.equal(readConfig(dir).kit, KIT_VERSION);
});

test('a repository a newer kit set up is refused', () => {
  const dir = tempDir();
  write(dir, 'migration/kit.json', JSON.stringify({ kit: '99.0.0', sourceRoot: '.', targetRoot: 'app', sourceLanguage: 'PHP', targetLanguage: 'Java' }));
  const { code, text } = output(() => main(['--target', dir, '--skip-install', '--apply']));
  assert.equal(code, 2);
  assert.match(text, /newer kit/);
  assert.equal(readConfig(dir).kit, '99.0.0');
});

test('the models: session, one for all, one per role', () => {
  const opts = (argv) => parseArgs(['--target', tempDir(), ...BASE, ...argv]);
  assert.deepEqual(settings(opts([]), null).models, { analyst: 'session', checker: 'session', reviewer: 'session', implementer: 'session' });
  assert.deepEqual(settings(opts(['--subagent-model', 'gpt-5.5']), null).models, { analyst: 'gpt-5.5', checker: 'gpt-5.5', reviewer: 'gpt-5.5', implementer: 'gpt-5.5' });
  assert.deepEqual(settings(opts(['--subagent-model', 'gpt-5.5', '--checker-model', 'Session', '--reviewer-model', 'claude-opus-5.5']), null).models, { analyst: 'gpt-5.5', checker: 'session', reviewer: 'claude-opus-5.5', implementer: 'gpt-5.5' });
});

test('the efforts: session, the reviewer high, one for all, one per role', () => {
  const opts = (argv) => parseArgs(['--target', tempDir(), ...BASE, ...argv]);
  assert.deepEqual(settings(opts([]), null).efforts, { analyst: 'session', checker: 'session', reviewer: 'high', implementer: 'session' });
  assert.deepEqual(settings(opts(['--subagent-effort', 'Medium']), null).efforts, { analyst: 'medium', checker: 'medium', reviewer: 'medium', implementer: 'medium' });
  assert.deepEqual(settings(opts(['--subagent-effort', 'low', '--reviewer-effort', 'max']), null).efforts, { analyst: 'low', checker: 'low', reviewer: 'max', implementer: 'low' });
  assert.throws(() => settings(opts(['--reviewer-effort', 'extreme']), null), /--reviewer-effort must be one of none, minimal, low, medium, high, xhigh, max or session/);
});

test('a later run changes only what it names: a model of one role', () => {
  const dir = tempDir();
  assert.equal(run(dir, [...BASE, '--skip-install', '--apply']), 0);
  // kit.json made before 0.98.0: no reviewer, no efforts.
  const file = path.join(dir, 'migration/kit.json');
  const old = JSON.parse(read(dir, 'migration/kit.json'));
  delete old.efforts;
  delete old.models.reviewer;
  old.models.checker = 'gpt-5.5';
  fs.writeFileSync(file, JSON.stringify(old));
  assert.equal(run(dir, ['--target', dir, '--reviewer-model', 'claude-opus-5.5', '--reviewer-effort', 'xhigh', '--skip-install', '--apply']), 0);
  const config = readConfig(dir);
  assert.deepEqual(config.models, { analyst: 'session', checker: 'gpt-5.5', reviewer: 'claude-opus-5.5', implementer: 'session' });
  assert.equal(config.efforts.reviewer, 'xhigh');
  assert.equal(config.targetLanguage, 'Java');
});

test('the scenario tools count as installed only when every locked package is there at its version', () => {
  const dir = tempDir();
  assert.equal(installed(dir), false);
  const lock = { packages: { '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '2.0.0', optional: true } } };
  fs.mkdirSync(path.join(dir, 'tests/bdd/node_modules/a'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests/bdd/package-lock.json'), JSON.stringify(lock));
  fs.writeFileSync(path.join(dir, 'tests/bdd/node_modules/a/package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'tests/bdd/node_modules/.package-lock.json'), JSON.stringify({ packages: { 'node_modules/a': { version: '1.0.0' } } }));
  // An optional package for another operating system may be missing.
  assert.equal(installed(dir), true);
  fs.writeFileSync(path.join(dir, 'tests/bdd/node_modules/.package-lock.json'), JSON.stringify({ packages: { 'node_modules/a': { version: '0.9.0' } } }));
  assert.equal(installed(dir), false);
  fs.writeFileSync(path.join(dir, 'tests/bdd/node_modules/.package-lock.json'), JSON.stringify({ packages: { 'node_modules/a': { version: '1.0.0' } } }));
  fs.rmSync(path.join(dir, 'tests/bdd/node_modules/a'), { recursive: true });
  assert.equal(installed(dir), false);
});

test('paths are normalized, and the folders the kit writes cannot be the roots', () => {
  const s = (argv) => settings(parseArgs(['--target', tempDir(), '--source-language', 'C#', '--target-language', 'TypeScript', ...argv]), null);
  assert.equal(s(['--target-root', '.\\apps\\new\\', '--source-root', 'src\\']).targetRoot, 'apps/new');
  assert.equal(s(['--target-root', 'ts', '--source-root', './']).sourceRoot, '.');
  // A hand-edited kit.json may say true, as the hook reads it.
  assert.equal(s(['--target-root', 'ts', '--hooks', 'true']).hooks, 'on');
  assert.equal(s(['--target-root', 'ts', '--hooks', 'NO']).hooks, 'off');
  assert.equal(s(['--target-root', 'ts', '--old-system', 'Partly']).oldSystem, 'partly');
  for (const [argv, message] of [
    [[], /--target-root is required/],
    [['--target-root', '.'], /must be a new folder/],
    [['--target-root', 'migration/app'], /must be a new folder/],
    [['--target-root', 'tests'], /must be a new folder/],
    [['--target-root', '../out'], /relative path inside --target/],
    [['--target-root', 'C:\\out'], /relative path inside --target/],
    [['--target-root', 'src/new', '--source-root', 'src'], /must not contain each other/],
    [['--target-root', 'ts', '--source-root', 'migration'], /must not be migration\/ or tests\//],
    [['--target-root', 'con'], /Windows cannot use/],
    [['--target-root', 'out.'], /Windows cannot use/],
    [['--target-root', 'ts', '--parallel', '0'], /1 to 32/],
    [['--target-root', 'ts', '--parallel', '33'], /1 to 32/],
    [['--target-root', 'ts', '--language', 'fr'], /ja or en/],
    [['--target-root', 'ts', '--hooks', 'maybe'], /on or off/],
    [['--target-root', 'ts', '--old-system', 'maybe'], /--old-system must be one of runs, partly, none, unknown/],
    [['--target-root', 'ts', '--subagent-model', 'a"b'], /model name/],
  ]) assert.throws(() => s(argv), message, JSON.stringify(argv));
});

test('bad usage exits 2 and names the problem', () => {
  const dir = tempDir();
  for (const argv of [['--bogus'], ['--parallel'], ['--source-language', 'PHP']]) {
    const { code, text } = output(() => main(['--target', dir, ...argv]));
    assert.equal(code, 2, JSON.stringify(argv));
    assert.match(text, /^setup: /m);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('notes: files of spec-relay 0.x, and a source root that is not there', () => {
  const dir = tempDir();
  write(dir, 'openspec/config.yaml', 'schema: spec-driven\n');
  write(dir, 'migration/.gitignore', 'runs/.work/\n');
  const p = plan(parseArgs(['--target', dir, ...BASE, '--source-root', 'legacy']));
  assert.ok(p.notes.some((n) => /spec-relay 0\.x/.test(n)));
  assert.ok(p.notes.some((n) => /legacy\/ does not exist/.test(n)));
  assert.ok(p.notes.some((n) => /migration\/\.gitignore will have \.local\/ and \.work\/ appended/.test(n)));
  write(dir, 'migration/.gitignore', 'runs/.work/\n.local/\n');
  const p2 = plan(parseArgs(['--target', dir, ...BASE, '--source-root', 'legacy']));
  assert.ok(!p2.notes.some((n) => /migration\/\.gitignore/.test(n)));
});

test('a hand-edited kit.json: odd model and effort values read as session or the default', () => {
  const config = withRoles({ models: { analyst: 3, checker: null, reviewer: ' Session ', implementer: ' gpt-5.5 ' }, efforts: { analyst: 'HIGH', checker: ['x'], reviewer: '' } });
  assert.deepEqual(config.models, { analyst: 'session', checker: 'session', reviewer: 'session', implementer: 'gpt-5.5' });
  assert.deepEqual(config.efforts, { analyst: 'high', checker: 'session', reviewer: 'high', implementer: 'session' });
  assert.deepEqual(withRoles({ models: 'gpt-5.5' }).models, DEFAULTS.models);
});

test('setup --apply does not run npm ci again when tests/bdd already has what its lockfile names', () => {
  const dir = tempDir();
  assert.equal(run(dir, [...BASE, '--apply']), 0);
  // What npm ci would have left: each locked package at its version, and npm's own record.
  const lock = JSON.parse(read(dir, 'tests/bdd/package-lock.json'));
  const have = {};
  for (const [key, value] of Object.entries(lock.packages).filter(([k]) => k.startsWith('node_modules/'))) {
    write(dir, `tests/bdd/${key}/package.json`, JSON.stringify({ version: value.version }));
    have[key] = { version: value.version };
  }
  write(dir, 'tests/bdd/node_modules/.package-lock.json', JSON.stringify({ packages: have }));
  // npm ci deletes node_modules first: this file survives only if it did not run.
  write(dir, 'tests/bdd/node_modules/sentinel.txt', 'kept');
  // No --skip-install.
  const { code, text } = output(() => main(['--target', dir, '--reviewer-model', 'claude-opus-5.5', '--apply']));
  assert.equal(code, 0, text);
  assert.match(text, /npm ci was not run again/);
  assert.match(text, /reviewer claude-opus-5\.5 \/ high/);
  assert.equal(readConfig(dir).models.reviewer, 'claude-opus-5.5');
  assert.equal(read(dir, 'tests/bdd/node_modules/sentinel.txt'), 'kept');
});

test('a bad value from a hand-edited kit.json is named there, not as a flag', () => {
  const dir = tempDir();
  assert.equal(run(dir, [...BASE, '--apply']), 0);
  const file = path.join(dir, 'migration/kit.json');
  const saved = JSON.parse(read(dir, 'migration/kit.json'));
  saved.efforts.analyst = 'banana';
  fs.writeFileSync(file, JSON.stringify(saved));
  assert.throws(() => settings(parseArgs(['--target', dir])), /migration\/kit\.json efforts\.analyst must be one of/);
  assert.throws(() => settings(parseArgs(['--target', dir, '--analyst-effort', 'banana'])), /--analyst-effort must be one of/);
  assert.equal(settings(parseArgs(['--target', dir, '--subagent-effort', 'low'])).efforts.analyst, 'low');
});

test('a broken migration/kit.json stops setup and stays as it is', () => {
  const dir = tempDir();
  run(dir, [...BASE, '--apply']);
  const broken = read(dir, 'migration/kit.json').replace('"PHP"', String.raw`"legacy\src"`);
  write(dir, 'migration/kit.json', broken);
  assert.match(configProblem(dir), /migration\/kit\.json is not valid JSON .* a backslash in a path is written as \/ or \\\\$/);
  assert.equal(readConfig(dir), null);
  const { code, text } = output(() => main(['--target', dir, ...BASE, '--apply']));
  assert.notEqual(code, 0);
  assert.match(text, /kit\.json is not valid JSON.*Nothing was changed/);
  assert.equal(read(dir, 'migration/kit.json'), broken);
  write(dir, 'migration/kit.json', '[]');
  assert.match(configProblem(dir), /does not hold the settings/);
  assert.equal(configProblem(tempDir()), null, 'not set up is not a problem');
});
