import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { KIT_ROOT } from '../scripts/config.mjs';

const read = (rel) => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8');

// The skill is split for progressive disclosure: a core SKILL.md (overview,
// words, commands, the rules of every step, and the routing) plus the step
// procedures in references/. A test about what the orchestrator is told
// reads the whole skill; a test about the core reads SKILL.md alone.
const SKILL_DIR = 'skills/spec-relay';
const skillFiles = () => ['SKILL.md',
  ...fs.readdirSync(path.join(KIT_ROOT, SKILL_DIR, 'references')).filter((f) => f.endsWith('.md')).sort()
    .map((f) => `references/${f}`)];
const readSkill = () => skillFiles().map((f) => read(`${SKILL_DIR}/${f}`)).join('\n');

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

test('the README states the current version and links every document', () => {
  // Strip HTML comments so commented-out lines or links cannot satisfy the checks.
  const readme = read('README.md').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const version = JSON.parse(read('package.json')).version;
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(readme, new RegExp(`^> \\*\\*状態：${escapedVersion}\\*\\*`, 'm'), `README should state > **状態：${version}** (the version of package.json): edit the 状態 line near the top of README.md when the version goes up`);

  // The agents and the template files the README names must exist, so a renamed one fails here.
  for (const [, name] of readme.matchAll(/`(spec-relay-(?!marketplace)[a-z-]+)`/g)) {
    assert.ok(fs.existsSync(path.join(KIT_ROOT, 'com.github.copilot/agents', `${name}.agent.md`)), `README names the agent ${name}, which com.github.copilot/agents/ does not have`);
  }
  for (const [, file] of readme.matchAll(/`(?:migration\/)?((?:survey\/)?[a-z-]+\.md)`/g)) {
    if (file === 'finish.md') continue; // written by finish, not a template
    assert.ok(fs.existsSync(path.join(KIT_ROOT, 'templates/migration', file)), `README names migration/${file}, which templates/migration/ does not have`);
  }

  // Collect repo-relative docs/ targets, handling optional <...>, ./, #anchors and titles.
  const docsLinks = (text) => {
    const out = [];
    for (const m of text.matchAll(/\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)) {
      const target = (m[1] ?? m[2]).trim().split('#')[0];
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const normalized = path.posix.normalize(target);
      if (normalized.startsWith('docs/')) out.push(normalized);
    }
    return out;
  };
  // Walk docs/ recursively and keep regular .md files only.
  const listDocsMarkdown = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listDocsMarkdown(full, base);
    return entry.isFile() && entry.name.endsWith('.md') ? [`docs/${path.relative(base, full).split(path.sep).join('/')}`] : [];
  });

  const section = readme.match(/^##[ \t]+ドキュメント[ \t]*\n([\s\S]*?)(?=^##[ \t]+|(?![\s\S]))/m);
  assert.ok(section, 'README should have a ## ドキュメント section');
  const listed = new Set(docsLinks(section[1]));
  for (const file of listDocsMarkdown(path.join(KIT_ROOT, 'docs'))) {
    assert.ok(listed.has(file), `README ## ドキュメント should link ${file}`);
  }
  for (const link of new Set(docsLinks(readme))) {
    assert.ok(fs.existsSync(path.join(KIT_ROOT, link)), `README has broken link ${link}`);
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
  assert.match(readSkill().replace(/\s+/g, ' '), /one implementer task, which says that it builds the skeleton/);
  assert.match(text('analyst'), /`tests\/bdd\/stubs\/<name>\/<ID>\.json`/);
  assert.match(text('checker'), /under `migration\/\.work\/`/);
  assert.match(text('reviewer'), /under `migration\/\.work\/`/);
});

test('the skill is hidden and the kit files it names exist', () => {
  const text = read('skills/spec-relay/SKILL.md');
  const meta = frontmatter(text);
  assert.equal(meta.name, 'spec-relay');
  assert.equal(meta['user-invocable'], 'false');
  // Every relative link in the core, the reference files, and recommendations.md
  // resolves from the folder of the file that carries it (including sibling
  // links such as asking.md and recommendations.md, plus #anchors when present).
  const headingAnchors = (md) => {
    const counts = new Map();
    const anchors = new Set();
    let fence = null;
    for (const line of md.split(/\r?\n/)) {
      const fenceMatch = line.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        if (!fence) fence = fenceMatch[1][0];
        else if (fenceMatch[1][0] === fence) fence = null;
        continue;
      }
      if (fence) continue;
      const m = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
      if (!m) continue;
      // Match GitHub heading slugs: strip inline links and punctuation, keep Unicode letters/digits, '_' and '-'.
      const base = m[1]
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
      const n = counts.get(base) ?? 0;
      counts.set(base, n + 1);
      anchors.add(n === 0 ? base : `${base}-${n}`);
    }
    return anchors;
  };
  for (const file of [...skillFiles(), 'recommendations.md']) {
    for (const [, link] of read(`${SKILL_DIR}/${file}`).matchAll(/\]\(([^)\s]+)\)/g)) {
      // Skip external URLs (scheme: or //) and same-file #anchors.
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link)) continue;
      const hash = link.indexOf('#');
      const target = decodeURIComponent(hash < 0 ? link : link.slice(0, hash));
      const anchor = hash < 0 ? '' : decodeURIComponent(link.slice(hash + 1));
      const resolved = path.resolve(KIT_ROOT, SKILL_DIR, path.dirname(file), target);
      assert.ok(fs.existsSync(resolved), `${file}: broken link ${link}`);
      if (anchor) {
        assert.ok(headingAnchors(fs.readFileSync(resolved, 'utf8')).has(anchor), `${file}: broken anchor ${link}`);
      }
    }
  }
  for (const rel of ['scripts/setup.mjs', 'scripts/doctor.mjs', 'scripts/bdd.mjs', 'docs/WORKFLOW.md', 'docs/BDD.md', 'docs/DATABASE.md']) {
    assert.ok(text.includes(rel.split('/').pop()), `skill does not mention ${rel}`);
    assert.ok(fs.existsSync(path.join(KIT_ROOT, rel)), `${rel} is missing`);
  }
  // Every bdd.mjs command the skill runs exists.
  const usage = read('scripts/bdd.mjs');
  assert.match(usage, /node bdd\.mjs resolution import FILE/);
  assert.match(usage, /node bdd\.mjs inventory check ID \[--json\]/);
  for (const command of ['decision import FILE [--build-id ID]', 'decision list ID [--json]', 'accept --reviewer NAME --reason TEXT']) {
    assert.ok(usage.includes(`node bdd.mjs ${command}`));
    assert.ok(read('scripts/bdd-cli.mjs').includes(command));
    assert.ok(text.includes(`bdd.mjs ${command}`));
  }
  assert.match(read('README.md'), /inventory check/);
  assert.ok(text.includes('bdd.mjs inventory check <ID> [--json]'));
  assert.ok(read('scripts/bdd-cli.mjs').includes('inventory check ID [--json]'));
  for (const name of ['bdd-state', 'bdd-context', 'bdd-decisions', 'inventory/coverage']) {
    assert.ok(read('scripts/doctor.mjs').includes(`'${path.basename(name)}'`));
    assert.ok(read('tsconfig.json').includes(`scripts/${name}.mjs`));
    assert.ok(read(`scripts/${name}.mjs`).startsWith('// @ts-check'));
  }
  for (const [, command] of readSkill().matchAll(/bdd\.mjs" (\w+)/g)) assert.match(usage, new RegExp(`node bdd\\.mjs ${command}\\b`), command);
  // Nothing of the OpenSpec flow is left in what the agents read.
  for (const file of [...skillFiles().map((f) => `${SKILL_DIR}/${f}`), ...fs.readdirSync(path.join(KIT_ROOT, 'com.github.copilot/agents')).map((f) => `com.github.copilot/agents/${f}`)]) {
    // (?<![-\w]) skips names with a preceding letter, digit, '_' or '-', keeping
    // the kit's own references/business-review.md out of it.
    assert.doesNotMatch(read(file), /openspec(?!-leftover)|gate\.mjs|(?<![-\w])review\.md|(?<!canvas_)capabilit/i, file);
  }
});

// Progressive disclosure only works if the core routes to every reference
// file and a missing one is caught before a step starts without its
// procedure: the core links them all, and doctor names a missing one.
test('every reference file of the skill is linked from the core, and doctor detects a missing one', async () => {
  const core = read(`${SKILL_DIR}/SKILL.md`);
  const linked = [...new Set([...core.matchAll(/\]\((references\/[^)#]+\.md)\)/g)].map((m) => m[1]))].sort();
  const files = skillFiles().filter((f) => f !== 'SKILL.md');
  assert.deepEqual(linked, files, 'the core links every reference file, and no file it does not have');
  for (const file of files) {
    const text = read(`${SKILL_DIR}/${file}`);
    assert.ok(text.trim().length > 0, `${file} is not empty`);
    assert.ok(text.includes('[../SKILL.md](../SKILL.md)'), `${file} points back to the core`);
  }
  // The routing itself: read the current step's file before the work, and
  // re-read core and reference after a compaction or in a new session.
  assert.match(core.replace(/\s+/g, ' '), /Before starting or continuing that step, read its reference file in full/);
  assert.match(core.replace(/\s+/g, ' '), /After a compaction or in a new session, before acting: re-read this core file and the reference file of the current step/);
  const { checkKit } = await import('../scripts/doctor.mjs');
  for (const file of files) {
    const rel = `${SKILL_DIR}/${file}`;
    const missing = checkKit({
      kitRoot: KIT_ROOT, kitVersion: 'x', t: (_ja, en) => en,
      exists: (f) => fs.existsSync(f) && !f.replace(/\\/g, '/').endsWith(rel),
    });
    assert.equal(missing.level, 'fail', rel);
    assert.ok(missing.message.includes(rel), `${rel}: ${missing.message}`);
  }
});

test('the person\'s database rule is in the design template, the skill and the implementer', () => {
  assert.match(read('templates/migration/design.md'), /テーブル名・カラム名・カラムの数を元とできるだけ同じにします/);
  assert.match(readSkill(), /table names, column names and the number of columns/);
  assert.match(read('com.github.copilot/agents/spec-relay-implementer.agent.md'), /table\s+names, column names and number of columns/);
});

// Instructions that contradicted each other or the code (the check of 0.101.0).
test('the procedures: one order at the finish, an example that can be imported, no SQL through a PowerShell pipe', () => {
  const finish = read(`${SKILL_DIR}/references/finish.md`);
  const at = ['is `done`,', '**Contradictions.**', '**Every feature in one run.**', "**The person's decisions.**", 'bdd.mjs" finish', '**Acceptance.**'].map((x) => finish.indexOf(x));
  assert.ok(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1])), at.join());
  const example = JSON.parse(finish.match(/```json\n([\s\S]*?)```/)[1]);
  assert.equal(example.schemaVersion, 1);
  const bdd = read('docs/BDD.md');
  for (const d of example.decisions) for (const field of Object.keys(d)) assert.ok(bdd.includes(`\`${field}\``), `docs/BDD.md explains ${field}`);
  for (const file of [...skillFiles().map((f) => `${SKILL_DIR}/${f}`), ...fs.readdirSync(path.join(KIT_ROOT, 'com.github.copilot/agents')).map((f) => `com.github.copilot/agents/${f}`)]) {
    assert.doesNotMatch(read(file), /Get-Content[^`]*\|/, file);
  }
  for (const role of ['analyst', 'implementer']) {
    const text = read(`com.github.copilot/agents/spec-relay-${role}.agent.md`).replace(/\s+/g, ' ');
    for (const said of [/BOM/, /ASCII only/, /`node:child_process`/, /docs\/DATABASE\.md テスト用のデータベース/, /name ends with `_spec_relay`/]) assert.match(text, said, role);
  }
  assert.match(read(`${SKILL_DIR}/references/design.md`), /Copy-Item "<kit>\/templates\/test-db\/<product>\/\*\.ps1" migration\/scripts\//);
  assert.doesNotMatch(read('scripts/run.mjs'), /Get-Content/);
  assert.match(finish, /`@手動`\s+item is never covered by silence/);
  // The re-read list stands in one place; the others point to it.
  const lists = ['com.github.copilot/agents/spec-relay-orchestrator.agent.md', `${SKILL_DIR}/references/lessons-and-status.md`];
  for (const file of lists) assert.doesNotMatch(read(file), /cross-cutting/, file);
});

test('the plan and inventory templates have the columns bdd.mjs reads', async () => {
  const { tableRows } = await import('../scripts/bdd.mjs');
  // The example rows are skipped, so a fresh template lists no feature.
  assert.deepEqual(tableRows(read('templates/migration/plan.md'), /機能/), []);
  assert.match(read('templates/migration/plan.md'), /^\| 順番 \| ID \| 機能 \| コンテキスト \| 入口 \|(?: 参照入口 \|)?$/m);
  assert.match(read('templates/migration/survey/inventory.md'), /^\| 入口 \| 種類 \| コンテキスト \| 何をするか \| 元のファイル \|$/m);
});

test('doctor names every kit file setup and the agents need, and they exist', async () => {
  const { checkKit } = await import('../scripts/doctor.mjs');
  const context = { kitRoot: KIT_ROOT, kitVersion: 'x', exists: (f) => fs.existsSync(f), t: (_ja, en) => en };
  const result = checkKit(context);
  assert.equal(result.level, 'ok', result.message);
  const missing = checkKit({ ...context, exists: f => f !== path.join(KIT_ROOT, 'scripts/inventory/coverage.mjs') });
  assert.equal(missing.level, 'fail');
  assert.match(missing.message, /scripts\/inventory\/coverage\.mjs/);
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
  const skill = readSkill().replace(/\s+/g, ' ');
  for (const role of config.ROLES) assert.ok(skill.includes(`spec-relay-${role}`), `the skill names spec-relay-${role}`);
});

// The reviewer reviews at the checkpoints the skill names, each in a new task
// and with its own review file, and the agent has a section for each.
test('the reviewer: the checkpoints of the skill, a clean context, one review file each', () => {
  const skill = readSkill().replace(/\s+/g, ' ');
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
  const ctx = (efforts) => ({ config: { efforts }, t: (_ja, en) => en });
  assert.equal(doctor.checkEfforts(ctx({})), null);
  for (const effort of [...config.EFFORTS, 'session']) assert.equal(doctor.checkEfforts(ctx({ reviewer: effort })), null, effort);
  const odd = doctor.checkEfforts(ctx({ checker: 'Turbo' }));
  assert.equal(odd.level, 'warn');
  assert.match(odd.message, /checker: turbo/);
  assert.match(odd.fix, /--checker-effort high/);
});

test('SQL Server metadata export checks scope, permission and definitions before writing', () => {
  const script = read('templates/test-db/sqlserver/export-schema.ps1');
  for (const pattern of [
    /_spec_relay/, /Test-DatabaseExists \$Database/, /HAS_PERMS_BY_NAME\(DB_NAME\(\), 'DATABASE', 'VIEW DEFINITION'\)/,
    /OR ISNULL\(HAS_PERMS_BY_NAME\(NULL, NULL, 'VIEW ANY DEFINITION'\), 0\) = 1/,
    /spec_relay_owner/, /NOT IN \(\$KeepList\)/, /user_type_id=c.user_type_id/, /system_type_id=c.system_type_id/,
    /is_included_column/, /is_descending_key/, /key_ordinal/, /'-y', '0'/, /FOR JSON PATH/,
  ]) assert.match(script, pattern);
  assert.equal(script.match(/JSON_QUERY\(COALESCE\(\(SELECT/g)?.length, 7);
  const arrays = script.matchAll(/FOR JSON PATH(?:, INCLUDE_NULL_VALUES)?\), '\[\]'\)\) AS (\[?\w+\]?)/g);
  assert.deepEqual(Array.from(arrays, match => match[1]), ['[columns]', '[columns]', '[keys]', 'foreignKeys', 'checks', 'triggers', 'tables']);
  for (const field of ['c.definition', 'd.definition', 'p.definition', 'i.filter_definition', 'm.definition']) {
    assert.ok(script.includes(`${field} IS NULL`));
  }
  const order = ['Test-Mark $Database', 'HAS_PERMS_BY_NAME', 'THROW 50000, \'unreadable', 'DECLARE @doc', 'Invoke-KitSql', 'ConvertFrom-Json', 'WriteAllText'];
  const positions = order.map(token => script.indexOf(token));
  assert.ok(positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])));
  assert.doesNotMatch(script, /\b(?:insert|update|delete|drop|truncate|create|alter)\b/i);
});

test('the test database scripts are saved for Windows PowerShell 5.1 and check the mark before emptying', () => {
  for (const dir of ['templates/test-db/postgresql', 'templates/test-db/sqlserver', 'templates/test-db/mysql']) {
    assert.deepEqual(fs.readdirSync(path.join(KIT_ROOT, dir)).sort(), ['create-old-db.ps1', 'db-common.ps1', ...(dir.endsWith('sqlserver') ? ['export-schema.ps1'] : []), 'reset-old.ps1'], dir);
    for (const name of fs.readdirSync(path.join(KIT_ROOT, dir))) {
      const bytes = fs.readFileSync(path.join(KIT_ROOT, dir, name));
      // Windows PowerShell 5.1 reads a UTF-8 file without a BOM as the ANSI code page.
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${dir}/${name} keeps its UTF-8 BOM`);
      assert.doesNotMatch(bytes.toString('utf8').replace(/@'\r?\n[\s\S]*?\r?\n'@/g, '').replace(/@"\r?\n[\s\S]*?\r?\n"@/g, ''), /\?\?|\?\.|&&|\|\|/, `${dir}/${name} uses nothing PowerShell 5.1 lacks (SQL in here-strings aside)`);
    }
    const common = read(`${dir}/db-common.ps1`);
    assert.match(common, /-cnotmatch '\^\[a-z0-9\]\[a-z0-9_\]\*_spec_relay\$'/, `${dir}: the name is checked case-sensitively`);
    assert.match(common, /spec_relay_owner/, `${dir}: the mark is the spec_relay_owner table`);
    // A seed or DDL file that reaches outside the test database is refused.
    assert.match(common, /use\\s/, `${dir}: USE is refused in the SQL files`);
    assert.match(common, /create\\s\+database|create\\s\+\(database|\(create\|drop\)\\s\+database/, `${dir}: CREATE DATABASE is refused in the SQL files`);
    const create = read(`${dir}/create-old-db.ps1`);
    assert.ok(create.indexOf('Test-Mark') < create.toLowerCase().indexOf('drop database'), `${dir}: -Recreate checks the mark before dropping`);
    const reset = read(`${dir}/reset-old.ps1`);
    assert.ok(reset.indexOf('Test-Mark') < reset.toLowerCase().search(/truncate|delete from/), `${dir}: the mark is checked before anything is emptied`);
    // (PostgreSQL evaluates Get-Files as an argument before psql runs.)
    if (!dir.endsWith('postgresql')) assert.ok(reset.indexOf('Get-Files $Seed') < reset.toLowerCase().search(/truncate|delete from/), `${dir}: the seed files are checked before anything is emptied`);
  }
  const dir = 'templates/test-db/postgresql';
  const common = read(`${dir}/db-common.ps1`);
  const reset = read(`${dir}/reset-old.ps1`);
  assert.match(reset, /'spec_relay'\)/, 'the mark itself is never emptied');
  assert.match(reset, /'-1', '-c', \$Guard, '-c', \$empty/, 'the database checks its own name and mark in the transaction that empties it');
  // Windows PowerShell 5.1 hands an argument to psql in the ANSI code page, and
  // reads what psql prints in the console's.
  for (const file of ['create-old-db.ps1', 'db-common.ps1', 'reset-old.ps1']) {
    for (const [here] of read(`${dir}/${file}`).matchAll(/@(['"])\r?\n[\s\S]*?\n\1@/g)) assert.match(here, /^[\x20-\x7e\r\n\t]*$/, `${file}: SQL given with -c is ASCII`);
  }
  assert.match(common, /\[Console\]::OutputEncoding/);
  assert.match(common, /current_database\(\) !~ '\^\[a-z0-9\]/);
  // SQL Server: the guard is in the transaction that empties, and the seed
  // runs in the same session between emptying and the reseed.
  const ssReset = read('templates/test-db/sqlserver/reset-old.ps1');
  assert.match(ssReset, /begin transaction;\nif db_name\(\) <> 'DBNAME' or object_id\('spec_relay\.spec_relay_owner', 'U'\) is null/);
  assert.match(ssReset, /Invoke-KitSqlFiles \$Db \(@\(\$beforeFile\) \+ \$seedFiles \+ @\(\$afterFile\)\)/);
  assert.match(ssReset, /dbcc checkident/, 'identity columns are reseeded');
  assert.match(read('templates/test-db/sqlserver/db-common.ps1'), /TEST_DB_SERVER/);
  // MySQL: the guard is in the script that truncates, and the seed is fed to
  // the client from the file (a PowerShell pipe would garble Japanese).
  const myReset = read('templates/test-db/mysql/reset-old.ps1');
  assert.match(myReset, /spec-relay: not a test database/);
  assert.match(myReset, /set foreign_key_checks = 0;/);
  assert.match(read('templates/test-db/mysql/db-common.ps1'), /RedirectStandardInput/);
  assert.match(read('templates/test-db/mysql/create-old-db.ps1'), /utf8mb4/);
});

test('the SQL Server and MySQL test database scripts guard identity, FK order, GO batches, dangerous SQL and credentials', () => {
  const ssCommon = read('templates/test-db/sqlserver/db-common.ps1');
  const ssReset = read('templates/test-db/sqlserver/reset-old.ps1');
  const myCommon = read('templates/test-db/mysql/db-common.ps1');
  const myReset = read('templates/test-db/mysql/reset-old.ps1');

  // SQL Server reset-old.ps1: sys.identity_columns.last_value, 2-pass disable->delete, per-constraint restore, nvarchar(max) string_agg.
  assert.doesNotMatch(ssReset, /identity_current/i);
  assert.match(ssReset, /ic\.last_value/);
  assert.match(ssReset, /else if @last_value is not null/);
  const disableExec = ssReset.indexOf('exec sys.sp_executesql @sql;');
  const deletePos = ssReset.indexOf("delete from '");
  assert.ok(disableExec > 0 && deletePos > disableExec, 'constraints and triggers are disabled for all tables before deleting any row');
  assert.doesNotMatch(ssReset, /with check check constraint all/i);
  assert.match(ssReset, /#spec_relay_trusted_fk/);
  assert.match(ssReset, /#spec_relay_trusted_check/);
  assert.match(ssReset, /with check check constraint ' \+ quotename\(x\.name\)/);
  assert.match(ssReset, /nocheck constraint ' \+ quotename\(x\.name\) \+ '; '\s*\r?\n\s*\+ 'alter table .* check constraint ' \+ quotename\(x\.name\)/);
  assert.equal((ssReset.match(/string_agg\(cast\(/g) ?? []).length, 2);

  // SQL Server db-common.ps1: temp SQLCMDPASSWORD, error tail without password, GO separator & comma check, UTF-8 scan & dangerous SQL.
  assert.equal((ssCommon.match(/\$env:SQLCMDPASSWORD\s*=/g) ?? []).length, 2, 'SQLCMDPASSWORD is only set and restored inside Invoke-KitSql');
  assert.ok(ssCommon.indexOf('function Invoke-KitSql') < ssCommon.indexOf('$env:SQLCMDPASSWORD ='));
  assert.match(ssCommon, /finally\s*\{[\s\S]*Remove-Item Env:SQLCMDPASSWORD/);
  assert.match(ssCommon, /\$detail\.Replace\(\$testPwd, '\*\*\*'\)/);
  assert.match(ssCommon, /if \(\$detail\) \{ \$msg = "\$msg`n\$detail" \}/);
  assert.match(ssCommon, /\$f\.Contains\(','\)/);
  assert.match(ssCommon, /\$goFile = Write-KitSqlFile "`r`nGO`r`n"/);
  assert.match(ssCommon, /finally\s*\{[\s\S]*Remove-Item -LiteralPath \$goFile/);
  assert.match(ssCommon, /\[IO\.File\]::ReadAllText\(\$file, \[Text\.Encoding\]::UTF8\)/);
  assert.doesNotMatch(ssCommon, /Select-String/);
  assert.match(ssCommon, /use\\s\|use\\\[\|use"/);
  for (const pat of [/grant\\b/, /revoke\\b/, /deny\\b/, /\(create\|alter\|drop\)\\s\+login\\b/, /xp_cmdshell\\b/, /\(\?:\^\|;\)/]) {
    assert.match(ssCommon, pat, `sqlserver db-common.ps1 checks ${pat}`);
  }
  assert.match(ssCommon, /照合順序（\$Collation/);

  // MySQL db-common.ps1: temp MYSQL_PWD, UTF-8 scan, conditional comments, backslash-escaped strings, dangerous SQL & client commands.
  assert.equal((myCommon.match(/\$env:MYSQL_PWD\s*=/g) ?? []).length, 4, 'MYSQL_PWD is only set and restored inside the two Invoke helpers');
  assert.ok(myCommon.indexOf('function Invoke-KitMysql') < myCommon.indexOf('$env:MYSQL_PWD ='));
  assert.equal((myCommon.match(/Remove-Item Env:MYSQL_PWD/g) ?? []).length, 2);
  assert.match(myCommon, /\[IO\.File\]::ReadAllText\(\$file, \[Text\.Encoding\]::UTF8\)/);
  assert.doesNotMatch(myCommon, /Select-String/);
  assert.match(myCommon, /\\\*!\[0-9\]\*/);
  assert.ok(myCommon.includes("'(?:\\\\.|''|[^'\\\\])*'"), 'mysql string scanner handles backslash escapes');
  for (const pat of [/use\\s\|use`/, /commit\(\?:\\s\+work\)\?/, /rollback\(\?:\\s\+work\)\?/, /autocommit/, /lock\\s\+tables/, /load\\s\+data/, /outfile\|dumpfile/, /@@\(global\|persist\|persist_only\)/, /set\\s\+\(global\|persist\|persist_only\)/, /connect\\b/, /\\\\\[ruTP\.!\]/]) {
    assert.match(myCommon, pat, `mysql db-common.ps1 checks ${pat}`);
  }
  assert.match(myCommon, /table_type = 'BASE TABLE' and table_name = 'spec_relay_owner'/);

  // MySQL reset-old.ps1: BASE TABLE mark check, cross-DB FK check, backslash + quote escape.
  assert.match(myReset, /table_type = 'BASE TABLE' and table_name = 'spec_relay_owner'/);
  assert.doesNotMatch(myReset, /where table_schema = database\(\) and referenced_table_schema = database\(\)/);
  assert.match(myReset, /where referenced_table_schema = database\(\)/);
  // Table names are compared in PowerShell, never put into the SQL (5.1 passes Japanese arguments in the ANSI code page).
  assert.match(myReset, /referenced_table_name is not null"/);
  assert.match(myReset, /\$emptiedSet\.Contains\(\$c\[3\]\)/);

  // Documentation matches the safer client invocation and operational warnings.
  assert.doesNotMatch(read('templates/migration/design.md'), /Get-Content -Raw reset\.sql \| mysql/);
  const dbDoc = read('docs/DATABASE.md');
  for (const term of ['最小権限', 'MYSQL_PWD', '--login-path', 'パスにカンマ']) assert.ok(dbDoc.includes(term), `docs/DATABASE.md mentions ${term}`);
});

// The scripts for real, on a PostgreSQL server named by TEST_DB_HOST, TEST_DB_PORT and TEST_DB_USER
// (a throwaway one: the test creates and drops a database named kittest_<random>_spec_relay).
test('the test database scripts create, reset, keep history and refuse what the kit did not make', { skip: !process.env.SPEC_RELAY_TEST_DB_REAL && 'set SPEC_RELAY_TEST_DB_REAL=1 with pwsh, psql and a throwaway PostgreSQL' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-relay-testdb-'));
  const scripts = path.join(repo, 'migration', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(repo, 'db'));
  const db = `kittest_${Math.random().toString(36).slice(2, 10)}_spec_relay`;
  for (const name of fs.readdirSync(path.join(KIT_ROOT, 'templates/test-db/postgresql'))) {
    let text = read(`templates/test-db/postgresql/${name}`);
    if (name === 'db-common.ps1') text = text.replace("$Db = 'sales_spec_relay'", `$Db = '${db}'`).replace("'db/demo-data.sql', 'migration/scripts/seed-old.sql'", "'db/demo-data.sql'");
    fs.writeFileSync(path.join(scripts, name), text);
  }
  fs.writeFileSync(path.join(repo, 'db/schema.sql'), 'create schema kojin;\ncreate table kojin.customer (id serial primary key, name text not null);\ncreate table kojin.empty_one (id int generated by default as identity (start with 500) primary key);\ncreate table public.flyway_schema_history (v int);\ninsert into public.flyway_schema_history values (1);\n');
  fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), "insert into kojin.customer (id, name) values (1, 'テスト顧客A'), (2, 'テスト顧客B');\n");
  const psql = (database, sql) => {
    const r = spawnSync('psql', ['-h', process.env.TEST_DB_HOST, '-p', process.env.TEST_DB_PORT || '5432', '-U', process.env.TEST_DB_USER, '-d', database, '-w', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const ps = (file, ...args) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, file), ...args], { encoding: 'utf8' });
  try {
    assert.equal(ps('create-old-db.ps1').status, 0);
    assert.equal(psql(db, "insert into kojin.customer (name) values ('x') returning id"), '3', 'the sequence follows the seeded ids');
    assert.equal(ps('reset-old.ps1').status, 0);
    assert.equal(psql(db, 'select count(*) from kojin.customer'), '2');
    assert.equal(psql(db, 'select count(*) from public.flyway_schema_history'), '1', 'migration history is kept');
    assert.equal(psql(db, 'insert into kojin.empty_one default values returning id'), '500', 'an empty table keeps its own start');
    // A kept table that refers to an emptied one stops the reset, by name, and nothing changes.
    psql(db, 'alter table public.flyway_schema_history add column c int references kojin.customer(id)');
    const kept = ps('reset-old.ps1');
    assert.notEqual(kept.status, 0);
    assert.match(kept.stdout + kept.stderr, /kept tables refer to tables that would be emptied: flyway_schema_history/);
    assert.equal(psql(db, 'select count(*) from kojin.empty_one'), '1');
    psql(db, 'alter table public.flyway_schema_history drop column c');
    // A seed file with its own transaction would commit half a reset: refused before anything runs.
    fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), "begin;\ninsert into kojin.customer (name) values ('x');\ncommit;\n");
    assert.match(ps('reset-old.ps1').stdout + ps('reset-old.ps1').stderr, /BEGIN・COMMIT/);
    // A seed that moves to another database is refused too.
    fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), "\\c postgres\ninsert into kojin.customer (name) values ('x');\n");
    const moved = ps('reset-old.ps1');
    assert.match(moved.stdout + moved.stderr, /CREATE\/DROP DATABASE/);
    fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), "insert into kojin.customer (id, name) values (1, 'テスト顧客A'), (2, 'テスト顧客B');\n");
    assert.equal(ps('create-old-db.ps1', '-Recreate').status, 0);
    // A database of the same name that the kit did not make: nothing is emptied.
    psql('postgres', `drop database ${db}`);
    psql('postgres', `create database ${db}`);
    psql(db, 'create table shared (x int); insert into shared values (1)');
    assert.notEqual(ps('create-old-db.ps1').status, 0);
    assert.notEqual(ps('create-old-db.ps1', '-Recreate').status, 0);
    assert.notEqual(ps('reset-old.ps1').status, 0);
    assert.equal(psql(db, 'select count(*) from shared'), '1');
  } finally {
    psql('postgres', `drop database if exists ${db}`);
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// The SQL Server scripts for real, on a server named by TEST_DB_SERVER (and
// TEST_DB_USER / TEST_DB_PASSWORD for SQL authentication; a throwaway one:
// the test creates and drops a database named kittest_<random>_spec_relay).
// Not yet run against a real server when these scripts were added; this is
// the verification docs/DATABASE.md asks for (SPEC_RELAY_TEST_DB_REAL_SQLSERVER=1
// with pwsh and sqlcmd).
test('the SQL Server test database scripts create, reset, keep history and refuse what the kit did not make', { skip: !process.env.SPEC_RELAY_TEST_DB_REAL_SQLSERVER && 'set SPEC_RELAY_TEST_DB_REAL_SQLSERVER=1 with pwsh, sqlcmd and a throwaway SQL Server' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-relay-testdb-'));
  const scripts = path.join(repo, 'migration', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(repo, 'db'));
  const db = `kittest_${Math.random().toString(36).slice(2, 10)}_spec_relay`;
  for (const name of fs.readdirSync(path.join(KIT_ROOT, 'templates/test-db/sqlserver'))) {
    let text = read(`templates/test-db/sqlserver/${name}`);
    if (name === 'db-common.ps1') text = text.replace("$Db = 'sales_spec_relay'", `$Db = '${db}'`).replace("$Ddl = @('db/schema.sql')", "$Ddl = @('db/schema.sql', 'db/views.sql')").replace("'db/demo-data.sql', 'migration/scripts/seed-old.sql'", "'db/demo-data.sql'");
    fs.writeFileSync(path.join(scripts, name), text);
  }
  // Two DDL files without GO test that Invoke-KitSqlFiles puts a GO batch separator between them.
  fs.writeFileSync(path.join(repo, 'db/schema.sql'), `${[
    'create table dbo.customer (id int identity(1, 1) primary key, name nvarchar(50) not null);',
    'create table dbo.empty_one (id int identity(500, 1) primary key);',
    'create table dbo.parent_tbl (id int primary key, name nvarchar(50) not null);',
    'create table dbo.child_tbl (id int primary key, parent_id int not null constraint fk_child_parent foreign key references dbo.parent_tbl (id));',
    'create table dbo.disabled_tbl (id int primary key, val int not null constraint ck_disabled_pos check (val > 0));',
    'alter table dbo.disabled_tbl nocheck constraint ck_disabled_pos;',
    'create table dbo.untrusted_tbl (id int primary key, val int not null constraint ck_untrusted_pos check (val > 0));',
    'alter table dbo.untrusted_tbl nocheck constraint ck_untrusted_pos;',
    'insert into dbo.untrusted_tbl (id, val) values (1, -1);',
    'alter table dbo.untrusted_tbl with nocheck check constraint ck_untrusted_pos;',
    'create table dbo.flyway_schema_history (v int);',
    'insert into dbo.flyway_schema_history values (1);',
  ].join('\n')}\n`);
  fs.writeFileSync(path.join(repo, 'db/views.sql'), 'create view dbo.v_customer as select id, name from dbo.customer;\n');
  const seed = `${[
    'set identity_insert dbo.customer on;',
    "insert into dbo.customer (id, name) values (1, N'テスト顧客A'), (2, N'テスト顧客B');",
    'set identity_insert dbo.customer off;',
    "insert into dbo.parent_tbl (id, name) values (1, N'親');",
    'insert into dbo.child_tbl (id, parent_id) values (10, 1);',
    'insert into dbo.disabled_tbl (id, val) values (1, -1);',
    'insert into dbo.untrusted_tbl (id, val) values (1, -1);',
  ].join('\n')}\n`;
  fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), seed);
  const auth = process.env.TEST_DB_USER ? ['-U', process.env.TEST_DB_USER] : ['-E'];
  const env = { ...process.env, ...(process.env.TEST_DB_PASSWORD ? { SQLCMDPASSWORD: process.env.TEST_DB_PASSWORD } : {}) };
  const sql = (database, text) => {
    const r = spawnSync('sqlcmd', ['-S', process.env.TEST_DB_SERVER, '-d', database, '-b', '-I', '-C', '-h', '-1', '-W', ...auth, '-Q', `set nocount on; ${text}`], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout.trim();
  };
  const drop = () => {
    spawnSync('sqlcmd', ['-S', process.env.TEST_DB_SERVER, '-d', 'master', '-b', '-C', ...auth, '-Q', `alter database [${db}] set single_user with rollback immediate; drop database [${db}]`], { encoding: 'utf8', env });
  };
  const ps = (file, ...args) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, file), ...args], { encoding: 'utf8', env });
  try {
    assert.equal(ps('create-old-db.ps1').status, 0);
    const output = path.join(repo, 'schema.json');
    const exported = ps('export-schema.ps1', '-Database', db, '-OutFile', output);
    assert.equal(exported.status, 0, exported.stderr + exported.stdout);
    const snapshot = JSON.parse(fs.readFileSync(output, 'utf8'));
    const { compareSchemas } = await import('../scripts/schema-compare.mjs');
    const comparison = compareSchemas(snapshot, snapshot);
    assert.deepEqual(comparison.problems, []);
    assert.deepEqual(comparison.differences, []);
    assert.equal(snapshot.database, db);
    assert.ok(snapshot.tables.some(t => t.name === 'customer'));
    assert.ok(!snapshot.tables.some(t => ['spec_relay_owner', 'flyway_schema_history'].includes(t.name)));
    assert.deepEqual(snapshot.tables.find(t => t.name === 'child_tbl').foreignKeys[0].columns, ['parent_id']);
    assert.equal(sql(db, "insert into dbo.customer (name) output inserted.id values (N'x')"), '3', 'the identity follows the seeded ids');
    assert.equal(ps('reset-old.ps1').status, 0);
    assert.equal(sql(db, 'select count(*) from dbo.customer'), '2');
    assert.equal(sql(db, 'select name from dbo.customer where id = 1'), 'テスト顧客A');
    assert.equal(sql(db, 'select count(*) from dbo.flyway_schema_history'), '1', 'migration history is kept');
    assert.equal(sql(db, 'insert into dbo.empty_one output inserted.id default values'), '500', 'an empty table keeps its own start');
    assert.equal(sql(db, 'select count(*) from dbo.v_customer'), '2', 'GO-less DDL files are separated into batches');
    assert.equal(sql(db, 'select count(*) from dbo.child_tbl'), '1', 'parent-child FK tables reset cleanly');
    assert.equal(sql(db, "select cast(is_disabled as int) from sys.check_constraints where name = 'ck_disabled_pos'"), '1', 'an originally disabled constraint stays disabled');
    assert.equal(sql(db, "select concat(cast(is_disabled as int), ',', cast(is_not_trusted as int)) from sys.check_constraints where name = 'ck_untrusted_pos'"), '0,1', 'an originally untrusted constraint stays enabled and untrusted');
    assert.equal(ps('reset-old.ps1').status, 0);
    assert.equal(sql(db, 'insert into dbo.empty_one output inserted.id default values'), '500', 'and returns to it after a reset');
    // A kept table that refers to an emptied one stops the reset, by name, and nothing changes.
    sql(db, 'alter table dbo.flyway_schema_history add c int; alter table dbo.flyway_schema_history add constraint fk_hist_c foreign key (c) references dbo.customer (id)');
    const kept = ps('reset-old.ps1');
    assert.notEqual(kept.status, 0);
    assert.match(kept.stdout + kept.stderr, /kept tables refer to tables that would be emptied: \[dbo\]\.\[flyway_schema_history\]/);
    assert.equal(sql(db, 'select count(*) from dbo.customer'), '2');
    sql(db, 'alter table dbo.flyway_schema_history drop constraint fk_hist_c; alter table dbo.flyway_schema_history drop column c');
    // A seed that moves to another database or grants/runs shell commands is refused before anything is emptied.
    for (const [bad, pattern] of [
      [`use master;\n${seed}`, /USE・CREATE\/DROP\/ALTER DATABASE/],
      [`select 1; USE[master];\n${seed}`, /USE・CREATE\/DROP\/ALTER DATABASE/],
      [`grant select on dbo.customer to public;\n${seed}`, /GRANT\/REVOKE\/DENY/],
      [`exec xp_cmdshell 'echo hi';\n${seed}`, /xp_cmdshell/],
    ]) {
      fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), bad);
      const moved = ps('reset-old.ps1');
      assert.notEqual(moved.status, 0);
      assert.match(moved.stdout + moved.stderr, pattern);
      assert.equal(sql(db, 'select count(*) from dbo.customer'), '2');
    }
    fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), seed);
    assert.equal(ps('create-old-db.ps1', '-Recreate').status, 0);
    // A database of the same name that the kit did not make: nothing is emptied.
    drop();
    sql('master', `create database [${db}]`);
    sql(db, 'create table dbo.shared (x int); insert into dbo.shared values (1)');
    assert.notEqual(ps('create-old-db.ps1').status, 0);
    assert.notEqual(ps('create-old-db.ps1', '-Recreate').status, 0);
    assert.notEqual(ps('reset-old.ps1').status, 0);
    const refused = path.join(repo, 'refused.json');
    assert.notEqual(ps('export-schema.ps1', '-OutFile', refused).status, 0);
    assert.equal(fs.existsSync(refused), false);
    assert.equal(sql(db, 'select count(*) from dbo.shared'), '1');
  } finally {
    drop();
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// The MySQL scripts for real, on a server named by TEST_DB_HOST, TEST_DB_PORT,
// TEST_DB_USER and TEST_DB_PASSWORD (a throwaway one, as above). Not yet run
// against a real server when these scripts were added; this is the
// verification docs/DATABASE.md asks for (SPEC_RELAY_TEST_DB_REAL_MYSQL=1
// with pwsh and mysql).
test('the MySQL test database scripts create, reset, keep history and refuse what the kit did not make', { skip: !process.env.SPEC_RELAY_TEST_DB_REAL_MYSQL && 'set SPEC_RELAY_TEST_DB_REAL_MYSQL=1 with pwsh, mysql and a throwaway MySQL' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-relay-testdb-'));
  const scripts = path.join(repo, 'migration', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(repo, 'db'));
  const db = `kittest_${Math.random().toString(36).slice(2, 10)}_spec_relay`;
  const otherDb = `kittest_${Math.random().toString(36).slice(2, 10)}_ref_spec_relay`;
  for (const name of fs.readdirSync(path.join(KIT_ROOT, 'templates/test-db/mysql'))) {
    let text = read(`templates/test-db/mysql/${name}`);
    if (name === 'db-common.ps1') text = text.replace("$Db = 'sales_spec_relay'", `$Db = '${db}'`).replace("'db/demo-data.sql', 'migration/scripts/seed-old.sql'", "'db/demo-data.sql'");
    fs.writeFileSync(path.join(scripts, name), text);
  }
  fs.writeFileSync(path.join(repo, 'db/schema.sql'), 'create table customer (id int auto_increment primary key, name varchar(50) not null);\ncreate table flyway_schema_history (v int);\ninsert into flyway_schema_history values (1);\n');
  const seed = "insert into customer (id, name) values (1, 'テスト顧客A'), (2, 'テスト顧客B');\n";
  fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), seed);
  const env = { ...process.env, ...(process.env.TEST_DB_PASSWORD ? { MYSQL_PWD: process.env.TEST_DB_PASSWORD } : {}) };
  const mysql = (database, text) => {
    const args = ['--host', process.env.TEST_DB_HOST, '--port', process.env.TEST_DB_PORT || '3306', '--user', process.env.TEST_DB_USER, '--default-character-set=utf8mb4', '--batch', '--skip-column-names', '--raw'];
    if (database) args.push('--database', database);
    const r = spawnSync('mysql', [...args, '-e', text], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const ps = (file, ...args) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, file), ...args], { encoding: 'utf8', env });
  try {
    assert.equal(ps('create-old-db.ps1').status, 0);
    mysql(db, "insert into customer (name) values ('x')");
    assert.equal(mysql(db, 'select max(id) from customer'), '3', 'the auto-increment follows the seeded ids');
    assert.equal(ps('reset-old.ps1').status, 0);
    assert.equal(mysql(db, 'select count(*) from customer'), '2');
    assert.equal(mysql(db, 'select name from customer where id = 1'), 'テスト顧客A');
    assert.equal(mysql(db, 'select count(*) from flyway_schema_history'), '1', 'migration history is kept');
    // A kept table that refers to an emptied one stops the reset, by name, and nothing changes.
    mysql(db, 'alter table flyway_schema_history add column c int, add constraint fk_hist_c foreign key (c) references customer (id)');
    const kept = ps('reset-old.ps1');
    assert.notEqual(kept.status, 0);
    assert.match(kept.stdout + kept.stderr, /空にしない表が、空にする表を外部キーで指しています: flyway_schema_history/);
    assert.equal(mysql(db, 'select count(*) from customer'), '2');
    mysql(db, 'alter table flyway_schema_history drop foreign key fk_hist_c, drop column c');
    // A foreign key from another database also stops the reset, by qualified name.
    mysql('', `create database \`${otherDb}\``);
    mysql(otherDb, `create table ext_child (id int primary key, customer_id int, constraint fk_ext_c foreign key (customer_id) references \`${db}\`.customer (id))`);
    const cross = ps('reset-old.ps1');
    assert.notEqual(cross.status, 0);
    assert.match(cross.stdout + cross.stderr, new RegExp(`${otherDb}\\.ext_child`));
    assert.equal(mysql(db, 'select count(*) from customer'), '2');
    mysql('', `drop database \`${otherDb}\``);
    // Dangerous SQL and client commands are refused before anything is emptied.
    for (const [bad, pattern] of [
      [`use mysql;\n${seed}`, /USE・CREATE\/DROP\/ALTER DATABASE/],
      [`/*!50000 USE mysql */;\n${seed}`, /USE・CREATE\/DROP\/ALTER DATABASE/],
      [`select 1; use\`mysql\`;\n${seed}`, /USE・CREATE\/DROP\/ALTER DATABASE/],
      [`load data infile '/tmp/x' into table customer;\n${seed}`, /LOAD DATA INFILE/],
      [`select name into outfile '/tmp/x' from customer;\n${seed}`, /INTO OUTFILE/],
      [`set @@global.max_connections = 100;\n${seed}`, /SET GLOBAL\/PERSIST/],
      [`set persist max_connections = 100;\n${seed}`, /SET GLOBAL\/PERSIST/],
      [`commit work;\n${seed}`, /COMMIT/],
      [`lock tables customer read;\n${seed}`, /LOCK TABLES/],
      [`\\u mysql\n${seed}`, /mysql の命令/],
      [`connect mysql\n${seed}`, /mysql の命令/],
    ]) {
      fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), bad);
      const moved = ps('reset-old.ps1');
      assert.notEqual(moved.status, 0);
      assert.match(moved.stdout + moved.stderr, pattern);
      assert.equal(mysql(db, 'select count(*) from customer'), '2');
    }
    // Backslash escapes like \u inside string literals do not trigger false positives.
    fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), "insert into customer (id, name) values (1, 'テスト\\\\u0041\\\\r\\\\n'), (2, 'use mysql; ok');\n");
    assert.equal(ps('reset-old.ps1').status, 0);
    assert.equal(mysql(db, 'select count(*) from customer'), '2');
    fs.writeFileSync(path.join(repo, 'db/demo-data.sql'), seed);
    assert.equal(ps('create-old-db.ps1', '-Recreate').status, 0);
    // A database of the same name that the kit did not make (even with a view named spec_relay_owner): nothing is emptied.
    mysql('', `drop database \`${db}\``);
    mysql('', `create database \`${db}\``);
    mysql(db, 'create table shared (x int); insert into shared values (1); create view spec_relay_owner as select 1 as x');
    assert.notEqual(ps('create-old-db.ps1').status, 0);
    assert.notEqual(ps('create-old-db.ps1', '-Recreate').status, 0);
    assert.notEqual(ps('reset-old.ps1').status, 0);
    assert.equal(mysql(db, 'select count(*) from shared'), '1');
  } finally {
    spawnSync('mysql', ['--host', process.env.TEST_DB_HOST, '--port', process.env.TEST_DB_PORT || '3306', '--user', process.env.TEST_DB_USER, '-e', `drop database if exists \`${otherDb}\``], { encoding: 'utf8', env });
    spawnSync('mysql', ['--host', process.env.TEST_DB_HOST, '--port', process.env.TEST_DB_PORT || '3306', '--user', process.env.TEST_DB_USER, '-e', `drop database if exists \`${db}\``], { encoding: 'utf8', env });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
