import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { checkReview, checkPortReady, checkPortDone, baselineHash, archivedChange, sourceFiles, databaseHash, main, nextSteps, language, inventoryRows, inventoryRowFor, reviewRemarks, noteState } from '../scripts/gate.mjs';
import { quiet } from './helpers.mjs';
import { tempDir, writeChecked as write, walkthrough } from './helpers.mjs';

// A source file with no site and enough lines for the fixtures' trace ranges.
const PHP = `<?php\n${'//\n'.repeat(40)}`;

const CHANGE = 'openspec/changes/extract-calc';
const SPEC = `## Purpose\n\nAdds numbers.\n\n## ADDED Requirements\n\n### Requirement: Add two numbers\nThe system SHALL add.\n\n#### Scenario: s\n- **WHEN** x\n- **THEN** y\n\n### Requirement: Reject text\nThe system SHALL reject text.\n\n#### Scenario: t\n- **WHEN** x\n- **THEN** y\n`;
const QUESTIONS = '# Questions\n\n## Suspected bugs\n- Q1. Overflow wraps - keep or fix?\n  - Recommended: keep\n  - Why: the old system does it\n\n## Ambiguities\nNone\n';
const GOOD = 'Reviewer: Uma\n\n## 1. Requirements\n- [x] R1 Add two numbers\n- [x] R2 Reject text\n\n## 2. Screens\n- [x] S0 This capability has no screens\n\n## 3. Questions\n- [x] Q1 Overflow: decision: keep\n';

const CROSSCHECK = '| Item | Verdict | Evidence |\n|---|---|---|\n| R1 Add two numbers | confirmed | src/calc.php:3 |\n| R2 Reject text | confirmed | src/calc.php:9 |\n';
const SOURCE_MAP = '# Source map\n\n## Source files\n| Path | Role | In scope |\n|---|---|---|\n| `src/calc.php` | calculator | full |\n\n## Entry points\n- `src/calc.php` - the page\n';
const WALK = `${walkthrough(['src/calc.php'])}| \`src/calc.php\` | the refusal | covered R2: t | src/calc.php:9 |\n`;
const TRACE = '| Requirement | Source | Existing tests |\n|---|---|---|\n| Add two numbers | src/calc.php:add:3-5 | none |\n| R2 Reject text | `src/calc.php:add:9` | none |\n';

// The archived survey that lists the capability the fixtures review.
function surveyed(dir, caps = ['calc']) {
  write(dir, 'openspec/changes/archive/2026-11-01-survey/capabilities.md', `# Capabilities\n\n${caps.map((c, i) => `${i + 1}. \`${c}\`\n   - \`src/\``).join('\n')}\n`);
  return dir;
}

function repo(review, { questions = QUESTIONS, screens = '# Screens\n\nNone\n', crosscheck = CROSSCHECK, sourceMap = SOURCE_MAP, trace = TRACE, walk = WALK } = {}) {
  const dir = surveyed(tempDir());
  write(dir, 'src/calc.php', PHP);
  write(dir, `${CHANGE}/specs/calc/spec.md`, SPEC);
  if (sourceMap !== null) write(dir, `${CHANGE}/source-map.md`, sourceMap);
  if (trace !== null) write(dir, `${CHANGE}/trace.md`, trace);
  write(dir, `${CHANGE}/coverage.md`, '| Site | Verdict | Evidence |\n|---|---|---|\n');
  write(dir, `${CHANGE}/questions.md`, questions);
  if (screens !== null) write(dir, `${CHANGE}/screens.md`, screens);
  if (crosscheck !== null) write(dir, `${CHANGE}/crosscheck.md`, crosscheck);
  if (walk !== null) write(dir, `${CHANGE}/walkthrough.md`, walk);
  if (review !== null) write(dir, `${CHANGE}/review.md`, review);
  return dir;
}

test('a complete, ticked review passes', () => {
  assert.deepEqual(checkReview(repo(GOOD), 'extract-calc'), { ok: true, problems: [] });
});

test('a crosscheck row holds only for the text it judged: a changed requirement needs a check again', async () => {
  const { merge } = await import('../scripts/merge.mjs');
  const { findings } = await import('../scripts/findings.mjs');
  const { items } = await import('../scripts/draft.mjs');
  const dir = repo(GOOD);
  // Rows typed by hand carry no code.
  fs.writeFileSync(path.join(dir, CHANGE, 'crosscheck.md'), CROSSCHECK);
  assert.match(checkReview(dir, 'extract-calc').problems.join('\n'), /crosscheck row of requirement "Add two numbers" carries no code/);
  assert.deepEqual(findings(dir, 'extract-calc').recheck.map((r) => `${r.item} ${r.status}`), ['R1 Add two numbers no code', 'R2 Reject text no code']);
  // merge.mjs writes the code of each item's text as it is.
  const work = 'openspec/spec-relay/work/extract-calc/crosscheck';
  fs.mkdirSync(path.join(dir, work), { recursive: true });
  fs.writeFileSync(path.join(dir, work, '01.md'), CROSSCHECK);
  assert.equal(merge(dir, { into: `${CHANGE}/crosscheck.md`, parts: [work], clean: true }).ok, true);
  const codes = items(dir, 'extract-calc').codes;
  assert.match(fs.readFileSync(path.join(dir, CHANGE, 'crosscheck.md'), 'utf8'), new RegExp(`\\| R2 Reject text <!-- item ${codes['R2 Reject text']} --> \\| confirmed`));
  assert.deepEqual(checkReview(dir, 'extract-calc'), { ok: true, problems: [] });
  assert.equal(findings(dir, 'extract-calc').done, true);
  // A fix changes R2 (a scenario line): whatever the analyst reports, R2 needs a checker again, R1 does not.
  const spec = path.join(dir, CHANGE, 'specs/calc/spec.md');
  fs.writeFileSync(spec, SPEC.replace('#### Scenario: t\n- **WHEN** x', '#### Scenario: t\n- **WHEN** a letter'));
  assert.deepEqual(checkReview(dir, 'extract-calc').problems, ['requirement "Reject text" changed after its crosscheck; have a checker check it again and merge its part (findings.mjs lists it under recheck)']);
  let result = findings(dir, 'extract-calc');
  assert.deepEqual(result.recheck.map((r) => `${r.item} ${r.status}`), ['R2 Reject text changed']);
  assert.equal(result.done, false);
  // Only trailing spaces or a comment: the same text.
  fs.writeFileSync(spec, `${SPEC.replace('The system SHALL add.', 'The system SHALL add.   <!-- note -->')}`);
  assert.deepEqual(checkReview(dir, 'extract-calc'), { ok: true, problems: [] });
  fs.writeFileSync(spec, SPEC.replace('#### Scenario: t\n- **WHEN** x', '#### Scenario: t\n- **WHEN** a letter'));
  // A checker that copied the code of the old text read it before the change: refused.
  fs.mkdirSync(path.join(dir, work), { recursive: true });
  fs.writeFileSync(path.join(dir, work, '02.md'), `| Item | Verdict | Evidence |\n|---|---|---|\n| R2 Reject text <!-- item ${codes['R2 Reject text']} --> | confirmed | src/calc.php:9 |\n`);
  assert.match(merge(dir, { into: `${CHANGE}/crosscheck.md`, parts: [work], clean: true }).problems.join(), /read R2 Reject text as it was before it changed/);
  fs.writeFileSync(path.join(dir, work, '02.md'), '| Item | Verdict | Evidence |\n|---|---|---|\n| R2 Reject text | confirmed | src/calc.php:9 refuses letters |\n');
  assert.equal(merge(dir, { into: `${CHANGE}/crosscheck.md`, parts: [work], clean: true }).ok, true);
  assert.deepEqual(checkReview(dir, 'extract-calc'), { ok: true, problems: [] });
  // The orchestrator turns a verdict into a question by hand: the code in the Item cell stays.
  const file = path.join(dir, CHANGE, 'crosscheck.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(\| R1 Add two numbers <!-- item [0-9a-f]{8} --> \|) confirmed/, '$1 question Q1'));
  assert.deepEqual(checkReview(dir, 'extract-calc'), { ok: true, problems: [] });
  // A new screen with no row is listed too.
  fs.writeFileSync(path.join(dir, CHANGE, 'screens.md'), '# Screens\n\n### Screen: Calculator\n- the form\n');
  result = findings(dir, 'extract-calc');
  assert.deepEqual(result.recheck.filter((r) => r.from === 'crosscheck').map((r) => `${r.item} ${r.status}`), ['S1 Calculator missing']);
  assert.ok(result.gate.length > 0, 'what the gate still finds keeps done false');
});

test('review gate failures', () => {
  const cases = {
    'review.md is missing': null,
    'no checklist items': 'Reviewer: Uma\n',
    'not ticked: R2': GOOD.replace('- [x] R2', '- [ ] R2'),
    'no review item: "Reject text"': GOOD.replace('- [x] R2 Reject text\n', ''),
    'no review item: Q1': GOOD.replace('- [x] Q1 Overflow: decision: keep\n', ''),
    'no recorded decision: Q1': GOOD.replace('decision: keep', 'decision:'),
    'names no reviewer': GOOD.replace('Reviewer: Uma', 'Reviewer: <!-- name -->'),
  };
  for (const [expected, review] of Object.entries(cases)) {
    const result = checkReview(repo(review), 'extract-calc');
    assert.equal(result.ok, false, expected);
    assert.ok(result.problems.some((p) => p.includes(expected)), `${expected}: ${result.problems}`);
  }
});

test('ticks inside HTML comments do not count', () => {
  const result = checkReview(repo(`${GOOD.replace('- [x] R2 Reject text', '<!-- - [x] R2 Reject text -->')}`), 'extract-calc');
  assert.ok(result.problems.some((p) => p.includes('"Reject text"')));
});

function foundation(dir) {
  write(dir, 'openspec/changes/archive/2026-11-01-survey/context-map.md', '### Context: billing\n');
  write(dir, 'openspec/changes/archive/2026-11-02-target-design/architecture.md', '# a\n');
}

test('port-ready needs a baseline and no active extract change', () => {
  const dir = tempDir();
  let problems = checkPortReady(dir, 'billing/invoice').problems.join();
  assert.match(problems, /no baseline spec/);
  assert.match(problems, /no archived survey/);
  assert.match(problems, /no archived target-design/);
  foundation(dir);
  write(dir, 'openspec/specs/billing/invoice/spec.md', SPEC);
  write(dir, 'openspec/changes/extract-billing-invoice/review.md', GOOD);
  assert.match(checkPortReady(dir, 'billing/invoice').problems.join(), /still active/);
  fs.rmSync(path.join(dir, 'openspec/changes/extract-billing-invoice'), { recursive: true });
  assert.deepEqual(checkPortReady(dir, 'billing/invoice'), { ok: true, problems: [] });
  write(dir, 'openspec/changes/amend-billing-invoice-v2/reason.md', '# r\n');
  assert.match(checkPortReady(dir, 'billing/invoice').problems.join(), /amend change amend-billing-invoice-v2 is still active/);
});

test('port-done needs at least one task and every task done', () => {
  const dir = tempDir();
  assert.equal(checkPortDone(dir, 'port-calc').ok, false);
  write(dir, 'openspec/changes/port-calc/tasks.md', '# Tasks\n');
  assert.match(checkPortDone(dir, 'port-calc').problems.join(), /no tasks/);
  write(dir, 'openspec/changes/port-calc/tasks.md', '# Tasks\n- [x] 1.1 a\n- [ ] 1.2 b\n');
  assert.match(checkPortDone(dir, 'port-calc').problems.join(), /not done: 1.2 b/);
  write(dir, 'openspec/changes/port-calc/tasks.md', '# Tasks\n- [x] 1.1 a\n- [X] 1.2 b\n');
  assert.match(checkPortDone(dir, 'port-calc').problems.join(), /records no baseline hash/);
  write(dir, 'openspec/specs/calc/spec.md', SPEC);
  const hash = baselineHash(dir, 'calc');
  write(dir, 'openspec/changes/port-calc/proposal.md', `## Baseline\n- \`calc\` sha256:${hash}\n`);
  // What is left is the evidence of the port (tests/port.test.mjs).
  assert.deepEqual(checkPortDone(dir, 'port-calc').problems.filter((p) => /not done|no tasks|baseline/.test(p)), []);
  // A CRLF checkout of the same baseline has the same hash.
  write(dir, 'openspec/specs/calc/spec.md', SPEC.replace(/\n/g, '\r\n'));
  assert.equal(baselineHash(dir, 'calc'), hash);
  // An archived amendment changed the baseline.
  write(dir, 'openspec/specs/calc/spec.md', `${SPEC}\n### Requirement: More\n`);
  assert.match(checkPortDone(dir, 'port-calc').problems.join(), /baseline of calc changed/);
});

test('review items must match requirement names exactly, once each', () => {
  const spec = SPEC.replace('Reject text', 'Add two numbers twice');
  const dir = repo(GOOD.replace('R2 Reject text', 'R2 Add two numbers twice'), { crosscheck: CROSSCHECK.replace('R2 Reject text', 'R2 Add two numbers twice'), trace: TRACE.replace('R2 Reject text', 'R2 Add two numbers twice') });
  write(dir, `${CHANGE}/specs/calc/spec.md`, spec);
  assert.equal(checkReview(dir, 'extract-calc').ok, true);
  write(dir, `${CHANGE}/review.md`, GOOD.replace('- [x] R1 Add two numbers\n', '').replace('R2 Reject text', 'R2 Add two numbers twice'));
  assert.match(checkReview(dir, 'extract-calc').problems.join(), /no review item: "Add two numbers"/);
});

test('requirements OpenSpec would archive count even in lower case or comments', () => {
  for (const extra of ['### requirement: Hidden lowercase\n', '<!--\n### Requirement: Commented out\n-->\n']) {
    const dir = repo(GOOD);
    write(dir, `${CHANGE}/specs/calc/spec.md`, SPEC + extra);
    assert.match(checkReview(dir, 'extract-calc').problems.join(), /no review item/, extra);
  }
});

test('boxes count the way OpenSpec counts them, and fenced lines do not count', () => {
  assert.match(checkReview(repo(`${GOOD}1. [ ] C1 Coverage\n`), 'extract-calc').problems.join(), /not ticked: C1/);
  assert.match(checkReview(repo(`${GOOD}<!--\n- [ ] C2 hidden\n-->\n`), 'extract-calc').problems.join(), /not ticked/);
  const fenced = GOOD.replace('- [x] R2 Reject text', '```\n- [x] R2 Reject text\n```');
  assert.match(checkReview(repo(fenced), 'extract-calc').problems.join(), /"Reject text"/);
  const dir = tempDir();
  write(dir, 'openspec/changes/port-calc/tasks.md', '# Tasks\n- [x] 1.1 a\n1. [ ] 1.2 b\n+ [ ] 1.3 c\n');
  assert.equal(checkPortDone(dir, 'port-calc').problems.filter((p) => p.startsWith('not done')).length, 2);
});

test('questions: missing file, other id formats and placeholder decisions', () => {
  const missing = repo(GOOD);
  fs.rmSync(path.join(missing, `${CHANGE}/questions.md`));
  assert.match(checkReview(missing, 'extract-calc').problems.join(), /questions.md is missing/);
  const formats = repo(GOOD, { questions: '| Id | Q |\n|---|---|\n| Q1 | a |\n1. **Q2** b\n- [Q3] c\n' });
  const problems = checkReview(formats, 'extract-calc').problems.join();
  assert.match(problems, /no review item: Q2/);
  assert.match(problems, /no review item: Q3/);
  assert.ok(checkReview(repo(GOOD.replace('- [x] Q1 Overflow', '- [x] **Q1** Overflow')), 'extract-calc').ok);
  for (const placeholder of ['TBD', '<decision>', '...']) {
    assert.match(checkReview(repo(GOOD.replace('decision: keep', `decision: ${placeholder}`)), 'extract-calc').problems.join(), /no recorded decision/);
  }
  assert.match(checkReview(repo(GOOD.replace('Reviewer: Uma', 'Reviewer: <name>')), 'extract-calc').problems.join(), /no reviewer/);
});

test('port-ready normalises the capability path', () => {
  const dir = tempDir();
  write(dir, 'openspec/specs/billing/invoice/spec.md', SPEC);
  write(dir, 'openspec/changes/extract-billing-invoice/review.md', GOOD);
  foundation(dir);
  for (const cap of ['billing/invoice/', './billing/invoice', 'billing//invoice', 'billing\\invoice']) {
    assert.match(checkPortReady(dir, cap).problems.join(), /still active/, cap);
  }
  assert.equal(checkPortReady(dir, '../x').ok, false);
});

test('CRLF and a UTF-8 BOM are read normally; UTF-16 files fail the gate', () => {
  const crlf = (text) => text.replace(/\n/g, '\r\n');
  const dir = repo(`\uFEFF${crlf(GOOD)}`, { questions: `\uFEFF${crlf(QUESTIONS)}` });
  write(dir, `${CHANGE}/specs/calc/spec.md`, `\uFEFF${crlf(SPEC)}`);
  assert.deepEqual(checkReview(dir, 'extract-calc'), { ok: true, problems: [] });

  // What Windows PowerShell 5.1 writes with `>` or Out-File.
  const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  for (const rel of ['questions.md', 'specs/calc/spec.md', 'review.md']) {
    const bad = repo(GOOD.replace('- [x] Q1 Overflow: decision: keep\n', ''), { questions: '# Questions\nNone\n' });
    fs.writeFileSync(path.join(bad, CHANGE, rel), utf16(rel === 'questions.md' ? QUESTIONS : 'x\n'));
    assert.match(checkReview(bad, 'extract-calc').problems.join(), /not UTF-8/, rel);
  }
  const port = tempDir();
  fs.mkdirSync(path.join(port, 'openspec/changes/port-calc'), { recursive: true });
  fs.writeFileSync(path.join(port, 'openspec/changes/port-calc/tasks.md'), utf16('- [x] 1.1 a\n'));
  assert.equal(checkPortDone(port, 'port-calc').ok, false);
});

test('a spec file with no requirements fails the review gate', () => {
  const dir = repo(GOOD);
  write(dir, `${CHANGE}/specs/calc/spec.md`, '## Purpose\n\nNothing here.\n');
  assert.match(checkReview(dir, 'extract-calc').problems.join(), /no requirements found/);
});

test('screens need review items and crosscheck rows; crosscheck verdicts must be resolved', () => {
  const screens = '### Screen: 請求書入力\n- **Entry**: x\n';
  const withScreen = repo(GOOD, { screens });
  let problems = checkReview(withScreen, 'extract-calc').problems.join('\n');
  assert.match(problems, /screen has no review item: "請求書入力"/);
  assert.match(problems, /screen has no crosscheck row: "請求書入力"/);
  assert.match(problems, /review.md has an S0 item \(no screens\), but screens.md lists screens/);
  const ok = repo(GOOD.replace('- [x] S0 This capability has no screens', '- [x] S1 請求書入力'), { screens, crosscheck: `${CROSSCHECK}| S1 請求書入力 | confirmed | x |\n` });
  assert.deepEqual(checkReview(ok, 'extract-calc'), { ok: true, problems: [] });
  // "None" is confirmed by the person with S0, ticked like any item.
  problems = checkReview(repo(GOOD.replace('- [x] S0 This capability has no screens\n', '')), 'extract-calc').problems.join('\n');
  assert.match(problems, /screens.md says None, but review.md has no S0 item/);
  problems = checkReview(repo(GOOD.replace('- [x] S0', '- [ ] S0')), 'extract-calc').problems.join('\n');
  assert.match(problems, /not ticked: S0 This capability has no screens/);
  assert.ok(checkReview(repo(GOOD, { screens: '# Screens\r\n\r\nNone.\r\n' }), 'extract-calc').ok);
  // S0 confirms exactly that there are no screens, not something else.
  problems = checkReview(repo(GOOD.replace('S0 This capability has no screens', 'S0 Screens look fine')), 'extract-calc').problems.join('\n');
  assert.match(problems, /the S0 item must read "S0 This capability has no screens", not "S0 Screens look fine"/);

  assert.match(checkReview(repo(GOOD, { screens: null }), 'extract-calc').problems.join(), /screens.md is missing/);
  assert.match(checkReview(repo(GOOD, { crosscheck: null }), 'extract-calc').problems.join(), /crosscheck.md is missing/);
  for (const verdict of ['mismatch', 'unclear', '']) {
    problems = checkReview(repo(GOOD, { crosscheck: CROSSCHECK.replace('| R2 Reject text | confirmed', `| R2 Reject text | ${verdict}`) }), 'extract-calc').problems.join();
    assert.match(problems, /crosscheck of requirement "Reject text"/, verdict);
  }
  assert.ok(checkReview(repo(GOOD, { crosscheck: CROSSCHECK.replace('| R2 Reject text | confirmed', '| R2 Reject text | question Q1') }), 'extract-calc').ok);
  assert.match(checkReview(repo(GOOD, { crosscheck: CROSSCHECK.replace(/\| R2[^\n]*\n/, '') }), 'extract-calc').problems.join(), /no crosscheck row: "Reject text"/);
});

const SURVEY = 'openspec/changes/survey';
const NO_DATABASE = '# Databases\n\n## Databases\nNone\n\n## Logic in the database\nNone\n\n## Missing definitions\nNone\n\n## Snapshot\nsha256: none\n';
function survey({ inventory, review, capabilities, database } = {}) {
  const dir = tempDir();
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root (read-only; only openspec/ and the target root may change): .\n  Target root (new implementation): ts\n');
  write(dir, `${SURVEY}/.openspec.yaml`, 'schema: spec-relay-survey\n');
  write(dir, 'src/billing/invoice.php', PHP);
  write(dir, 'src/common/db.php', PHP);
  write(dir, 'vendor/lib.php', PHP);
  write(dir, 'ts/index.ts', '');
  write(dir, '.git/HEAD', 'ref');
  write(dir, '.agents/skills/openspec-explore/SKILL.md', '#');
  write(dir, '.agents/skills/.openspec-target', 'github-copilot\n');
  write(dir, `${SURVEY}/context-map.md`, '## Contexts\n\n### Context: platform\n- x\n\n### Context: billing\n- y\n');
  const rows = inventory ?? '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | | library |\n';
  write(dir, `${SURVEY}/inventory.md`, rows);
  write(dir, `${SURVEY}/capabilities.md`, capabilities ?? '# Capabilities\n\n### platform\n1. `platform/db` DB\n   - `src/common/db.php`\n\n### billing\n1. `billing/invoice` 請求書\n   - `src/billing/`\n');
  write(dir, `${SURVEY}/review.md`, review ?? 'Reviewer: Uma\n\n- [x] K1 platform: 共通基盤\n- [x] K2 billing: 請求\n- [x] M1 map\n- [x] M2 owners\n- [x] M3 glossary\n- [x] M4 capabilities\n- [x] M5 carry\n- [x] C1 coverage\n');
  write(dir, `${SURVEY}/database.md`, database ?? NO_DATABASE);
  return dir;
}

test('the survey gate checks contexts, the inventory and the capability list', () => {
  const dir = survey();
  assert.deepEqual(sourceFiles(dir), ['src/billing/invoice.php', 'src/common/db.php', 'vendor/lib.php']);
  assert.deepEqual(checkReview(dir, 'survey'), { ok: true, problems: [] });

  const missing = survey({ inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/billing/ | billing | port | |\n| ./vendor/lib.php | excluded | | library |\n| src/x | shipping | port | |\n' });
  const problems = checkReview(missing, 'survey').problems.join('\n');
  assert.match(problems, /source file not in the inventory: src\/common\/db.php/);
  assert.doesNotMatch(problems, /vendor/);
  assert.match(problems, /unknown context "shipping"/);
  assert.match(checkReview(survey({ review: 'Reviewer: Uma\n- [x] K1 platform\n' }), 'survey').problems.join(), /context has no review item: billing/);

  write(dir, `${SURVEY}/capabilities.md`, '### billing\n1. `billing/invoice`\n2. `shipping/x`\n3. `billing-invoice/a`\n4. `Billing`\n');
  const caps = checkReview(dir, 'survey').problems.join('\n');
  assert.match(caps, /"shipping\/x" starts with an unknown context/);
  assert.match(caps, /"Billing" is not <context>\/<name>/);
});

test('the survey keeps the fixed review items, and an excluded file needs a reason', () => {
  // Dropping the items for the map, the owners, the order, the carried and the excluded files hid them from the person.
  const dropped = survey({ review: 'Reviewer: Uma\n\n- [x] K1 platform\n- [x] K2 billing\n- [x] M1 map\n- [x] M3 glossary\n' });
  assert.deepEqual(checkReview(dropped, 'survey').problems, [
    'review.md has no M2 item for the owners of shared data (keep the template\'s items)',
    'review.md has no M4 item for the capability list and its order (keep the template\'s items)',
    'review.md has no M5 item for the files marked carry (keep the template\'s items)',
    'review.md has no C1 item for the files marked excluded (keep the template\'s items)',
  ]);
  // An item that is there but not ticked is the ordinary "unchecked" failure, not a missing one.
  const unticked = checkReview(survey({ review: 'Reviewer: Uma\n\n- [x] K1 platform\n- [x] K2 billing\n- [x] M1 map\n- [x] M2 owners\n- [x] M3 glossary\n- [x] M4 capabilities\n- [x] M5 carry\n- [ ] C1 coverage\n' }), 'survey').problems.join('\n');
  assert.doesNotMatch(unticked, /has no C1 item/);
  assert.match(unticked, /C1/);
  // M10 is not M1.
  assert.match(checkReview(survey({ review: 'Reviewer: Uma\n\n- [x] K1 platform\n- [x] K2 billing\n- [x] M10 map\n- [x] M2 o\n- [x] M3 g\n- [x] M4 c\n- [x] M5 c\n- [x] C1 c\n' }), 'survey').problems.join('\n'), /has no M1 item/);

  const inventory = (notes) => `| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | | ${notes} |\n`;
  for (const empty of ['', '-', 'TBD', '<!-- library -->']) {
    assert.deepEqual(checkReview(survey({ inventory: inventory(empty) }), 'survey').problems, ['inventory row "vendor/" is excluded with no reason in Notes (generated code, vendored library, build output, dead code...)'], empty);
  }
  assert.deepEqual(checkReview(survey({ inventory: inventory('Composer が入れたライブラリ') }), 'survey').problems, []);
  // A row that is not excluded needs no note; a translated header is read by name.
  assert.deepEqual(checkReview(survey({ inventory: '| パス | コンテキスト | 扱い | 備考 |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | | ライブラリ |\n' }), 'survey').problems, []);
});

test('the target design keeps the fixed review items', () => {
  const dir = survey();
  fs.mkdirSync(path.join(dir, 'openspec/changes/archive'));
  fs.renameSync(path.join(dir, SURVEY), path.join(dir, 'openspec/changes/archive/2026-11-01-survey'));
  const T = 'openspec/changes/target-design';
  write(dir, `${T}/.openspec.yaml`, 'schema: spec-relay-target\n');
  write(dir, `${T}/ui.md`, UI);
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n| billing | ts/billing |\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | no | no | no |\n');
  write(dir, `${T}/conventions.md`, '## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm.cmd test` |\n| Boundary check | `npx.cmd depcruise src` |\n');
  write(dir, `${T}/data.md`, '# Data\n\n## Schema policy\nNone\n');
  // Only the per-context items: the conventions, the commands, sign-in and the shared look were never put to the person.
  write(dir, `${T}/review.md`, 'Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform: levels\n- [x] E2 billing: levels\n- [x] U1 platform: screens\n- [x] U2 billing: screens\n');
  assert.deepEqual(checkReview(dir, 'target-design').problems, [
    'review.md has no A0 item for the style (keep the template\'s items)',
    'review.md has no A90 item for data ownership (keep the template\'s items)',
    'review.md has no A91 item for the boundary check (keep the template\'s items)',
    'review.md has no V1 item for runtime and frameworks (keep the template\'s items)',
    'review.md has no V2 item for the language mapping (keep the template\'s items)',
    'review.md has no V3 item for the coding conventions (keep the template\'s items)',
    'review.md has no V4 item for the commands (keep the template\'s items)',
    'review.md has no E90 item for sign-in and recorded data (keep the template\'s items)',
    'review.md has no U90 item for the shared look, carried files and client-side scripts (keep the template\'s items)',
  ]);
  write(dir, `${T}/review.md`, `Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform: levels\n- [x] E2 billing: levels\n${UI_BOXES}`);
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] });
});

const UI = '# UI\n\n## Screens\n| Context | Screens | Source kind | Target | Policy | Why |\n|---|---|---|---|---|---|\n| platform | all | PHP pages | Thymeleaf | same | |\n| billing | all | WinForms | React | layout | |\n| billing | printed reports | Crystal Reports | PDF | same | |\n\n## Carried files\nNone\n';
// The items every target design has, whatever its contexts.
const FIXED_BOXES = '- [x] A0 style\n- [x] A90 ownership\n- [x] A91 boundary\n- [x] V1 runtime\n- [x] V2 mapping\n- [x] V3 coding\n- [x] V4 commands\n- [x] E90 sign-in\n';
const UI_BOXES = `- [x] U1 platform: screens\n- [x] U2 billing: screens\n- [x] U90 shared look\n${FIXED_BOXES}`;

test('the target-design gate needs a module and verification levels for every context', () => {
  const dir = survey();
  fs.mkdirSync(path.join(dir, 'openspec/changes/archive'));
  fs.renameSync(path.join(dir, SURVEY), path.join(dir, 'openspec/changes/archive/2026-11-01-survey'));
  const T = 'openspec/changes/target-design';
  write(dir, `${T}/.openspec.yaml`, 'schema: spec-relay-target\n');
  write(dir, `${T}/review.md`, `Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform: levels\n- [x] E2 \`billing\`: levels\n${UI_BOXES}`);
  write(dir, `${T}/ui.md`, UI);
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | yes | 未定 | no |\n');
  write(dir, `${T}/conventions.md`, '## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm.cmd test` |\n| Boundary check | |\n');
  assert.deepEqual(checkReview(dir, 'target-design').problems, [
    'architecture.md has no module row for context billing',
    'conventions.md names no Boundary check command (## Commands, | Boundary check | <command> |)',
    'verification.md: the B2 cell of context billing is "未定"; write yes or no',
    'data.md is missing (write "None" when the survey found no database)',
  ]);
  write(dir, `${T}/data.md`, '# Data\n\n## Schema policy\nNone\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | yes | no | no |\n');
  write(dir, `${T}/conventions.md`, '## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm.cmd test` |\n| Boundary check | `npx.cmd depcruise src` |\n');
  write(dir, `${T}/review.md`, 'Reviewer: Uma\n- [x] A1 platform\n- [x] E1 platform\n');
  assert.match(checkReview(dir, 'target-design').problems.join(), /module of context billing has no review item/);
  assert.match(checkReview(dir, 'target-design').problems.join(), /screen policy of context billing has no review item \(U<n> billing\)/);
  write(dir, `${T}/review.md`, `Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform: levels\n- [x] E2 \`billing\`: levels\n${UI_BOXES}`);
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n| `billing` | ts/billing |\n');
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] });
});

test('the amend gate: a reason, review items for the delta, crosscheck except for removed requirements', () => {
  const dir = surveyed(tempDir());
  write(dir, 'openspec/specs/calc/spec.md', SPEC);
  const A = 'openspec/changes/amend-calc';
  write(dir, `${A}/.openspec.yaml`, 'schema: spec-relay-amend\n');
  write(dir, `${A}/specs/calc/spec.md`, '## MODIFIED Requirements\n\n### Requirement: Add two numbers\nThe system SHALL truncate.\n\n## REMOVED Requirements\n\n### Requirement: Reject text\n**Reason**: not in the code\n');
  write(dir, `${A}/crosscheck.md`, '| Item | Verdict | Evidence |\n|---|---|---|\n| R1 Add two numbers | confirmed | x |\n');
  write(dir, 'src/calc.php', PHP);
  write(dir, `${A}/trace.md`, '| Requirement | Source | Existing tests |\n|---|---|---|\n| Add two numbers | src/calc.php:add:3 | none |\n| Reject text | removed | |\n');
  write(dir, `${A}/review.md`, 'Reviewer: Uma\n- [x] R1 Add two numbers\n- [x] R2 Reject text\n- [x] I1 impact\n');
  assert.match(checkReview(dir, 'amend-calc').problems.join(), /reason.md gives no reason/);
  write(dir, `${A}/reason.md`, '# Reason\n\n## What the source code does\nTruncates (src/calc.php:3).\n');
  assert.deepEqual(checkReview(dir, 'amend-calc'), { ok: true, problems: [] });
  write(dir, `${A}/review.md`, 'Reviewer: Uma\n- [x] R1 Add two numbers\n');
  assert.match(checkReview(dir, 'amend-calc').problems.join(), /no review item: "Reject text"/);
  // The trace covers the delta, except REMOVED requirements.
  write(dir, `${A}/review.md`, 'Reviewer: Uma\n- [x] R1 Add two numbers\n- [x] R2 Reject text\n');
  write(dir, `${A}/trace.md`, '| Requirement | Source | Existing tests |\n|---|---|---|\n| Reject text | removed | |\n');
  assert.deepEqual(checkReview(dir, 'amend-calc').problems, ['requirement has no trace row: "Add two numbers"']);
});

test('archived changes: the newest by date and rerun number', () => {
  const dir = tempDir();
  for (const name of ['2026-11-01-survey', '2026-11-03-survey', '2026-11-03-survey-v2', '2026-11-04-survey-extra']) fs.mkdirSync(path.join(dir, 'openspec/changes/archive', name), { recursive: true });
  assert.equal(path.basename(archivedChange(dir, 'survey')), '2026-11-03-survey-v2');
  assert.equal(archivedChange(dir, 'target-design'), null);
});

test('gate baseline prints the hash', () => {
  const dir = tempDir();
  write(dir, 'openspec/specs/calc/spec.md', SPEC);
  const logs = [];
  const { log } = console;
  console.log = (text) => logs.push(text);
  try { assert.equal(main(['baseline', '--capability', 'calc', '--root', dir]), 0); } finally { console.log = log; }
  assert.equal(JSON.parse(logs[0]).sha256, baselineHash(dir, 'calc'));
  assert.equal(quiet(() => main(['baseline', '--capability', 'nope', '--root', dir])), 1);
});

test('crosscheck verdicts: the whole cell, one row per item, questions that exist', () => {
  const bad = {
    'confirmed? No: mismatch': /is "confirmed\? no: mismatch"/,
    'confirmed partially; scenario 2 mismatch': /is "confirmed partially/,
    'question Q9': /points to Q9, which is not in questions.md/,
  };
  for (const [verdict, expected] of Object.entries(bad)) {
    const problems = checkReview(repo(GOOD, { crosscheck: CROSSCHECK.replace('| R2 Reject text | confirmed', `| R2 Reject text | ${verdict}`) }), 'extract-calc').problems.join();
    assert.match(problems, expected, verdict);
  }
  assert.ok(checkReview(repo(GOOD, { crosscheck: CROSSCHECK.replace('| R2 Reject text | confirmed', '| R2 Reject text | Confirmed.') }), 'extract-calc').ok);
  const twice = repo(GOOD, { crosscheck: `${CROSSCHECK}| R2 Reject text | mismatch | later |\n` });
  assert.match(checkReview(twice, 'extract-calc').problems.join(), /more than one crosscheck row: "Reject text"/);
});

test('screens.md needs readable screen headings or only None', () => {
  for (const screens of ['## Screen: Login\n', '### 画面: ログイン\n']) {
    assert.match(checkReview(repo(GOOD, { screens }), 'extract-calc').problems.join(), /no "### Screen: <name>" heading/, screens);
  }
  assert.ok(checkReview(repo(GOOD, { screens: '# Screens\n<!-- c -->\nNone\n' }), 'extract-calc').ok);
});

test('inventory paths keep their characters; a bad source root fails', () => {
  const dir = survey({
    inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| `src/my_module/file_a.php` | billing | port | |\n| src/Copy (1).php | billing | port | |\n| src/[id].php | billing | port | |\n| src/billing/ | billing | port | |\n| src/common/ | platform | port | |\n| vendor/ | excluded | | library |\n',
    capabilities: '### platform\n1. `platform/db`\n   - `src/common/`\n\n### billing\n1. `billing/invoice`\n   - `src/` and the odd names under it\n',
  });
  for (const f of ['src/my_module/file_a.php', 'src/Copy (1).php', 'src/[id].php']) write(dir, f, 'x');
  assert.deepEqual(checkReview(dir, 'survey'), { ok: true, problems: [] });
  for (const root of ['srcc', '../legacy', 'C:\\\\work\\\\legacy']) {
    write(dir, 'openspec/config.yaml', `context: |\n  Source root (read-only): ${root}\n`);
    assert.match(checkReview(dir, 'survey').problems.join(), /is not a folder inside the repository/, root);
  }
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root (read-only): "src"  # quoted\n');
  assert.equal(checkReview(dir, 'survey').ok, true);
});

test('in a git repository, ignored and untracked-ignored files need no inventory row', { skip: spawnSync('git', ['--version']).status !== 0 && 'git not installed' }, () => {
  const dir = survey();
  write(dir, '.gitignore', '.vs/\ndesktop.ini\n');
  write(dir, '.vs/settings.json', '{}');
  write(dir, 'desktop.ini', 'x');
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
  const files = sourceFiles(dir);
  assert.ok(!files.some((f) => f.startsWith('.vs/') || f === 'desktop.ini'), files.join());
  assert.ok(files.includes('.gitignore'));
  assert.ok(files.includes('src/billing/invoice.php'));
});

test('capability names whose change name ends like a rerun are refused', () => {
  const dir = survey();
  write(dir, `${SURVEY}/capabilities.md`, '### billing\n1. `billing/v1`\n');
  assert.match(checkReview(dir, 'survey').problems.join(), /ends like a rerun suffix/);
});

test('an untouched reason template is no reason; amendments accept only confirmed', () => {
  const dir = tempDir();
  const A = 'openspec/changes/amend-calc';
  write(dir, `${A}/.openspec.yaml`, 'schema: spec-relay-amend\n');
  write(dir, `${A}/reason.md`, fs.readFileSync(path.join(import.meta.dirname, '../openspec-schemas/spec-relay-amend/templates/reason.md'), 'utf8'));
  write(dir, `${A}/specs/calc/spec.md`, '## MODIFIED Requirements\n\n### Requirement: Add two numbers\nThe system SHALL truncate.\n');
  write(dir, `${A}/crosscheck.md`, '| Item | Verdict | Evidence |\n|---|---|---|\n| R1 Add two numbers | question Q1 | x |\n');
  write(dir, `${A}/review.md`, 'Reviewer: Uma\n- [x] R1 Add two numbers\n');
  const problems = checkReview(dir, 'amend-calc').problems.join();
  assert.match(problems, /reason.md gives no reason/);
  assert.match(problems, /is "question q1"; resolve it \(fix and check again\)/);
});

test('port-done needs the hash of its own capability', () => {
  const dir = tempDir();
  write(dir, 'openspec/specs/calc/other/spec.md', SPEC);
  write(dir, 'openspec/changes/port-calc-add/tasks.md', '- [x] 1.1 a\n');
  write(dir, 'openspec/changes/port-calc-add/proposal.md', `- \`calc/other\` sha256:${baselineHash(dir, 'calc/other')}\n`);
  assert.match(checkPortDone(dir, 'port-calc-add').problems.join(), /no baseline hash for this change's own capability/);
});

test('guard hashes review.md of active changes, baseline specs and the config, not artifacts or archives', async () => {
  const { guardHash } = await import('../scripts/gate.mjs');
  const dir = tempDir();
  write(dir, 'openspec/config.yaml', 'x\n');
  write(dir, 'openspec/specs/a/b/spec.md', '## Purpose\n');
  write(dir, 'openspec/changes/extract-a/review.md', '- [ ] R1 a\n');
  write(dir, 'openspec/changes/extract-a/spec.md', 'draft\n');
  write(dir, 'openspec/changes/archive/2026-01-01-x/review.md', '- [x] old\n');
  write(dir, 'x.php', PHP);
  const before = guardHash(dir);
  assert.equal(before.files, 4, 'review.md, the spec, the config and the source file x.php');
  write(dir, 'openspec/changes/extract-a/spec.md', 'draft 2\n');
  write(dir, 'openspec/changes/archive/2026-01-01-x/review.md', 'changed\n');
  assert.equal(guardHash(dir).sha256, before.sha256, 'artifacts and archives may change');
  write(dir, 'openspec/changes/extract-a/review.md', '- [x] R1 a\n');
  assert.notEqual(guardHash(dir).sha256, before.sha256, 'a tick changes the hash');
  // The finish change's results and leftovers are guarded; its handover is the analyst's.
  write(dir, 'openspec/changes/finish/checks.md', 'pass\n');
  write(dir, 'openspec/changes/finish/leftovers.md', 'L1\n');
  write(dir, 'openspec/changes/finish/handover.md', 'v\n');
  assert.equal(guardHash(dir).files, 6);
});

test('guard --compare counts a review.md the person changed in the canvas as theirs', async () => {
  const { guardSave, guardCompare, nextSteps } = await import('../scripts/gate.mjs');
  const { writeReview, sha256 } = await import('../scripts/review-edit.mjs');
  const dir = tempDir();
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root: src\n');
  write(dir, 'openspec/changes/extract-a/review.md', '- [ ] R1 a\n- [ ] Q1 b\n');
  write(dir, 'openspec/changes/extract-b/review.md', '- [ ] R1 a\n');
  guardSave(dir, 'wave-1');
  const file = (name) => fs.readFileSync(path.join(dir, `openspec/changes/${name}/review.md`));
  assert.equal(writeReview(dir, 'extract-a', { action: 'tick', id: 'R1', hash: sha256(file('extract-a')) }).ok, true);
  assert.equal(writeReview(dir, 'extract-a', { action: 'decision', id: 'Q1', value: 'keep', hash: sha256(file('extract-a')) }).ok, true);
  const result = guardCompare(dir, 'wave-1');
  assert.deepEqual(result, { ok: true, changed: [], added: [], removed: [], canvas: ['openspec/changes/extract-a/review.md'] }, 'two canvas edits in a row are the person\'s');
  assert.match(nextSteps('guard', result).agent.join(), /changed openspec\/changes\/extract-a\/review\.md in the canvas/);
  // A subagent's edit after the canvas's (or before it) breaks the chain.
  write(dir, 'openspec/changes/extract-a/review.md', `${file('extract-a')}- [x] R2 sneaked\n`);
  write(dir, 'openspec/changes/extract-b/review.md', '- [x] R1 a\n');
  assert.deepEqual(guardCompare(dir, 'wave-1').changed, ['openspec/changes/extract-a/review.md', 'openspec/changes/extract-b/review.md']);
  // Edits logged before the snapshot never vouch for a change after it: the person
  // ticks R1 in the canvas, the orchestrator unticks it, a new wave starts and a
  // subagent ticks it to the very same bytes.
  write(dir, 'openspec/changes/extract-b/review.md', '- [ ] R1 a\n');
  const open = file('extract-b');
  assert.equal(writeReview(dir, 'extract-b', { action: 'tick', id: 'R1', hash: sha256(open) }).ok, true);
  const ticked = file('extract-b');
  write(dir, 'openspec/changes/extract-b/review.md', open.toString());
  guardSave(dir, 'wave-2');
  write(dir, 'openspec/changes/extract-b/review.md', ticked.toString());
  assert.deepEqual(guardCompare(dir, 'wave-2').changed, ['openspec/changes/extract-b/review.md']);
  // Within the wave too: the person ticks and unticks, then a subagent ticks.
  write(dir, 'openspec/changes/extract-b/review.md', open.toString());
  guardSave(dir, 'wave-3');
  writeReview(dir, 'extract-b', { action: 'tick', id: 'R1', hash: sha256(file('extract-b')) });
  writeReview(dir, 'extract-b', { action: 'untick', id: 'R1', hash: sha256(file('extract-b')) });
  write(dir, 'openspec/changes/extract-b/review.md', ticked.toString());
  assert.deepEqual(guardCompare(dir, 'wave-3').changed, ['openspec/changes/extract-b/review.md']);
  // A snapshot from before 0.18.0 has no mark (or an empty one): no canvas edit counts.
  write(dir, 'openspec/changes/extract-b/review.md', open.toString());
  guardSave(dir, 'wave-4');
  fs.writeFileSync(path.join(dir, 'openspec/spec-relay/work/guard/wave-4.canvas-log'), '\n');
  writeReview(dir, 'extract-b', { action: 'tick', id: 'R1', hash: sha256(file('extract-b')) });
  assert.deepEqual(guardCompare(dir, 'wave-4').changed, ['openspec/changes/extract-b/review.md']);
});

test('guard --save and --compare list only the protected files that changed', async () => {
  const { guardSave, guardCompare } = await import('../scripts/gate.mjs');
  const dir = tempDir();
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root: src\n  Target root: new\n');
  write(dir, 'openspec/spec-relay/plan.md', '## Capabilities\n');
  write(dir, 'openspec/spec-relay/lessons.md', '## Specs and screens\n');
  write(dir, 'openspec/changes/extract-a/review.md', '- [ ] R1 a\n');
  write(dir, 'openspec/changes/extract-a/questions.md', '- Q1 a\n');
  write(dir, 'openspec/changes/extract-a/specs/a/spec.md', 'draft\n');
  write(dir, 'src/a.php', PHP);
  write(dir, 'src/b.php', PHP);
  write(dir, 'new/A.java', 'class A {}\n');
  assert.deepEqual(guardSave(dir, 'wave-1'), { ok: true, snapshot: 'openspec/spec-relay/work/guard/wave-1.json', files: 7 });
  write(dir, 'openspec/changes/extract-a/specs/a/spec.md', 'draft 2\n');
  write(dir, 'new/A.java', 'class A { }\n');
  write(dir, 'openspec/spec-relay/work/extract-a/crosscheck-01.md', '| Item | Verdict | Evidence |\n');
  assert.deepEqual(guardCompare(dir, 'wave-1'), { ok: true, changed: [], added: [], removed: [] }, 'artifacts, the target and work files may change');
  write(dir, 'openspec/changes/extract-a/questions.md', '- Q1 b\n');
  write(dir, 'openspec/spec-relay/plan.md', '## Capabilities\n- x\n');
  write(dir, 'openspec/spec-relay/lessons.md', '## Specs and screens\n- x\n');
  write(dir, 'src/a.php', '<?php // fixed\n');
  write(dir, 'src/c.php', PHP);
  fs.rmSync(path.join(dir, 'src/b.php'));
  assert.deepEqual(guardCompare(dir, 'wave-1'), {
    ok: false,
    changed: ['openspec/changes/extract-a/questions.md', 'openspec/spec-relay/lessons.md', 'openspec/spec-relay/plan.md', 'src/a.php'],
    added: ['src/c.php'],
    removed: ['src/b.php'],
  });
  // A wrong name after a compaction: it points to the open wave, never to a new start.
  assert.match(guardCompare(dir, 'wave-2').problems.join(), /no snapshot .*wave-2\.json; the open wave is wave-1: use that name/);
  assert.doesNotMatch(guardCompare(dir, 'wave-2').problems.join(), /run wave\.mjs start/);
  // The lessons file appears with the first lesson; a subagent creating or deleting it shows too.
  fs.rmSync(path.join(dir, 'openspec/spec-relay/lessons.md'));
  guardSave(dir, 'wave-3');
  write(dir, 'openspec/spec-relay/lessons.md', '## Implementation\n- x\n');
  assert.deepEqual(guardCompare(dir, 'wave-3').added, ['openspec/spec-relay/lessons.md']);
  guardSave(dir, 'wave-4');
  fs.rmSync(path.join(dir, 'openspec/spec-relay/lessons.md'));
  assert.deepEqual(guardCompare(dir, 'wave-4').removed, ['openspec/spec-relay/lessons.md']);
  assert.equal(guardSave(dir, '../x').ok, false);
  assert.equal(quiet(() => main(['guard', '--compare', '', '--root', dir])), 1, 'an empty name never falls back to the plain hash');
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root: missing\n');
  assert.match(guardSave(dir, 'wave-3').warnings.join(), /source files are not guarded/);
});

test('an extract or amend review needs the archived survey, a listed capability and the matching change name', () => {
  const none = repo(GOOD);
  fs.rmSync(path.join(none, 'openspec/changes/archive'), { recursive: true });
  assert.match(checkReview(none, 'extract-calc').problems.join(), /no archived survey change: extract changes need the reviewed capability list/);

  const unlisted = surveyed(repo(GOOD), ['billing/invoice']);
  assert.match(checkReview(unlisted, 'extract-calc').problems.join(), /capability calc is not in the archived survey's capabilities.md or in openspec\/spec-relay\/plan.md/);
  // A capability added to the plan after the survey counts.
  write(unlisted, 'openspec/spec-relay/plan.md', '# Plan\n\n## Capabilities\n\n1. `billing/invoice`\n2. `calc` added later\n   - `src/calc.php`\n');
  assert.deepEqual(checkReview(unlisted, 'extract-calc'), { ok: true, problems: [] });

  const renamed = repo(GOOD);
  fs.renameSync(path.join(renamed, CHANGE), path.join(renamed, 'openspec/changes/extract-other'));
  assert.match(checkReview(renamed, 'extract-other').problems.join(), /change extract-other holds the spec of calc; a extract change of calc is named extract-calc/);
  // A rerun suffix is the same change.
  const rerun = repo(GOOD);
  fs.renameSync(path.join(rerun, CHANGE), path.join(rerun, 'openspec/changes/extract-calc-v2'));
  assert.deepEqual(checkReview(rerun, 'extract-calc-v2'), { ok: true, problems: [] });

  const amend = surveyed(tempDir());
  const A = 'openspec/changes/amend-calc';
  write(amend, `${A}/.openspec.yaml`, 'schema: spec-relay-amend\n');
  write(amend, `${A}/reason.md`, '# Reason\n\nTruncates (src/calc.php:3).\n');
  write(amend, `${A}/specs/calc/spec.md`, '## MODIFIED Requirements\n\n### Requirement: Add two numbers\nThe system SHALL truncate.\n');
  write(amend, `${A}/crosscheck.md`, '| Item | Verdict | Evidence |\n|---|---|---|\n| R1 Add two numbers | confirmed | x |\n');
  write(amend, `${A}/review.md`, 'Reviewer: Uma\n- [x] R1 Add two numbers\n');
  write(amend, `${A}/trace.md`, '| Requirement | Source | Existing tests |\n|---|---|---|\n| Add two numbers | src/calc.php:add:3 | none |\n');
  write(amend, 'src/calc.php', PHP);
  assert.match(checkReview(amend, 'amend-calc').problems.join(), /no baseline spec at openspec\/specs\/calc\/spec.md to amend/);
  write(amend, 'openspec/specs/calc/spec.md', SPEC);
  assert.deepEqual(checkReview(amend, 'amend-calc'), { ok: true, problems: [] });
});

test('next separates what the person decides from what the agent fixes, in the person\'s language', () => {
  const dir = repo('Reviewer: <name>\n- [ ] **R1** Add two numbers\n- [x] R2 Reject text\n- [x] S0 This capability has no screens\n- [ ] Q1 Overflow: decision:\n');
  const result = checkReview(dir, 'extract-calc');
  const ja = nextSteps('review', result, 'ja');
  assert.deepEqual(ja.person, [
    'レビューで未承認の項目が 2 件あります（R1, Q1）。チャットで承認を伝えるか、review.md で自分でチェックしてください。',
    'review.md に承認者の名前（Reviewer:）がありません。記録する名前を教えてください。',
    '判断がまだの質問があります（Q1）。新しいシステムでどうするかを決めてください（各質問に AI の推奨と理由があります）。',
  ]);
  assert.deepEqual(ja.agent, []);
  write(dir, `${CHANGE}/crosscheck.md`, '| Item | Verdict | Evidence |\n|---|---|---|\n| R1 Add two numbers | mismatch | x |\n| R2 Reject text | confirmed | x |\n');
  assert.match(nextSteps('review', checkReview(dir, 'extract-calc'), 'en').agent.join(), /crosscheck of requirement "Add two numbers" is "mismatch"/);
  assert.match(nextSteps('review', checkReview(repo(GOOD), 'extract-calc'), 'en').person.join(), /may be archived/);
  assert.deepEqual(nextSteps('port-ready', { ok: false, problems: ['extract change extract-calc is still active; finish its review and archive it first', 'no archived survey change: x'] }, 'ja'),
    { person: ['extract-calc のレビューがまだ終わっていません。先にそのレビューを終えてください。', '調査（コンテキストの地図と capability の一覧）がまだレビュー・archive されていません。AI が用意するので、そのレビューをお願いします。この工程はそれを待ちます。'], agent: [] });
  // A project from kit 0.1.0 with an extract change in flight and no survey: the survey review is the person's.
  const old = repo(GOOD);
  fs.rmSync(path.join(old, 'openspec/changes/archive'), { recursive: true });
  assert.match(nextSteps('review', checkReview(old, 'extract-calc'), 'en').person.join(), /The survey .* is not reviewed and archived yet/);
  assert.match(nextSteps('guard', { ok: false, changed: ['src/a.php'], added: [], removed: [] }, 'ja').person[0], /割り当て外のファイルが変わりました（src\/a.php）/);

  write(dir, 'openspec/config.yaml', '# spec-relay: managed\ncontext: |\n  Artifact language: 日本語\n');
  assert.equal(language(dir), 'ja');
  assert.equal(language(dir, 'en'), 'en');
  const log = console.log;
  let out = '';
  console.log = (s) => { out += s; };
  try { assert.equal(main(['review', '--change', 'extract-calc', '--root', dir]), 1); } finally { console.log = log; }
  assert.match(JSON.parse(out).next.person[0], /^レビューで未承認の項目が/);
});

test('plan capabilities come from the capability list only, and no capability may end like a rerun', () => {
  const dir = surveyed(repo(GOOD), ['billing/invoice']);
  write(dir, 'openspec/spec-relay/plan.md', '# Plan\n\n## Capabilities\n\n1. `billing/invoice`\n\n## Follow-up\n\n- `calc`: fix rounding\n');
  assert.match(checkReview(dir, 'extract-calc').problems.join(), /capability calc is not in the archived survey/);
  const v = surveyed(tempDir(), ['billing/api-v2']);
  write(v, 'openspec/changes/extract-billing-api-v2/specs/billing/api-v2/spec.md', SPEC);
  write(v, 'openspec/changes/extract-billing-api-v2/review.md', GOOD);
  assert.match(checkReview(v, 'extract-billing-api-v2').problems.join(), /capability billing\/api-v2 ends like a rerun suffix/);
});

const DB = 'openspec/spec-relay/db';
const WITH_DATABASE = (hash) => `# Databases

## Databases
| Database | Product and version | Connection setting | Definitions |
|---|---|---|---|
| sales | SQL Server 2012 | Web.config Sales | \`${DB}/sales/\` |
| legacy | Access 97 | odbc Legacy | none |

## Logic in the database
| Kind | Count | Contexts | Notes |
|---|---|---|---|
| procedure | 12 | billing | |
| trigger | 3 | billing, platform | trg_Audit writes platform's log |

## Missing definitions
- legacy: the file is lost; its queries are read from the code.

## Snapshot
sha256: ${hash}
`;
const DB_REVIEW = 'Reviewer: Uma\n\n- [x] K1 platform\n- [x] K2 billing\n- [x] M1 map\n- [x] M2 owners\n- [x] M3 glossary\n- [x] M4 capabilities\n- [x] M5 carry\n- [x] C1 coverage\n- [x] D1 sales: definitions and the logic in it\n- [x] D2 legacy: definitions\n- [x] D90 missing\n';
const DB_INVENTORY = '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | | library |\n| openspec/spec-relay/db/sales/ | billing | port | trg_Audit goes to platform |\n';

const DB_CAPABILITIES = '# Capabilities\n\n### platform\n1. `platform/db` DB\n   - `src/common/db.php`\n\n### billing\n1. `billing/invoice` 請求書\n   - `src/billing/`\n   - `openspec/spec-relay/db/sales/`\n';
function databaseSurvey() {
  const dir = survey({ inventory: DB_INVENTORY, review: DB_REVIEW, capabilities: DB_CAPABILITIES });
  write(dir, `${DB}/sales/dbo/Procedures/usp_Close.sql`, 'CREATE PROCEDURE usp_Close AS SELECT 1\r\nGO\r\n');
  write(dir, `${DB}/sales/dbo/Triggers/trg_Audit.sql`, '\uFEFFCREATE TRIGGER trg_Audit ON Orders AFTER UPDATE AS INSERT INTO Log VALUES (1)\n');
  write(dir, `${DB}/sales/desktop.ini`, '[x]');
  write(dir, `${SURVEY}/database.md`, WITH_DATABASE(databaseHash(dir)));
  return dir;
}

test('the survey counts exported database definitions as source files and checks database.md', () => {
  const dir = databaseSurvey();
  assert.deepEqual(sourceFiles(dir).filter((f) => f.startsWith(DB)), [`${DB}/sales/dbo/Procedures/usp_Close.sql`, `${DB}/sales/dbo/Triggers/trg_Audit.sql`]);
  assert.deepEqual(checkReview(dir, 'survey'), { ok: true, problems: [] });

  // Every definition file needs an inventory row, like the code.
  write(dir, `${SURVEY}/inventory.md`, DB_INVENTORY.replace(/\| openspec[^\n]*\n/, ''));
  assert.match(checkReview(dir, 'survey').problems.join('\n'), /source file not in the inventory: openspec\/spec-relay\/db\/sales\/dbo\/Procedures\/usp_Close.sql/);
  write(dir, `${SURVEY}/inventory.md`, DB_INVENTORY);

  // A review item per database, real paths, known kinds, a reason for missing definitions.
  write(dir, `${SURVEY}/review.md`, DB_REVIEW.replace(/- \[x\] D2[^\n]*\n/, ''));
  assert.deepEqual(checkReview(dir, 'survey').problems, ['database has no review item: legacy (D<n> legacy)']);
  write(dir, `${SURVEY}/review.md`, DB_REVIEW);
  const text = fs.readFileSync(path.join(dir, `${SURVEY}/database.md`), 'utf8');
  write(dir, `${SURVEY}/database.md`, text.replace(`\`${DB}/sales/\``, '`db/sales.sql`').replace('| trigger |', '| triggers |').replace(/- legacy:[^\n]*/, 'None'));
  assert.deepEqual(checkReview(dir, 'survey').problems, [
    'database sales: the definitions path db/sales.sql does not exist in the repository',
    'database legacy has no definitions; say under ## Missing definitions what is missing and why',
    'database.md: unknown kind "triggers" under ## Logic in the database (use view, procedure, function, trigger, constraint, sequence, job, other)',
  ]);
  write(dir, `${SURVEY}/database.md`, text);

  // The recorded hash follows the files; line endings do not count.
  write(dir, `${DB}/sales/dbo/Procedures/usp_Close.sql`, 'CREATE PROCEDURE usp_Close AS SELECT 1\nGO\n');
  assert.equal(checkReview(dir, 'survey').ok, true);
  write(dir, `${DB}/sales/dbo/Procedures/usp_Close.sql`, 'CREATE PROCEDURE usp_Close AS SELECT 2\nGO\n');
  assert.match(checkReview(dir, 'survey').problems.join(), /differ from the hash database.md records/);
  write(dir, `${SURVEY}/database.md`, text.replace(/sha256: \w+/, 'sha256: none'));
  assert.match(checkReview(dir, 'survey').problems.join(), /records no snapshot hash/);
});

test('database.md says None only when no definitions were exported', () => {
  const dir = survey({ database: '# Databases\n\n## Databases\n<!-- none yet -->\n' });
  assert.match(checkReview(dir, 'survey').problems.join(), /lists no database in the ## Databases table/);
  write(dir, `${SURVEY}/database.md`, NO_DATABASE);
  assert.equal(checkReview(dir, 'survey').ok, true);
  write(dir, `${DB}/x/schema.sql`, 'CREATE TABLE t (a int);\n');
  write(dir, `${SURVEY}/capabilities.md`, DB_CAPABILITIES.replace('db/sales/', 'db/x/'));
  write(dir, `${SURVEY}/inventory.md`, '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| vendor/ | excluded | | library |\n| openspec/spec-relay/db/ | billing | port | |\n');
  assert.deepEqual(checkReview(dir, 'survey').problems, [`database.md says the system uses no database, but ${DB}/ holds 1 file`]);
  fs.rmSync(path.join(dir, `${SURVEY}/database.md`));
  assert.match(checkReview(dir, 'survey').problems.join(), /database.md is missing/);
});

test('UTF-16 definitions are the person\'s to convert, and db-hash reports them', () => {
  const dir = databaseSurvey();
  fs.writeFileSync(path.join(dir, `${DB}/sales/dbo/Procedures/usp_Close.sql`), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('CREATE', 'utf16le')]));
  write(dir, `${SURVEY}/database.md`, WITH_DATABASE(databaseHash(dir)));
  const result = checkReview(dir, 'survey');
  assert.deepEqual(result.problems, [`database definition is UTF-16: ${DB}/sales/dbo/Procedures/usp_Close.sql`]);
  const next = nextSteps('review', result, 'ja');
  assert.match(next.person.join(), /UTF-16 で保存されています（openspec\/spec-relay\/db\/sales\/dbo\/Procedures\/usp_Close.sql）/);
  assert.deepEqual(next.agent, []);
  let out = '';
  const log = console.log; console.log = (s) => { out += s; };
  try { assert.equal(main(['db-hash', '--root', dir]), 1); } finally { console.log = log; }
  const printed = JSON.parse(out);
  assert.equal(printed.files, 2);
  assert.equal(printed.sha256, databaseHash(dir));
  assert.match(printed.next.person.join(), /UTF-16/);
});

test('the target design decides the handling of every kind of database logic', () => {
  const dir = databaseSurvey();
  fs.mkdirSync(path.join(dir, 'openspec/changes/archive'));
  fs.renameSync(path.join(dir, SURVEY), path.join(dir, 'openspec/changes/archive/2026-11-01-survey'));
  const T = 'openspec/changes/target-design';
  const REVIEW = 'Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform\n- [x] E2 billing\n' + UI_BOXES + '- [x] D0 schema policy\n- [x] D1 procedure: keep\n- [x] D2 trigger: keep\n- [x] D90 exceptions\n- [x] D91 mapping\n- [x] D92 schema changes and test database\n';
  const DATA = '# Data\n\n## Schema policy\nkeep; old and new side by side\n\n## Database logic\n| Kind | Handling | Reason |\n|---|---|---|\n| procedure | keep | |\n| trigger | keep (acts on every writer) | |\n\n## Exceptions\nNone\n\n## Data access mapping\n| Topic | Source behavior | Target rule |\n|---|---|---|\n| Trailing spaces | ignored | rtrim |\n\n## Schema changes\nddl-auto=validate\n\n## Test database\nLocalDB\n';
  write(dir, `${T}/.openspec.yaml`, 'schema: spec-relay-target\n');
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n| billing | ts/billing |\n');
  write(dir, `${T}/conventions.md`, '# Conventions\n\n## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm test` |\n| Boundary check | `npm run boundary` |\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | no | no | no |\n');
  write(dir, `${T}/review.md`, REVIEW);
  write(dir, `${T}/data.md`, DATA);
  write(dir, `${T}/ui.md`, UI);
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] });
  write(dir, `${T}/data.md`, DATA.replace('| trigger | keep (acts on every writer) | |\n', '| procedure | rewrite | |\n').replace(/## Test database\nLocalDB\n/, '## Test database\nTBD\n').replace('| ignored | rtrim |', '| ignored | |'));
  write(dir, `${T}/review.md`, REVIEW.replace(/- \[x\] D2[^\n]*\n/, '').replace(/- \[x\] D91[^\n]*\n/, ''));
  assert.deepEqual(checkReview(dir, 'target-design').problems, [
    'data.md has no "## Test database" section, or it is empty (keep the template\'s English headings)',
    'data.md: the data access mapping of "Trailing spaces" has no target rule (write "same" when nothing differs)',
    'review.md has no D91 item for the data access mapping',
    'data.md: the handling of procedure is "rewrite"; write keep or move, and list objects handled the other way under ## Exceptions',
    'data.md has no row for trigger under ## Database logic (the survey\'s database.md lists it)',
    'the handling of trigger has no review item (D<n> trigger: <handling>)',
  ]);
  // The review item says what the person approved: it must match data.md.
  write(dir, `${T}/data.md`, DATA);
  write(dir, `${T}/review.md`, REVIEW.replace('D2 trigger: keep', 'D2 trigger: move'));
  assert.deepEqual(checkReview(dir, 'target-design').problems, ['the review item of trigger says "move", but data.md says "keep acts on every writer"']);
  write(dir, `${T}/review.md`, REVIEW.replace('D2 trigger: keep', 'D2 trigger audit: keep'));
  assert.match(checkReview(dir, 'target-design').problems.join(), /the handling of trigger has no review item/);
  // Jobs take keep or move like the rest.
  write(dir, `${T}/data.md`, DATA.replace('| trigger |', '| job | move | batch capability |\n| trigger |'));
  write(dir, `${T}/review.md`, `${REVIEW}- [x] D3 job: move\n`);
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] });
});

test('definitions that change after the survey stop extract reviews and ports until the survey is redone', () => {
  const dir = repo(GOOD);
  write(dir, 'openspec/changes/archive/2026-11-01-survey/database.md', NO_DATABASE);
  assert.equal(checkReview(dir, 'extract-calc').ok, true);
  write(dir, `${DB}/sales/t.sql`, 'CREATE TABLE t (a int);\n');
  const result = checkReview(dir, 'extract-calc');
  assert.deepEqual(result.problems, [`database definitions changed after the survey: ${DB}/ no longer matches the hash in the archived survey's database.md (none recorded, ${databaseHash(dir).slice(0, 12)} now)`]);
  const next = nextSteps('review', result, 'ja');
  assert.match(next.person.join(), /調査をやり直し（survey-v2）/);
  assert.deepEqual(next.agent, []);
  assert.match(checkPortReady(dir, 'calc').problems.join(), /database definitions changed after the survey/);
  // A survey from kit 0.9.0 or earlier has no database.md: nothing to compare.
  fs.rmSync(path.join(dir, 'openspec/changes/archive/2026-11-01-survey/database.md'));
  assert.equal(checkReview(dir, 'extract-calc').ok, true);
});

test('the definitions hash ignores line endings, BOM and case of paths, but sees every byte', () => {
  const dir = tempDir();
  const sjis = (b) => Buffer.from([0x43, 0x52, 0x0d, 0x0a, 0x94, b, 0x0d, 0x0a]);
  fs.mkdirSync(path.join(dir, `${DB}/s`), { recursive: true });
  fs.writeFileSync(path.join(dir, `${DB}/s/a.sql`), sjis(0x84));
  const first = databaseHash(dir);
  fs.writeFileSync(path.join(dir, `${DB}/s/a.sql`), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from([0x43, 0x52, 0x0a, 0x94, 0x84, 0x0d])]));
  assert.equal(databaseHash(dir), first, 'BOM, CRLF, LF and CR');
  fs.writeFileSync(path.join(dir, `${DB}/s/a.sql`), sjis(0x85));
  assert.notEqual(databaseHash(dir), first, 'a changed Shift_JIS byte');
  fs.writeFileSync(path.join(dir, `${DB}/s/a.sql`), sjis(0x84));
  fs.renameSync(path.join(dir, `${DB}/s/a.sql`), path.join(dir, `${DB}/s/A.sql`));
  assert.equal(databaseHash(dir), first, 'a rename that only changes case');
  fs.rmSync(path.join(dir, DB), { recursive: true });
  assert.equal(databaseHash(dir), null);
});

test('db-hash prints the hash and the file count', () => {
  const dir = tempDir();
  write(dir, `${DB}/s/a.sql`, 'CREATE TABLE t (a int);\n');
  let out = '';
  const log = console.log; console.log = (s) => { out += s; };
  try { assert.equal(main(['db-hash', '--root', dir]), 0); } finally { console.log = log; }
  assert.deepEqual(JSON.parse(out), { ok: true, sha256: databaseHash(dir), files: 1 });
});

test('a definitions cell may say `none`, and git-ignored files are not definitions', { skip: spawnSync('git', ['--version']).status !== 0 && 'git not installed' }, () => {
  const dir = databaseSurvey();
  const text = fs.readFileSync(path.join(dir, `${SURVEY}/database.md`), 'utf8');
  write(dir, `${SURVEY}/database.md`, text.replace('| odbc Legacy | none |', '| odbc Legacy | `none` |'));
  assert.deepEqual(checkReview(dir, 'survey'), { ok: true, problems: [] });
  const before = databaseHash(dir);
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  write(dir, '.gitignore', 'scratch/\n');
  write(dir, `${DB}/sales/scratch/notes.sql`, 'x');
  assert.equal(databaseHash(dir), before);
  assert.ok(!sourceFiles(dir).some((f) => f.includes('scratch')));
});

test('port-done also stops when the definitions changed after the survey', () => {
  const dir = surveyed(tempDir());
  write(dir, 'openspec/changes/archive/2026-11-01-survey/database.md', NO_DATABASE);
  write(dir, 'openspec/specs/calc/spec.md', SPEC);
  const P = 'openspec/changes/port-calc';
  write(dir, `${P}/proposal.md`, `## Baseline\n- \`calc\` sha256:${baselineHash(dir, 'calc')}\n`);
  write(dir, `${P}/tasks.md`, '- [x] 1.1 a\n');
  // Only the database part of port-done: the port's other evidence is tested in port.test.mjs.
  assert.deepEqual(checkPortDone(dir, 'port-calc').problems.filter((p) => /database/.test(p)), []);
  write(dir, `${DB}/x/t.sql`, 'CREATE TABLE t (a int);\n');
  assert.match(checkPortDone(dir, 'port-calc').problems.join(), /database definitions changed after the survey/);
  assert.match(nextSteps('port-done', checkPortDone(dir, 'port-calc'), 'en').person.join(), /survey is run again \(survey-v2\)/);
});

test('inventory handling is port or carry, never carry for excluded', () => {
  const ok = survey({ inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | carry | |\n| vendor/ | excluded | | library |\n' });
  assert.deepEqual(checkReview(ok, 'survey'), { ok: true, problems: [] });
  const bad = survey({ inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | copy | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | carry | library |\n' });
  const problems = checkReview(bad, 'survey').problems.join('\n');
  assert.match(problems, /inventory row "src\/" has the handling "copy"; use port or carry/);
  assert.match(problems, /inventory row "vendor\/" is excluded and carry at once/);
  // A column order other than the template's is read by its header.
  const moved = survey({ inventory: '| Context | Path | Notes | Handling |\n|---|---|---|---|\n| billing | src/ | | carry |\n| platform | src/common/db.php | | |\n| excluded | vendor/ | library | |\n' });
  assert.deepEqual(checkReview(moved, 'survey'), { ok: true, problems: [] });
  assert.deepEqual(inventoryRowFor(inventoryRows('| Path | Context | Handling |\n|---|---|---|\n| src/ | billing | carry |\n| src/a/ | billing | port |\n| src/a/x.css | billing | carry |\n'), 'src/a/y.css').handling, 'port');
});

test('the target-design gate needs ui.md: a row and a valid policy per context, a place for each carry row', () => {
  const dir = survey({ inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | carry | |\n| vendor/ | excluded | | library |\n' });
  fs.mkdirSync(path.join(dir, 'openspec/changes/archive'));
  fs.renameSync(path.join(dir, SURVEY), path.join(dir, 'openspec/changes/archive/2026-11-01-survey'));
  const T = 'openspec/changes/target-design';
  write(dir, `${T}/.openspec.yaml`, 'schema: spec-relay-target\n');
  write(dir, `${T}/data.md`, '# Data\n\n## Schema policy\nNone\n');
  write(dir, `${T}/review.md`, `Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform\n- [x] E2 billing\n${UI_BOXES}`);
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n| billing | ts/billing |\n');
  write(dir, `${T}/conventions.md`, '# Conventions\n\n## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm test` |\n| Boundary check | `npm run boundary` |\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | no | no | no |\n');
  assert.match(checkReview(dir, 'target-design').problems.join(), /ui\.md is missing/);
  write(dir, `${T}/ui.md`, UI.replace('| billing | all | WinForms | React | layout | |\n| billing | printed reports | Crystal Reports | PDF | same | |\n', '').replace('| same |', '| pixel |'));
  const problems = checkReview(dir, 'target-design').problems;
  assert.ok(problems.includes('ui.md has no screens row for context billing'), problems.join('\n'));
  assert.ok(problems.includes('ui.md gives context platform the policy "pixel"; use same, layout, new or none'), problems.join('\n'));
  assert.ok(problems.includes('ui.md has no "## Carried files" row for the inventory\'s carry row "src/common/db.php"'), problems.join('\n'));
  write(dir, `${T}/ui.md`, UI.replace('## Carried files\nNone\n', '## Carried files\n| Source | Target |\n|---|---|\n| `src/common/db.php` | ts/static/ |\n'));
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] });
  write(dir, `${T}/ui.md`, '# UI\n\n## Screens\n| Context | Screens |\n|---|---|\n| platform | all |\n| billing | all |\n\n## Carried files\n| Source | Target |\n|---|---|\n| src/common/db.php | ts/ |\n');
  assert.match(checkReview(dir, 'target-design').problems.join(), /no Policy column/);
});

test('port-done compares carried files with their source, placed where ui.md says', () => {
  const dir = tempDir();
  // Only the carried-file part of port-done: the port's other evidence (verify
  // run, tags, crosscheck) is tested in port.test.mjs.
  const carried = () => checkPortDone(dir, 'port-calc').problems.filter((p) => /carr(y|ied)/i.test(p));
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root (read-only; only openspec/ and the target root may change): .\n  Target root (new implementation): web\n');
  write(dir, 'openspec/changes/archive/2026-11-01-survey/inventory.md', '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| public/css/ | platform | carry | |\n| public/css/print.css | platform | port | |\n| public/logo.png | platform | carry | |\n| public/app.js | platform | port | |\n');
  write(dir, 'openspec/changes/archive/2026-11-02-target-design/ui.md', '## Carried files\n| Source | Target |\n|---|---|\n| public/css/ | web/static/css/ |\n| public/logo.png | web/static/ |\n');
  write(dir, 'public/css/site.css', 'body{color:red}\n');
  write(dir, 'public/css/sub/grid.css', 'td{}\n');
  write(dir, 'public/css/print.css', '@media print{}\n');
  fs.writeFileSync(path.join(dir, 'public/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 13, 10]));
  write(dir, 'public/app.js', 'x()\n');
  write(dir, 'openspec/specs/calc/spec.md', SPEC);
  write(dir, 'openspec/changes/port-calc/tasks.md', '- [x] 1.1 copy\n');
  write(dir, 'openspec/changes/port-calc/proposal.md', `## Baseline\n- \`calc\` sha256:${baselineHash(dir, 'calc')}\n`);
  const design = (rows, heading = '## Carried files') => write(dir, 'openspec/changes/port-calc/design.md', `## Screens\nNone\n\n${heading}\n<!--\n## not a heading\n-->\n| Source | Target |\n|---|---|\n${rows}\n## Decisions\n- print.css is ported\n`);
  design('| public/css/ | web/static/css/ |\n| `public/logo.png` | web/static/ |\n');
  let problems = carried().join('\n');
  assert.match(problems, /carried file public\/css\/site.css is missing at web\/static\/css\/site.css/);
  assert.match(problems, /carried file public\/css\/sub\/grid.css is missing at web\/static\/css\/sub\/grid.css/);
  assert.doesNotMatch(problems, /print\.css/, 'a more specific port row wins over the carry folder');
  assert.match(problems, /carried file public\/logo.png is missing at web\/static\/logo.png/);
  write(dir, 'web/static/css/site.css', 'body{color:red}\r\n');
  write(dir, 'web/static/css/sub/grid.css', 'td{}\n');
  fs.writeFileSync(path.join(dir, 'web/static/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 10]));
  problems = carried();
  assert.deepEqual(problems, ['carried file web/static/logo.png differs from public/logo.png; a carried file is copied unchanged (port it instead if it needs an edit)'], 'CRLF counts as the same text; a binary must match byte for byte');
  fs.writeFileSync(path.join(dir, 'web/static/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 13, 10]));
  assert.deepEqual(carried(), []);
  // A heading with a closing ## and a number still counts.
  design('| public/css/ | web/static/css/ |\n', '## 2. Carried files ##');
  assert.deepEqual(carried(), []);
  write(dir, 'web/static/css/site.css', 'body{color:blue}\n');
  assert.match(carried().join(), /web\/static\/css\/site.css differs from public\/css\/site.css/);
  design('| public/app.js | web/static/ |\n| public/css/ | ../elsewhere/ |\n| public/logo.png | static/ |\n| public/css/site.css | web/other/ |\n| public/css | web/static/css/ |\n| public/logo.png | openspec/x/ |\n| public/logo.png | web/static |\n');
  problems = carried().join('\n');
  assert.match(problems, /carried file public\/app.js is not a carry row in the inventory/);
  assert.match(problems, /leaves the repository/);
  assert.match(problems, /the target static\/ is outside the target root web/);
  assert.match(problems, /public\/css\/site.css goes to web\/other\/site.css, but ui.md places it at web\/static\/css\/site.css/);
  assert.match(problems, /"public\/css" is a folder; end it with \//);
  assert.match(problems, /the target openspec\/x\/ is inside openspec\/ or .git/);
  assert.match(problems, /public\/logo.png goes to web\/static, but ui.md places it at web\/static\/logo.png/);
  design('| None | |\n');
  assert.deepEqual(carried(), []);
  // Only the first table is read; "## 1) " numbering counts too.
  design('| public/logo.png | web/static/ |\n\n| Not copied | Why |\n|---|---|\n| public/css/print.css | ported |\n', '## 1) Carried files');
  assert.deepEqual(carried(), []);
  design('| . | web/ |\n');
  assert.match(carried().join(), /"\." is a folder; end it with \/|not a carry row/);
  // A target root written in another case still keeps the copies out of the source files.
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root (read-only; only openspec/ and the target root may change): .\n  Target root (new implementation): Web\n');
  design('| public/css/ | web/static/css/ |\n| public/logo.png | web/static/ |\n');
  write(dir, 'web/static/css/site.css', 'body{color:red}\n');
  assert.deepEqual(carried(), []);
  write(dir, 'openspec/config.yaml', 'context: |\n  Source root (read-only; only openspec/ and the target root may change): .\n  Target root (new implementation): web\n');
  // A renamed or missing section cannot skip the check while ui.md carries files.
  design('| public/css/ | web/static/css/ |\n', '## 引き継ぐファイル');
  assert.match(carried().join(), /design.md has no "## Carried files" section/);
  write(dir, 'openspec/changes/port-calc/design.md', '## Screens\nNone\n');
  assert.match(carried().join(), /design.md has no "## Carried files" section/);
});

test('the survey needs the Handling column; translated headers are read by name', () => {
  const old = survey({ inventory: '| Path | Context | Notes |\n|---|---|---|\n| src/ | billing | |\n| src/common/db.php | platform | |\n| vendor/ | excluded | library |\n' });
  assert.match(checkReview(old, 'survey').problems.join(), /without the Handling column/);
  const summary = survey({ inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | | library |\n\n| Context | Files |\n|---|---|\n| billing | 1 |\n' });
  assert.deepEqual(checkReview(summary, 'survey'), { ok: true, problems: [] }, 'a summary table without a Path column is not an inventory table');
  const ja = survey({ inventory: '| パス | コンテキスト | 扱い（port / carry） | メモ |\n|---|---|---|---|\n| src/ | billing | carry | |\n| src/common/db.php | platform | port | |\n| vendor/ | excluded | | library |\n' });
  assert.deepEqual(checkReview(ja, 'survey'), { ok: true, problems: [] });
  assert.equal(inventoryRows('| パス | コンテキスト | 扱い（port / carry） |\n|---|---|---|\n| src/ | billing | carry |\n')[0].handling, 'carry');
});

test('ui.md carried files must be carry rows placed inside the target root', () => {
  const dir = survey({ inventory: '| Path | Context | Handling | Notes |\n|---|---|---|---|\n| src/ | billing | port | |\n| src/common/ | platform | carry | |\n| vendor/ | excluded | | library |\n' });
  fs.mkdirSync(path.join(dir, 'openspec/changes/archive'));
  fs.renameSync(path.join(dir, SURVEY), path.join(dir, 'openspec/changes/archive/2026-11-01-survey'));
  const T = 'openspec/changes/target-design';
  write(dir, `${T}/.openspec.yaml`, 'schema: spec-relay-target\n');
  write(dir, `${T}/data.md`, '# Data\n\n## Schema policy\nNone\n');
  write(dir, `${T}/review.md`, `Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform\n- [x] E2 billing\n${UI_BOXES}`);
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n| billing | ts/billing |\n');
  write(dir, `${T}/conventions.md`, '# Conventions\n\n## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm test` |\n| Boundary check | `npm run boundary` |\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | no | no | no |\n');
  const ui = (carried) => write(dir, `${T}/ui.md`, UI.replace(/## Carried files\n[\s\S]*$/, `## Carried files\n| Source | Target |\n|---|---|\n${carried}`).replace('| Policy |', '| 方針 (same / layout / new / none) |'));
  ui('| src/common/ | ts/static |\n| src/billing/ | ts/static/ |\n');
  let problems = checkReview(dir, 'target-design').problems.join('\n');
  assert.match(problems, /the source src\/common\/ is a folder, so the target ts\/static must end in \//);
  assert.match(problems, /row "src\/billing\/" is not a carry row of the inventory/);
  ui('| src/common/ | openspec/static/ |\n');
  assert.match(checkReview(dir, 'target-design').problems.join(), /outside the target root ts|inside openspec/);
  ui('| src/common/ | |\n');
  assert.match(checkReview(dir, 'target-design').problems.join(), /has no target/);
  ui('| src/common/ | TS/static/ |\n');
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] }, 'the target root compares without case, as Windows does');
  write(dir, `${T}/ui.md`, UI.replace(/## Carried files\n[\s\S]*$/, ''));
  assert.match(checkReview(dir, 'target-design').problems.join(), /no "## Carried files" section, but the inventory marks files carry/);
});

test('database definitions are never carried, and section headings may be numbered', () => {
  const dir = databaseSurvey();
  write(dir, `${SURVEY}/inventory.md`, DB_INVENTORY.replace('| billing | port | trg_Audit', '| billing | carry | trg_Audit'));
  assert.match(checkReview(dir, 'survey').problems.join(), /carries database definitions; they are port/);
  write(dir, `${SURVEY}/inventory.md`, DB_INVENTORY);
  const text = fs.readFileSync(path.join(dir, `${SURVEY}/database.md`), 'utf8');
  write(dir, `${SURVEY}/database.md`, text.replace('## Databases', '## 1 Databases'));
  assert.deepEqual(checkReview(dir, 'survey'), { ok: true, problems: [] });
  write(dir, `${SURVEY}/database.md`, text.replace(/- legacy:[^\n]*/, '<!-- what could not be read -->'));
  assert.match(checkReview(dir, 'survey').problems.join(), /database legacy has no definitions; say under ## Missing definitions/);
});

test('a test database given as a fenced command block counts', () => {
  const dir = databaseSurvey();
  fs.mkdirSync(path.join(dir, 'openspec/changes/archive'));
  fs.renameSync(path.join(dir, SURVEY), path.join(dir, 'openspec/changes/archive/2026-11-01-survey'));
  const T = 'openspec/changes/target-design';
  write(dir, `${T}/.openspec.yaml`, 'schema: spec-relay-target\n');
  write(dir, `${T}/architecture.md`, '| Context | Module path |\n|---|---|\n| platform | ts/platform |\n| billing | ts/billing |\n');
  write(dir, `${T}/conventions.md`, '# Conventions\n\n## Commands\n| Purpose | Command |\n|---|---|\n| Test | `npm test` |\n| Boundary check | `npm run boundary` |\n');
  write(dir, `${T}/verification.md`, '| Context | A | B1 | B2 | C |\n|---|---|---|---|---|\n| platform | yes | no | no | no |\n| billing | yes | no | no | no |\n');
  write(dir, `${T}/ui.md`, UI);
  write(dir, `${T}/review.md`, 'Reviewer: Uma\n- [x] A1 platform\n- [x] A2 billing\n- [x] E1 platform\n- [x] E2 billing\n' + UI_BOXES + '- [x] D0 policy\n- [x] D1 procedure: keep\n- [x] D2 trigger: keep\n- [x] D90 e\n- [x] D91 m\n- [x] D92 s\n');
  write(dir, `${T}/data.md`, '# Data\n\n## Schema policy\nkeep\n\n## Database logic\n| Kind | Handling | Reason |\n|---|---|---|\n| procedure | keep | |\n| trigger | keep | |\n\n## Data access mapping\n| Topic | Source behavior | Target rule |\n|---|---|---|\n| Character set | cp932 | same |\n\n## Schema changes\nno migrations\n\n## Test database\n```powershell\nsqllocaldb create spec-relay\n```\n');
  assert.deepEqual(checkReview(dir, 'target-design'), { ok: true, problems: [] });
});

test('review notes: an unanswered fix stops the gate for the agent, a hold waits for the person', () => {
  const items = reviewRemarks('## 1\n- [ ] K1 a\n  - fix: merge\n  - fixed: merged\n  - fix: rename too\n- [x] K2 b\n  - hold: ask\n- [ ] M1 c\n  - hold: ask ops\n<!--\n- [ ] M2 d\n  - fix: in a comment\n-->\n```\n- [ ] M3 e\n  - fix: in a fence\n```\n- [ ] M4 f\nnot indented\n  - fix: not a note of M4\n');
  assert.deepEqual(items.map((i) => [i.id, i.openFix, i.remarks.map((r) => r.kind).join(',')]), [['K1', true, 'fix,fixed,fix'], ['K2', false, 'hold'], ['M1', false, 'hold'], ['M4', false, '']]);
  const result = { ok: false, problems: ['not ticked: K1 a', 'not ticked: M1 c', 'not ticked: M4 f', 'fix requested and not answered: K1 — rename too', 'on hold: M1 — ask ops'] };
  const next = nextSteps('review', result, 'ja');
  assert.match(next.person.join('\n'), /直してほしいと書いた項目が 1 件あります（K1）/);
  assert.match(next.person.join('\n'), /保留中の項目が 1 件あります（M1）/);
  assert.match(next.person.join('\n'), /未承認の項目が 1 件あります（M4）/, 'items with a note are not counted again as unticked');
  assert.deepEqual(next.agent, ['fix requested and not answered: K1 — rename too']);
});

test('review notes as people write them: unindented, full-width colons, bold labels; the latest note wins', () => {
  const items = reviewRemarks('- [ ] K1 a\n- fix： 全角のコロン\n- [ ] K2 b\n  - **hold**: bold\n- [ ] K3 c\n  <!-- a comment line -->\n  - fix: after a comment\n');
  assert.deepEqual(items.map((i) => [i.id, i.state, i.remarks.map((r) => r.text).join('|')]), [['K1', 'fix', '全角のコロン'], ['K2', 'hold', 'bold'], ['K3', 'fix', 'after a comment']]);
  assert.equal(noteState(false, [{ kind: 'hold' }, { kind: 'fixed' }]), 'fixed');
  assert.equal(noteState(false, [{ kind: 'fix' }, { kind: 'fixed' }, { kind: 'hold' }]), 'hold');
  assert.equal(noteState(true, [{ kind: 'hold' }]), 'done');
  assert.equal(noteState(true, [{ kind: 'fix' }]), 'fix', 'a tick does not hide an unanswered fix');
  const next = nextSteps('review', { ok: false, problems: ['not ticked: R04: total', 'fix requested and not answered: R4 — wrong'] }, 'en');
  assert.doesNotMatch(next.person.join('\n'), /not approved yet/, 'R04 and R4 are the same item');
});
