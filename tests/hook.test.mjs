import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, main, archiveCalls, editPaths, findRoot, SHELL_TOOLS, EDIT_TOOLS } from '../scripts/hook.mjs';
import { tempDir, writeChecked as write } from './helpers.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(KIT, 'scripts/hook.mjs');
const SPEC = '## ADDED Requirements\n\n### Requirement: Add two numbers\nThe system SHALL add.\n\n#### Scenario: s\n- **WHEN** x\n- **THEN** y\n';

function project({ hooks = 'on', source = 'src', target = 'ts' } = {}) {
  const dir = tempDir();
  write(dir, 'openspec/config.yaml', `# spec-relay: managed by scripts/setup.mjs. Edit the values; keep this line.\nschema: spec-relay-extract\n\ncontext: |\n  Source root (read-only; only openspec/ and the target root may change): ${source}\n  Target root (new implementation): ${target}\n  Artifact language: ja\n  Hook enforcement (on or off; on denies archives that fail the gate and agent writes to protected files): ${hooks}\n`);
  write(dir, 'openspec/changes/archive/2026-11-01-survey/capabilities.md', '1. `billing/invoice`\n   - `src/`\n');
  const C = 'openspec/changes/extract-billing-invoice';
  write(dir, `${C}/.openspec.yaml`, 'schema: spec-relay-extract\n');
  write(dir, `${C}/specs/billing/invoice/spec.md`, SPEC);
  write(dir, `${C}/screens.md`, '# Screens\n\nNone\n');
  write(dir, `${C}/questions.md`, '# Questions\n\nNone\n');
  write(dir, `${C}/source-map.md`, '| Path | Role | In scope |\n|---|---|---|\n| src/a.php | invoice | full |\n');
  write(dir, `${C}/trace.md`, '| Requirement | Source | Existing tests |\n|---|---|---|\n| Add two numbers | src/a.php:add:1 | none |\n');
  write(dir, 'src/a.php', '<?php\n');
  write(dir, `${C}/coverage.md`, '| Site | Verdict | Evidence |\n|---|---|---|\n');
  write(dir, `${C}/crosscheck.md`, '| Item | Verdict | Evidence |\n|---|---|---|\n| R1 Add two numbers | confirmed | src/a.php:1 |\n');
  write(dir, `${C}/review.md`, 'Reviewer: Uma\n- [ ] R1 Add two numbers\n');
  return dir;
}
const shell = (dir, command, extra = {}) => decide({ cwd: dir, toolName: 'powershell', toolArgs: { command }, ...extra }, { pluginRoot: KIT });
const edit = (dir, file, extra = {}) => decide({ cwd: dir, toolName: 'edit', toolArgs: { path: file }, ...extra }, { pluginRoot: KIT });

test('does nothing outside a spec-relay repository or while enforcement is off', () => {
  const plain = tempDir();
  assert.equal(findRoot(plain), null);
  assert.equal(shell(plain, 'openspec archive extract-billing-invoice --yes'), null);
  const off = project({ hooks: 'off' });
  assert.equal(shell(off, 'openspec archive extract-billing-invoice --yes'), null);
  assert.equal(edit(off, 'src/a.php'), null);
  // A config without the line (kit 0.3.0) is off.
  const old = project();
  write(old, 'openspec/config.yaml', '# spec-relay: managed\ncontext: |\n  Source root: src\n  Target root: ts\n');
  assert.equal(edit(old, 'src/a.php'), null);
});

test('an archive waits for a passing gate, a change name and the orchestrator', () => {
  const dir = project();
  const why = shell(dir, 'openspec.cmd archive "extract-billing-invoice" --yes');
  assert.match(why, /gate.mjs review fails for extract-billing-invoice/);
  assert.match(why, /not ticked: R1 Add two numbers/);
  assert.match(why, /Tell the person: レビューで未承認の項目が 1 件あります/);
  assert.match(shell(dir, 'openspec archive --yes'), /name the change/);
  write(dir, 'openspec/changes/extract-billing-invoice/review.md', 'Reviewer: Uma\n- [x] R1 Add two numbers\n- [x] S0 This capability has no screens\n');
  assert.equal(shell(dir, 'openspec archive extract-billing-invoice --yes'), null);
  // In a subfolder of the repository too.
  fs.mkdirSync(path.join(dir, 'ts/app'), { recursive: true });
  assert.equal(shell(path.join(dir, 'ts/app'), 'openspec archive extract-billing-invoice --yes'), null);
  assert.match(shell(dir, 'openspec archive extract-billing-invoice --yes --skip-specs'), /drop --skip-specs/);
  assert.match(shell(dir, 'openspec archive extract-billing-invoice --yes', { agentType: 'spec-relay-analyst' }), /only the orchestrator archives/);
  // The orchestrator itself may run as a subagent of the default agent.
  assert.equal(shell(dir, 'openspec archive extract-billing-invoice --yes', { agentId: 'o1', agentType: 'spec-relay-orchestrator' }), null);
  // Changes that are not spec-relay's are left to OpenSpec.
  write(dir, 'openspec/changes/add-login/.openspec.yaml', 'schema: spec-driven\n');
  assert.equal(shell(dir, 'openspec archive add-login --yes'), null);
  // A change with a kit step's name is that step, whatever schema it claims.
  write(dir, 'openspec/changes/extract-billing-invoice-v2/.openspec.yaml', 'schema: spec-driven\n');
  assert.match(shell(dir, 'openspec archive extract-billing-invoice-v2 --yes --skip-specs'), /has the name of a spec-relay step but the schema spec-driven: create it with the schema spec-relay-extract/);
  write(dir, 'openspec/changes/target-design/.openspec.yaml', 'schema: spec-driven\n');
  assert.match(shell(dir, 'openspec archive target-design --yes'), /schema spec-relay-target/);
  assert.equal(shell(dir, 'openspec list --json'), null);
  // A port archive needs gate.mjs port-done.
  write(dir, 'openspec/changes/port-billing-invoice/.openspec.yaml', 'schema: spec-relay-port\n');
  write(dir, 'openspec/changes/port-billing-invoice/tasks.md', '- [ ] 1.1 a\n');
  assert.match(shell(dir, 'node x.js; openspec archive port-billing-invoice --yes'), /gate.mjs port-done fails for port-billing-invoice, so it cannot be archived yet: not done: 1.1 a/);
  assert.match(shell(dir, '(Get-Content openspec/config.yaml) -replace "Hook enforcement.*", "off" | Set-Content openspec/config.yaml'), /Hook enforcement line included/);
  assert.match(shell(dir, "sed -i 's/: on$/: off/' openspec/config.yaml"), /Hook enforcement line included/);
  assert.equal(shell(dir, 'Select-String -Path openspec/config.yaml -Pattern "Hook enforcement"'), null);
  // The record of the person's canvas edits is the canvas's to write.
  assert.match(shell(dir, "Add-Content openspec/spec-relay/local/canvas-log.jsonl '{}'"), /only the canvas writes canvas-log/);
  assert.match(shell(dir, 'echo {} >> openspec\\spec-relay\\local\\canvas-log.jsonl'), /only the canvas writes canvas-log/);
  assert.match(shell(dir, 'node -e "require(\'fs\').appendFileSync(\'openspec/spec-relay/local/canvas-log.jsonl\', \'x\')"'), /only the canvas writes canvas-log/);
  assert.equal(shell(dir, 'Get-Content openspec/spec-relay/local/canvas-log.jsonl'), null, 'reading it is fine');
  // Other ways to write the call.
  write(dir, 'openspec/changes/extract-billing-invoice/review.md', 'Reviewer: Uma\n- [ ] R1 Add two numbers\n');
  for (const command of ['npx @fission-ai/openspec@2.0.0 archive extract-billing-invoice --yes', 'openspec.ps1 archive extract-billing-invoice', 'openspec --no-color archive extract-billing-invoice', '(openspec archive extract-billing-invoice --yes)', 'powershell -Command "openspec archive extract-billing-invoice --yes"']) {
    assert.match(shell(dir, command), /gate.mjs review fails/, command);
  }
  assert.match(shell(dir, '$c = "extract-billing-invoice"; openspec archive $c --yes'), /write the change name itself/);
  // Mentions are not calls.
  for (const command of ['git commit -m "docs: when to run openspec archive"', 'openspec archive --help', 'Select-String -Path README.md -Pattern "openspec archive"', "git log --grep 'openspec archive'"]) {
    assert.equal(shell(dir, command, { agentType: 'spec-relay-analyst' }), null, command);
  }
  // A cd in the command, or a cwd above the repository.
  const parent = path.dirname(dir);
  assert.match(shell(parent, `cd "${dir}"; openspec archive extract-billing-invoice --yes`), /gate.mjs review fails/);
  assert.match(edit(parent, path.join(dir, 'src/a.php')), /source root src/);
});

test('agents may not write the source, baselines, archives, schemas, settings or the kit', () => {
  const dir = project();
  assert.match(edit(dir, 'src/billing/Invoice.php'), /under the source root src, which is read-only/);
  assert.match(edit(dir, path.join(dir, 'openspec/specs/billing/invoice/spec.md')), /baseline specs change only/);
  assert.match(edit(dir, 'openspec/changes/archive/2026-11-01-survey/capabilities.md'), /record of what was reviewed/);
  assert.match(edit(dir, 'openspec/schemas/spec-relay-extract/schema.yaml'), /installed by setup.mjs/);
  assert.match(edit(dir, 'openspec/spec-relay/tools/package.json'), /pinned OpenSpec/);
  assert.match(edit(dir, 'openspec/spec-relay/kit.json'), /kit version/);
  assert.match(edit(dir, 'openspec/spec-relay/db/sales/dbo/Tables/Orders.sql'), /database definitions are exported/);
  assert.match(edit(dir, 'openspec/config.yaml'), /person's settings/);
  assert.match(edit(dir, path.join(KIT, 'scripts/gate.mjs')), /part of the spec-relay kit/);
  assert.equal(edit(dir, 'ts/billing/invoice.ts'), null);
  assert.equal(edit(dir, 'openspec/changes/extract-billing-invoice/review.md'), null);
  assert.equal(edit(dir, path.join(path.dirname(dir), 'elsewhere.txt')), null);
  // Subagents leave review.md, questions.md, the plan and the lessons to the orchestrator.
  const sub = { agentId: 'a1', agentType: 'spec-relay-analyst' };
  assert.match(edit(dir, 'openspec/changes/extract-billing-invoice/review.md', sub), /only the orchestrator writes/);
  assert.match(edit(dir, 'openspec/spec-relay/plan.md', sub), /only the orchestrator writes/);
  assert.match(edit(dir, 'openspec/spec-relay/lessons.md', sub), /only the orchestrator writes/);
  assert.match(edit(dir, 'openspec/changes/port-billing-invoice/crosscheck.md', sub), /only the orchestrator writes/);
  assert.match(edit(dir, 'openspec/changes/extract-billing-invoice/walkthrough.md', sub), /only the orchestrator writes/);
  assert.equal(edit(dir, 'openspec/spec-relay/work/extract-billing-invoice/walkthrough/01.md', sub), null);
  assert.match(edit(dir, 'openspec/changes/port-billing-invoice/verify.json'), /only verify\.mjs writes/);
  assert.match(edit(dir, 'openspec/spec-relay/local/canvas-log.jsonl'), /only the canvas writes canvas-log/);
  assert.match(edit(dir, 'openspec/changes/port-billing-invoice/verify.json', sub), /only verify\.mjs writes/);
  assert.match(edit(dir, 'openspec/spec-relay/lessons.md', { agentId: 'i1', agentType: 'spec-relay-implementer' }), /only the orchestrator writes/);
  assert.match(edit(dir, 'openspec/spec-relay/lessons.md', { agentId: 'c1', agentType: 'spec-relay:spec-relay-checker' }), /only the orchestrator writes/);
  assert.equal(edit(dir, 'openspec/changes/extract-billing-invoice/trace.md', sub), null);
  assert.match(edit(dir, 'openspec/changes/finish/checks.md', sub), /finish change's checks\.md and leftovers\.md/);
  assert.match(edit(dir, 'openspec/changes/finish-v2/leftovers.md', sub), /only the orchestrator writes/);
  assert.equal(edit(dir, 'openspec/changes/finish/handover.md', sub), null);
  assert.equal(edit(dir, 'openspec/changes/finish/checks.md'), null, 'the orchestrator proposes the classes');
  assert.match(edit(dir, 'openspec/spec-relay/guide/qa/billing.md', { agentId: 'g1', agentType: 'spec-relay-guide-writer' }), /questions and answers are the person's/);
  assert.equal(edit(dir, 'openspec/spec-relay/guide/code/billing.md', { agentId: 'g1', agentType: 'spec-relay-guide-writer' }), null);
  assert.equal(edit(dir, 'openspec/spec-relay/guide/qa/billing.md'), null, 'the orchestrator saves one on the person\'s word');
  // A subagent that rewrote a guard snapshot could hide its own change.
  assert.match(edit(dir, 'openspec/spec-relay/work/guard/wave-1.json', { agentId: 'a1', agentType: 'spec-relay-analyst' }), /guard snapshots/);
  assert.match(edit(dir, 'openspec/spec-relay/work/guard/wave-1.git.json', { agentId: 'a1', agentType: 'spec-relay-checker' }), /guard snapshots/);
  assert.equal(edit(dir, 'openspec/spec-relay/work/extract-a/crosscheck/01.md', { agentId: 'a1', agentType: 'spec-relay-checker' }), null);
  assert.equal(edit(dir, 'openspec/spec-relay/plan.md', { agentId: 'o1', agentType: 'spec-relay:spec-relay-orchestrator' }), null);
  assert.equal(edit(dir, 'openspec/spec-relay/lessons.md'), null, 'the orchestrator writes the lessons');
  // Viewing is not writing.
  assert.equal(decide({ cwd: dir, toolName: 'str_replace_editor', toolArgs: { command: 'view', path: 'src/a.php' } }, { pluginRoot: KIT }), null);
  // Removed lines that start with "-- " (SQL comments) are not file headers.
  assert.equal(decide({ cwd: dir, toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: ts/db/migrate.sql\n@@\n--- old comment\n+-- new comment\n*** End Patch\n' }, { pluginRoot: KIT }), null);
  // Windows paths: backslashes, and a different letter case on case-insensitive file systems.
  assert.match(edit(dir, 'src\\billing\\Invoice.php'.replace(/\\/g, path.sep)), /source root src/);
  if (process.platform === 'win32' || process.platform === 'darwin') assert.match(edit(dir, 'SRC/a.php'), /source root src/);
  // An apply_patch text and the VS Code compatible payload are read too.
  assert.match(decide({ cwd: dir, toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: src/a.php\n@@\n-a\n+b\n*** End Patch\n' }, { pluginRoot: KIT }), /source root src/);
  assert.match(decide({ cwd: dir, tool_name: 'create', tool_input: { file_path: 'src/new.php' } }, { pluginRoot: KIT }), /source root src/);
});

test('with the source root ".", agents write only openspec/ and the target root', () => {
  const dir = project({ source: '.', target: 'ts' });
  assert.match(edit(dir, 'Invoice.cs'), /with the source root "\."/);
  assert.match(edit(dir, '.github/agents/x.agent.md'), /with the source root "\."/);
  assert.equal(edit(dir, 'ts/Invoice.ts'), null);
  assert.equal(edit(dir, 'openspec/changes/extract-billing-invoice/trace.md'), null);
});

test('parses archive calls and patch paths', () => {
  assert.deepEqual(archiveCalls('npx @fission-ai/openspec archive survey -y && echo ok'), [{ name: 'survey', literal: true, flags: ['-y'] }]);
  assert.deepEqual(archiveCalls('node "C:/kit/scripts/openspec.mjs" archive port-a --yes'), [{ name: 'port-a', literal: true, flags: ['--yes'] }]);
  assert.deepEqual(archiveCalls('openspec archived-list; myopenspec archive x'), []);
  assert.deepEqual(archiveCalls('openspec archive --store s x'), [{ name: 'x', literal: true, flags: ['--store'] }]);
  assert.deepEqual(editPaths({ input: '--- a/src/x.php\n+++ b/src/x.php\n@@ -1 +1 @@\n--- not a header\n' }), ['src/x.php']);
  assert.deepEqual(editPaths({ path: 'a', filePath: 'b' }), ['a', 'b']);
});

test('prints one deny object or nothing, and always exits 0', () => {
  const dir = project();
  assert.equal(main('not json'), '');
  const out = JSON.parse(main(JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: JSON.stringify({ path: 'src/a.php' }) }), { pluginRoot: KIT }));
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /^spec-relay: spec-relay does not let agents write src\/a.php/);
  const run = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: 'src/a.php' } }), encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(JSON.parse(run.stdout).permissionDecision, 'deny');
  // A Japanese reason travels as ASCII escapes, so a console code page cannot garble it.
  write(dir, 'openspec/changes/extract-billing-invoice/review.md', 'Reviewer: Uma\n- [ ] R1 Add two numbers\n');
  const ja = main(JSON.stringify({ cwd: dir, toolName: 'bash', toolArgs: { command: 'openspec archive extract-billing-invoice --yes' } }), { pluginRoot: KIT });
  assert.match(ja, /^[\x20-\x7e]+$/);
  assert.match(JSON.parse(ja).permissionDecisionReason, /レビューで未承認の項目が 1 件/);
  assert.equal(JSON.parse(main(`\uFEFF${JSON.stringify({ cwd: dir, toolName: 'edit', toolArgs: { path: 'src/a.php' } })}`, { pluginRoot: KIT })).permissionDecision, 'deny');
  const quiet = spawnSync(process.execPath, [HOOK], { input: '', encoding: 'utf8' });
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, '');
});

test('hooks.json runs the hook for shell and edit tools and never exits non-zero', () => {
  const config = JSON.parse(fs.readFileSync(path.join(KIT, 'com.github.copilot/hooks/hooks.json'), 'utf8'));
  assert.equal(config.version, 1);
  const [entry] = config.hooks.preToolUse;
  assert.deepEqual(entry.matcher.split('|'), [...SHELL_TOOLS, ...EDIT_TOOLS]);
  assert.doesNotMatch('view', new RegExp(`^(?:${entry.matcher})$`));
  assert.match(entry.bash, /\$PLUGIN_ROOT\/scripts\/hook\.mjs" \|\| true$/);
  assert.match(entry.powershell, /\$env:PLUGIN_ROOT\/scripts\/hook\.mjs"; exit 0$/);
  // Run the entry the way the host does: through the platform's shell, with the
  // payload on stdin. A missing hook script must still exit 0.
  const payload = JSON.stringify({ cwd: project(), toolName: 'edit', toolArgs: { path: 'src/a.php' } });
  const shells = process.platform === 'win32'
    ? [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', entry.powershell]], ['pwsh', ['-NoProfile', '-NonInteractive', '-Command', entry.powershell]]]
    : [['bash', ['-c', entry.bash]]];
  for (const [exe, args] of shells) {
    if (spawnSync(exe, [...args.slice(0, -1), 'exit 0'], { encoding: 'utf8' }).error) continue;
    const denied = spawnSync(exe, args, { env: { ...process.env, PLUGIN_ROOT: KIT }, input: payload, encoding: 'utf8' });
    assert.equal(denied.status, 0, exe);
    assert.equal(JSON.parse(denied.stdout.trim()).permissionDecision, 'deny', exe);
    const missing = spawnSync(exe, args, { env: { ...process.env, PLUGIN_ROOT: path.join(KIT, 'nonexistent') }, input: payload, encoding: 'utf8' });
    assert.equal(missing.status, 0, exe);
    assert.equal(missing.stdout.trim(), '', exe);
  }
});

test('only the orchestrator runs the scripts that write review.md, a port design and the finish checks', () => {
  const dir = project();
  const sub = { agentId: 'i1', agentType: 'spec-relay-implementer' };
  for (const command of ['node "C:/kit/scripts/draft.mjs" review --change extract-billing-invoice --update', 'node draft.mjs port-design --change port-billing-invoice', 'node "C:/kit/scripts/finish.mjs" run --change finish', 'node "C:/kit/scripts/wave.mjs" merge wave-3 --into openspec/changes/extract-billing-invoice/crosscheck.md --parts x.md', 'node wave.mjs accept wave-3 openspec/spec-relay/plan.md', 'node wave.mjs keep wave-3 src/a.php', 'node "C:/kit/scripts/gate.mjs" guard --save wave-3']) {
    assert.match(shell(dir, command, sub), /only the orchestrator runs draft\.mjs/, command);
    assert.equal(shell(dir, command), null, command);
  }
  assert.equal(shell(dir, 'node draft.mjs items --change extract-billing-invoice', sub), null);
  assert.equal(shell(dir, 'node finish.mjs collect', sub), null);
  assert.equal(shell(dir, 'node wave.mjs check wave-3', sub), null, 'a check writes nothing');
});
