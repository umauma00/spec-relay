import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { KIT_ROOT } from '../scripts/config.mjs';

const read = (rel) => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8');

function frontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, 'missing frontmatter');
  return Object.fromEntries(match[1].split('\n').map((line) => {
    const i = line.indexOf(':');
    return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
  }));
}

test('plugin, marketplace and package versions match', () => {
  const plugin = JSON.parse(read('plugin.json'));
  const market = JSON.parse(read('.github/plugin/marketplace.json'));
  const pkg = JSON.parse(read('package.json'));
  assert.equal(market.plugins[0].name, plugin.name);
  for (const version of [market.metadata.version, market.plugins[0].version, pkg.version]) {
    assert.equal(version, plugin.version);
  }
});

test('the license is stated the same everywhere, and the README counts the pinned scenario packages as the lockfile does', () => {
  assert.match(read('LICENSE'), /^MIT License\n\nCopyright \(c\) \d{4} /);
  assert.equal(JSON.parse(read('plugin.json')).license, 'MIT');
  assert.equal(JSON.parse(read('package.json')).license, 'MIT');
  // What setup has npm install next to a migration: no license outside the permissive ones the README names.
  const counts = {};
  for (const [name, pkg] of Object.entries(JSON.parse(read('templates/bdd/package-lock.json')).packages)) {
    if (name) counts[pkg.license ?? 'none'] = (counts[pkg.license ?? 'none'] ?? 0) + 1;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const said = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([license, n]) => `${license} ${n}`).join('、');
  assert.ok(read('README.md').includes(`${total} 個のライセンスは、${said} です`), `README should say: ${total} 個のライセンスは、${said} です`);
});

test('agents have names matching their files and valid relative links', () => {
  const dir = 'com.github.copilot/agents';
  const files = fs.readdirSync(path.join(KIT_ROOT, dir));
  assert.deepEqual(files.sort(), ['spec-relay-analyst.agent.md', 'spec-relay-checker.agent.md', 'spec-relay-implementer.agent.md', 'spec-relay-orchestrator.agent.md', 'spec-relay-reviewer.agent.md']);
  for (const file of files) {
    const text = read(path.join(dir, file));
    const meta = frontmatter(text);
    assert.equal(meta.name, file.replace('.agent.md', ''));
    assert.ok(meta.description);
    assert.doesNotThrow(() => JSON.parse(meta.tools));
    for (const [, link] of text.matchAll(/\]\((\.[^)#]+)\)/g)) {
      assert.ok(fs.existsSync(path.resolve(KIT_ROOT, dir, link)), `${file}: broken link ${link}`);
    }
  }
});

// The trial's tasks break the agents' usual rules (paths, formats, replies), so
// each definition must say that a trial task is done as written (0.90.0 lost this).
test('every subagent definition carries the environment-trial exception with its paths', () => {
  const paths = {
    analyst: ['migration/.work/trial/analyst.md'],
    checker: ['migration/.work/trial/checker.md'],
    reviewer: ['migration/.work/trial/reviewer.md'],
    implementer: ['spec-relay-trial.md', 'migration/.work/trial/implementer.md'],
  };
  for (const [role, files] of Object.entries(paths)) {
    const text = read(`com.github.copilot/agents/spec-relay-${role}.agent.md`).replace(/\s+/g, ' ');
    assert.match(text, /A task that starts with `spec-relay environment trial`/, role);
    assert.match(text, /reply `done`/, role);
    // Before the role's own rules, so that a model reads the exception first.
    const raw = read(`com.github.copilot/agents/spec-relay-${role}.agent.md`);
    const body = raw.slice(raw.indexOf('\n---\n') + 5);
    const first = body.search(/\n(?:## |- )/);
    assert.ok(body.indexOf('spec-relay environment') < (first < 0 ? Infinity : first), `${role}: the exception comes first`);
    assert.match(text, /wins over everything below/, role);
    for (const file of files) assert.ok(text.includes(`\`${file}\``), `${role}: ${file}`);
  }
});

// What the skill hands a subagent must be allowed by that subagent's own rules,
// or a literal model refuses it (as the trial did in 0.90.0 to 0.93.0).
test('the subagents allow what the skill gives them: source root ".", the skeleton, the replies', () => {
  const text = (role) => read(`com.github.copilot/agents/spec-relay-${role}.agent.md`).replace(/\s+/g, ' ');
  for (const role of ['analyst', 'implementer']) assert.match(text(role), /When the source root is (?:the repository's root )?\(`\.`\), the old code is everything outside `migration\/`, `tests\/bdd\/` and the target root/, role);
  assert.match(text('implementer'), /\*\*The skeleton\.\*\* A task that says it builds the skeleton/);
  assert.match(read('skills/spec-relay/SKILL.md').replace(/\s+/g, ' '), /one implementer task, which says that it builds the skeleton/);
  assert.match(text('analyst'), /`tests\/bdd\/stubs\/<name>\/<ID>\.json`/);
  assert.match(text('checker'), /under `migration\/\.work\/`/);
  assert.match(text('reviewer'), /under `migration\/\.work\/`/);
});

test('the skill is hidden and the kit files it names exist', () => {
  const text = read('skills/spec-relay/SKILL.md');
  const meta = frontmatter(text);
  assert.equal(meta.name, 'spec-relay');
  assert.equal(meta['user-invocable'], 'false');
  for (const [, link] of text.matchAll(/\]\((\.[^)#]+)\)/g)) {
    assert.ok(fs.existsSync(path.resolve(KIT_ROOT, 'skills/spec-relay', link)), `broken link ${link}`);
  }
  for (const rel of ['scripts/setup.mjs', 'scripts/doctor.mjs', 'scripts/bdd.mjs', 'docs/WORKFLOW.md', 'docs/BDD.md', 'docs/DATABASE.md']) {
    assert.ok(text.includes(rel.split('/').pop()), `skill does not mention ${rel}`);
    assert.ok(fs.existsSync(path.join(KIT_ROOT, rel)), `${rel} is missing`);
  }
  // Every bdd.mjs command the skill runs exists.
  const usage = read('scripts/bdd.mjs');
  for (const [, command] of text.matchAll(/bdd\.mjs" (\w+)/g)) assert.match(usage, new RegExp(`node bdd\\.mjs ${command}\\b`), command);
  // Nothing of the OpenSpec flow is left in what the agents read.
  for (const file of ['skills/spec-relay/SKILL.md', ...fs.readdirSync(path.join(KIT_ROOT, 'com.github.copilot/agents')).map((f) => `com.github.copilot/agents/${f}`)]) {
    assert.doesNotMatch(read(file), /openspec(?!-leftover)|gate\.mjs|review\.md|(?<!canvas_)capabilit/i, file);
  }
});

test('the person\'s database rule is in the design template, the skill and the implementer', () => {
  assert.match(read('templates/migration/design.md'), /テーブル名・カラム名・カラムの数を元とできるだけ同じにします/);
  assert.match(read('skills/spec-relay/SKILL.md'), /table names, column names and the number of columns/);
  assert.match(read('com.github.copilot/agents/spec-relay-implementer.agent.md'), /table\s+names, column names and number of columns/);
});

test('the plan and inventory templates have the columns bdd.mjs reads', async () => {
  const { tableRows } = await import('../scripts/bdd.mjs');
  // The example rows are skipped, so a fresh template lists no feature.
  assert.deepEqual(tableRows(read('templates/migration/plan.md'), /機能/), []);
  assert.match(read('templates/migration/plan.md'), /^\| 順番 \| ID \| 機能 \| コンテキスト \| 入口 \|$/m);
  assert.match(read('templates/migration/survey/inventory.md'), /^\| 入口 \| 種類 \| コンテキスト \| 何をするか \| 元のファイル \|$/m);
});

test('doctor names every kit file setup and the agents need, and they exist', async () => {
  const { checkKit } = await import('../scripts/doctor.mjs');
  const result = checkKit({ kitRoot: KIT_ROOT, kitVersion: 'x', exists: (f) => fs.existsSync(f), t: (ja, en) => en });
  assert.equal(result.level, 'ok', result.message);
});

// Every subagent role of kit.json is an agent the kit ships, and doctor (which
// loads no kit module before its Node.js check) lists the same roles.
test('the subagent roles of the settings, the trial and the agents are the same', async () => {
  const config = await import('../scripts/config.mjs');
  const doctor = await import('../scripts/doctor.mjs');
  assert.deepEqual(doctor.ROLES, config.ROLES);
  assert.deepEqual(doctor.DEFAULT_EFFORT, config.DEFAULTS.efforts);
  // The docs that list the roles name the reviewer too.
  for (const doc of ['docs/SETUP.md', 'docs/WORKFLOW.md', 'docs/DEVELOPMENT.md', 'docs/SAFEGUARDS.md']) assert.match(read(doc), /レビュー担当/, doc);
  for (const role of config.ROLES) assert.ok(fs.existsSync(path.join(KIT_ROOT, `com.github.copilot/agents/spec-relay-${role}.agent.md`)), role);
  const skill = read('skills/spec-relay/SKILL.md').replace(/\s+/g, ' ');
  for (const role of config.ROLES) assert.ok(skill.includes(`spec-relay-${role}`), `the skill names spec-relay-${role}`);
});

// The reviewer reviews at the checkpoints the skill names, each in a new task
// and with its own review file, and the agent has a section for each.
test('the reviewer: the checkpoints of the skill, a clean context, one review file each', () => {
  const skill = read('skills/spec-relay/SKILL.md').replace(/\s+/g, ' ');
  const agent = read('com.github.copilot/agents/spec-relay-reviewer.agent.md');
  for (const section of ['Survey review', 'Design review', 'Scenario review', 'Implementation review', 'Stuck review']) {
    assert.match(agent, new RegExp(`^## ${section}$`, 'm'), section);
    assert.ok(skill.toLowerCase().includes(section.toLowerCase()), `the skill names the ${section.toLowerCase()}`);
  }
  for (const file of ['migration/.work/review/survey.md', 'migration/.work/review/design.md', 'migration/.work/<ID>/review-scenarios.md', 'migration/.work/<ID>/review-new.md', 'migration/.work/<ID>/review-stuck-old.md', 'migration/.work/<ID>/review-stuck-new.md']) {
    assert.ok(skill.includes(`\`${file}\``), file);
  }
  assert.match(skill, /Start a new reviewer task for every review and every recheck/);
  // Each step starts its review, and a recheck has its own file name.
  for (const phrase of [/one reviewer task reviews the survey files, plan\.md and the questions together/, /One reviewer task then reviews the draft against the survey/,
    /\*\*Checker and reviewer tasks\*\*, at the same time/, /start one reviewer task for the stuck review/, /reviewer's stuck review \(`migration\/\.work\/<ID>\/review-stuck-new\.md`\) comes before the third/,
    /one reviewer task reviews the feature's new code/, /start one recheck reviewer \(`review-new-2\.md`\)/, /`-2` before `\.md` \(`review-new-2\.md`, `survey-2\.md`\)/]) {
    assert.match(skill, phrase);
  }
  assert.match(skill, /Never give it the writer's report, your summary or what you expect it to find/);
  // The model and the effort go with every call, and a refused model is never swapped silently.
  assert.match(skill, /set the subagent tool's model to the role's `models` value and its reasoning effort to the role's `efforts` value/);
  assert.match(skill, /Never swap one silently/);
  // The reviewer judges, it does not write the work.
  assert.match(agent.replace(/\s+/g, ' '), /Never change the work you review/);
});

test('doctor knows the same efforts as setup', async () => {
  const config = await import('../scripts/config.mjs');
  const doctor = await import('../scripts/doctor.mjs');
  const ctx = (efforts) => ({ config: { efforts }, t: (ja, en) => en });
  assert.equal(doctor.checkEfforts(ctx({})), null);
  for (const effort of [...config.EFFORTS, 'session']) assert.equal(doctor.checkEfforts(ctx({ reviewer: effort })), null, effort);
  const odd = doctor.checkEfforts(ctx({ checker: 'Turbo' }));
  assert.equal(odd.level, 'warn');
  assert.match(odd.message, /checker: turbo/);
  assert.match(odd.fix, /--checker-effort high/);
});
