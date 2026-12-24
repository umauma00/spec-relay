import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { decide, main, editPaths, writesRecord, writesQuestions, recordsDecision, SHELL_TOOLS, EDIT_TOOLS } from '../scripts/hook.mjs';
import { KIT_ROOT } from '../scripts/config.mjs';
import { tempDir, write, setUpRepo } from './helpers.mjs';

const on = (settings = {}) => setUpRepo({ hooks: 'on', ...settings });
const edit = (cwd, file, extra = {}) => decide({ cwd, toolName: 'edit', toolArgs: { path: file }, ...extra });
const shell = (cwd, command, extra = {}) => decide({ cwd, toolName: 'powershell', toolArgs: { command }, ...extra });
const sub = { agentType: 'spec-relay-analyst', agentId: 'a1' };

test('hooks.json runs the hook before exactly the tools hook.mjs knows, and always exits 0', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'com.github.copilot/hooks/hooks.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(hooks), ['preToolUse']);
  const [entry] = hooks.preToolUse;
  assert.deepEqual(entry.matcher.split('|').sort(), [...SHELL_TOOLS, ...EDIT_TOOLS].sort());
  // Either root variable finds the hook; a missing script warns on stderr
  // instead of the hook going silently off, and the call still goes through.
  for (const command of [entry.bash, entry.powershell]) {
    assert.match(command, /PLUGIN_ROOT/);
    assert.match(command, /COPILOT_PLUGIN_ROOT/);
    assert.match(command, /scripts\/hook\.mjs/);
    assert.match(command, /the hook is off/);
  }
  assert.match(entry.bash, />&2/);
  assert.match(entry.powershell, /\[Console\]::Error\.WriteLine/);
  assert.match(entry.powershell, /; exit 0$/);
  // The bash form, run for real: with only COPILOT_PLUGIN_ROOT it runs the
  // hook, and with neither variable it warns and still exits 0.
  if (process.platform !== 'win32') {
    const payload = JSON.stringify({ cwd: '/tmp', toolName: 'edit', toolArgs: { path: 'x.php' } });
    const found = spawnSync('bash', ['-c', entry.bash], { input: payload, encoding: 'utf8', env: { ...process.env, PLUGIN_ROOT: '', COPILOT_PLUGIN_ROOT: KIT_ROOT } });
    assert.deepEqual([found.status, found.stderr], [0, '']);
    const missing = spawnSync('bash', ['-c', entry.bash], { input: payload, encoding: 'utf8', env: { ...process.env, PLUGIN_ROOT: '', COPILOT_PLUGIN_ROOT: '' } });
    assert.equal(missing.status, 0);
    assert.match(missing.stderr, /scripts\/hook\.mjs not found .* the hook is off/);
    const badRoot = spawnSync('bash', ['-c', entry.bash], { input: payload, encoding: 'utf8', env: { ...process.env, PLUGIN_ROOT: path.join(tempDir(), 'missing'), COPILOT_PLUGIN_ROOT: '' } });
    assert.equal(badRoot.status, 0);
    assert.match(badRoot.stderr, /scripts\/hook\.mjs not found .* the hook is off/);
  }
});

test('off by default: nothing is denied', () => {
  const dir = setUpRepo();
  assert.equal(edit(dir, 'legacy.php'), null);
  assert.equal(edit(dir, 'migration/kit.json'), null);
  assert.equal(shell(dir, 'Set-Content migration/approvals.json x'), null);
});

test('outside a spec-relay repository nothing is denied', () => {
  const dir = tempDir();
  assert.equal(edit(dir, 'index.php'), null);
  assert.equal(shell(dir, 'rm -rf migration/runs'), null);
});

test('with source root ".", agents change only migration/, tests/bdd/ and the target root', () => {
  const dir = on();
  assert.match(edit(dir, 'index.php'), /with the source root "\."/);
  assert.match(edit(dir, 'tests/unit/a.php'), /source root/);
  for (const ok of ['migration/plan.md', 'migration/features/受注/注文/注文.feature', 'tests/bdd/steps/ORD.mjs', 'app/src/Main.java']) assert.equal(edit(dir, ok), null, ok);
  // A view of str_replace_editor writes nothing.
  assert.equal(decide({ cwd: dir, toolName: 'str_replace_editor', toolArgs: { command: 'view', path: 'index.php' } }), null);
});

test('with a source folder, it is read-only and the rest is free', () => {
  const dir = on({ sourceRoot: 'legacy', targetRoot: 'app' });
  assert.match(edit(dir, 'legacy/cart.php'), /under the source root legacy/);
  assert.equal(edit(dir, 'README.md'), null);
  assert.equal(edit(dir, 'app/x.java'), null);
});

test('what the kit\'s scripts write is denied to every agent, the orchestrator too', () => {
  const dir = on();
  assert.match(edit(dir, 'migration/kit.json'), /person's settings/);
  assert.match(edit(dir, 'Migration/Approvals.json'.toLowerCase()), /bdd\.mjs approve/);
  assert.match(edit(dir, 'migration/runs/old/ORD.json'), /bdd\.mjs run/);
  assert.match(edit(dir, 'migration/review/ORD/resolutions.json'), /resolution/);
  assert.match(edit(dir, 'migration/review/ORD/agreed.json'), /review, import, agree/);
  for (const command of [
    'Set-Content -Path migration/approvals.json -Value "{}"',
    'echo {} > migration/review/ORD/agreed.json',
    'node -e "require(\'fs\').writeFileSync(\'migration/runs/new/ORD.json\', \'{}\')"',
    'Remove-Item migration\\runs\\old -Recurse',
    '[System.IO.File]::WriteAllText("migration/kit.json", "{}")',
  ]) assert.match(shell(dir, command), /written only by the kit's scripts/, command);
  assert.equal(shell(dir, 'Get-Content migration/review/ORD/agreed.json'), null);
  assert.match(shell(dir, 'git checkout HEAD~1 -- migration/approvals.json'), /written only/);
  assert.match(shell(dir, 'git restore migration\\review\\ORD'), /written only/);
  assert.equal(shell(dir, 'node "C:/kit/scripts/bdd.mjs" run old --base http://localhost:8080'), null);
});

test('a cd into the repository is followed', () => {
  const dir = on();
  const outside = tempDir();
  assert.match(shell(outside, `cd "${dir}"; Set-Content migration/kit.json x`), /written only/);
});

test('only the orchestrator records the person\'s decisions', () => {
  const dir = on();
  for (const command of ['approve survey', 'import answers.json', 'resolution import file.json', 'decision import file.json', 'accept --reviewer A --reason OK', 'agree ORD', 'reopen ORD']) {
    const line = `node "C:/kit/scripts/bdd.mjs" ${command}`;
    assert.equal(recordsDecision(line), true);
    assert.match(shell(dir, line, sub), /only the orchestrator/, command);
    assert.equal(shell(dir, line), null, command);
    assert.equal(shell(dir, line, { agentType: 'spec-relay-orchestrator' }), null, command);
  }
  assert.equal(shell(dir, 'node "C:/kit/scripts/bdd.mjs" status', sub), null);
  // Options before the command do not hide it.
  assert.match(shell(dir, 'node "C:/kit/scripts/bdd.mjs" --root . approve survey', sub), /only the orchestrator/);
  assert.match(shell(dir, 'node bdd.mjs --root "C:/a b" agree ORD', sub), /only the orchestrator/);
  assert.equal(recordsDecision('node bdd.mjs agreed'), false);
});

test('an agreed feature\'s folder is closed until it is reopened', () => {
  const dir = on();
  write(dir, 'migration/features/受注/注文/注文.feature', '# language: ja\n# 元の @id:RET は返品\n@id:ORD\n機能: 注文\n');
  write(dir, 'migration/features/受注/返品/返品.feature', '# language: ja\n@id:RET\n機能: 返品\n');
  assert.equal(edit(dir, 'migration/features/受注/注文/注文.feature'), null);
  write(dir, 'migration/review/ORD/agreed.json', '{}\n');
  assert.match(edit(dir, 'migration/features/受注/注文/注文.feature'), /is agreed/);
  assert.equal(edit(dir, 'migration/features/受注/返品/返品.feature'), null);
  // reopen moves agreed.json aside.
  fs.renameSync(path.join(dir, 'migration/review/ORD/agreed.json'), path.join(dir, 'migration/review/ORD/agreed-20261217.json'));
  assert.equal(edit(dir, 'migration/features/受注/注文/注文.feature'), null);
});

test('the kit itself is never written', () => {
  const dir = on();
  assert.match(edit(dir, path.join(KIT_ROOT, 'scripts/bdd.mjs')), /part of the spec-relay kit/);
  const plugin = tempDir();
  assert.match(decide({ cwd: dir, toolName: 'create', toolArgs: { path: path.join(plugin, 'x.md') } }, { pluginRoot: plugin }), /part of the spec-relay kit/);
});

test('patches: every file they touch is checked', () => {
  assert.deepEqual(editPaths({ input: '*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n*** Add File: c.txt\n*** End Patch' }), ['a.txt', 'b.txt', 'c.txt']);
  assert.deepEqual(editPaths({ patch: '--- a/x.php\n+++ b/y.php\n@@\n' }), ['x.php', 'y.php']);
  const dir = on();
  assert.match(decide({ cwd: dir, toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: migration/plan.md\n*** Add File: index.php\n*** End Patch' }), /index\.php/);
});

test('writesRecord reads the usual ways to write a file', () => {
  for (const yes of ['tee migration/runs/x', 'cp a migration/kit.json', 'Out-File -FilePath migration/review/a', 'python -c "open(\'migration/approvals.json\',\'w\')"']) assert.ok(writesRecord(yes), yes);
  for (const no of ['cat migration/kit.json', 'node bdd.mjs review ORD', 'git add migration/review', 'Set-Content migration/questions.json x']) assert.equal(writesRecord(no), false, no);
  for (const yes of ['Set-Content migration/questions.json x', 'echo x > migration/questions.md', 'node -e "require(\'fs\').writeFileSync(\'migration/questions.json\',\'{}\')"', 'git checkout -- migration/questions.md']) assert.ok(writesQuestions(yes), yes);
  for (const no of ['cat migration/questions.json', 'Get-Content migration/questions.md', 'node bdd.mjs questions sync', 'Set-Content migration/questions.json.bak x']) assert.equal(writesQuestions(no), false, no);
});

test('only the orchestrator writes questions and schema exceptions (edit and shell)', () => {
  const dir = on();
  const orch = { agentType: 'spec-relay-orchestrator' };
  for (const file of ['migration/questions.json', 'migration/questions.md', 'migration/schema-exceptions.json']) {
    assert.equal(edit(dir, file), null, `default agent edit ${file}`);
    assert.equal(edit(dir, file, orch), null, `orchestrator edit ${file}`);
    assert.match(edit(dir, file, sub), /only the orchestrator writes/, `subagent edit ${file}`);
    const patch = `*** Begin Patch\n*** Update File: ${file}\n*** End Patch`;
    assert.equal(decide({ cwd: dir, toolName: 'apply_patch', toolArgs: patch, ...orch }), null, `orchestrator patch ${file}`);
    assert.match(decide({ cwd: dir, toolName: 'apply_patch', toolArgs: patch, ...sub }), /only the orchestrator writes/, `subagent patch ${file}`);
    for (const cmd of [
      `Set-Content -Path ${file} -Value "x"`,
      `echo x > ${file}`,
      `node -e "require('fs').writeFileSync('${file}', 'x')"`,
    ]) {
      assert.equal(shell(dir, cmd), null, `default agent shell ${cmd}`);
      assert.equal(shell(dir, cmd, orch), null, `orchestrator shell ${cmd}`);
      assert.match(shell(dir, cmd, sub), /only the orchestrator writes/, `subagent shell ${cmd}`);
    }
    assert.equal(shell(dir, `Get-Content ${file}`, sub), null, `subagent read ${file}`);
  }
});

test('main prints an ASCII deny, nothing otherwise, and survives bad input', () => {
  const dir = on();
  const out = main(JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: 'migration/kit.json' } }));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: verifies hook output stays strictly ASCII.
  assert.match(out, /^[\x00-\x7f]+$/);
  assert.equal(JSON.parse(out).permissionDecision, 'deny');
  // A Japanese path in the reason comes out escaped, so a CP932 console
  // cannot garble it; the parsed reason still reads as written.
  const ja = main(JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: '受注/注文.php' } }));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the whole ASCII range, on purpose
  assert.match(ja, /^[\x00-\x7f]+$/);
  assert.match(JSON.parse(ja).permissionDecisionReason, /受注\/注文\.php/);
  // A BOM before the payload is read past.
  assert.match(main(`\uFEFF${JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: 'migration/kit.json' } })}`), /deny/);
  assert.equal(main(JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: 'migration/plan.md' } })), '');
  assert.equal(main('not json'), '');
  assert.equal(main(''), '');
  // The VS Code compatible snake_case form.
  assert.match(main(JSON.stringify({ cwd: dir, tool_name: 'create', tool_input: { file_path: 'index.php' } })), /deny/);
  // Run as a process, it exits 0 either way.
  const r = spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts/hook.mjs')], { input: 'garbage', encoding: 'utf8' });
  assert.equal(r.status, 0);
  // Broken settings cannot say whether the hook is on: it says so instead of staying silent.
  write(dir, 'migration/kit.json', '{ "hooks": "on", "sourceRoot": "a\\src" }');
  const broken = spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts/hook.mjs')], { input: JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: 'index.php' } }), encoding: 'utf8' });
  assert.equal(broken.status, 0);
  assert.equal(broken.stdout, '');
  assert.match(broken.stderr, /kit\.json is not valid JSON.*the hook is off until it is corrected/);
});

test('agents cannot edit the inventory settings, decisions or sealed manifest', () => {
  const dir = on();
  for (const file of ['migration/analysis/config.json', 'migration/analysis/manifest.json', 'migration/analysis/features/ORD.json']) {
    assert.ok(edit(dir, file));
    assert.ok(shell(dir, `Set-Content ${file} x`));
  }
  // Deleting the whole folder, or cd-ing into it first, is the same write.
  assert.ok(shell(dir, 'Remove-Item -Recurse migration/analysis'));
  assert.ok(shell(dir, 'rm -rf migration/analysis'));
  assert.ok(shell(dir, 'cd migration/analysis; rm config.json'));
  assert.ok(shell(dir, 'Set-Location migration/analysis; Set-Content manifest.json x'));
  // The same write spelled from migration/ or from inside features/.
  assert.ok(shell(dir, 'cd migration; rm analysis/config.json'));
  assert.ok(shell(dir, 'cd migration; Set-Content analysis/features/ORD.json x'));
  assert.ok(shell(dir, 'cd migration/analysis/features; rm ORD.json'));
  assert.ok(shell(dir, 'cd migration/analysis/features; Set-Content ORD.json x'));
  // Reading them is not a write.
  assert.equal(shell(dir, 'cd migration/analysis; Get-Content config.json'), null);
  assert.equal(shell(dir, 'cd migration; Get-Content analysis/config.json'), null);
});
