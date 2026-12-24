// The bdd.mjs command line: options and dispatch. The work itself is in
// bdd.mjs (questions, approvals, status, finish) and bdd-run.mjs (running
// the scenarios); bdd.mjs loads this file only when it is run directly.
import fs from 'node:fs';
import path from 'node:path';
import { stopAllOnSignal } from './run.mjs';
import { comparisonText, differenceLines, issueText, noticeText } from './bdd-trail.mjs';
import { BDD_DIR, FEATURES_DIR, createProjectContext, readFeatures } from './bdd-model.mjs';
import { posix } from './util.mjs';
import {
  FINISH_REPORT, QUESTIONS, accept, listDecisions, differenceText, requirementText, agree, approve, check, ddl, finish, gaps, inventoryCheck, importAnswers, importResolutions, init,
  migrateQuestions, parseArgs, reopen, run, status,
} from './bdd.mjs';
import { QUESTIONS_JSON, syncQuestionsMarkdown } from './questions.mjs';


// --- the command line ---------------------------------------------------------------------

export async function main(argv) {
  const opts = parseArgs(argv);
  const say = (lines) => { for (const l of lines) console.error(l); };
  if (opts.problem) { say([opts.problem]); return 2; }
  const root = path.resolve(opts.root ?? process.cwd());
  // --json with --out: a big result goes into a file (a redirection writes
  // UTF-16 in Windows PowerShell 5.1). Only into the work folder.
  const printJson = (value) => {
    const text = JSON.stringify(value, null, 2);
    if (opts.out === undefined) { console.log(text); return true; }
    const work = path.join(root, 'migration', '.work');
    const file = path.resolve(root, opts.out);
    // A link in the work folder must not lead out of it.
    let there = file;
    while (!fs.existsSync(there) && there !== path.dirname(there)) there = path.dirname(there);
    const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);
    const outside = inside(work, there) && !inside(fs.realpathSync(work), fs.realpathSync(there));
    const last = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!file.startsWith(work + path.sep) || outside || (last && !last.isFile())) { say([`--out writes --json only into a file under migration/.work/, not ${opts.out}`]); return false; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${text}\n`);
    console.log(`Wrote ${posix(path.relative(root, file))}`);
    return true;
  };
  const [command, ...rest] = opts.positional;
  if (opts.out !== undefined && ['status', 'decision', 'inventory'].includes(command)) opts.json = true;
  if (command === 'inventory') {
    if (rest[0] === 'check' ? rest.length !== 2 : rest.length !== 1 || !['init', 'scan'].includes(rest[0])) {
      say(['usage: bdd.mjs inventory init | inventory scan [--json] | inventory check ID [--json]']);
      return 2;
    }
    try {
      if (rest[0] === 'check') {
        const result = inventoryCheck(root, rest[1]);
        if (opts.json) { if (!printJson(result)) return 2; }
        else console.log([rest[1], ...result.notices, ...result.problems].join('\n'));
        return result.code;
      }
      const { initInventory, scan } = await import('./inventory/index.mjs');
      const result = rest[0] === 'init' ? initInventory(root) : await scan(root);
      if (opts.json) { if (!printJson(result)) return 2; }
      else if (result.messages) console.log(result.messages.join('\n'));
      else {
        console.log(`inventory: ${JSON.stringify(result.counts)}`);
        for (const d of result.diagnostics) console.log([d.path, d.line, d.code, d.extension].filter(Boolean).join(' '));
      }
      return result.code;
    } catch (error) {
      if (opts.json) console.log(JSON.stringify({ code: 2, problems: [error.message] }));
      else say([error.message]);
      return 2;
    }
  }
  if (command === 'init') {
    const { made } = init(root);
    console.log(made.length ? `Made:\n${made.map((m) => `  ${m}`).join('\n')}` : 'tests/bdd/ is already there; nothing was changed.');
    console.log(`Next: run \`npm ci\` in ${BDD_DIR}/ once, then write the feature files under ${FEATURES_DIR}/<context>/<feature>/.`);
    return 0;
  }
  if (command === 'run') {
    stopAllOnSignal();
    const r = await run(root, rest[0], opts);
    if (r.problems?.length) say(r.problems);
    return r.code;
  }
  if (command === 'review') {
    if (!rest[0]) { say(['review needs the id of a feature']); return 2; }
    const { renderReview } = await import('./bdd-review.mjs');
    const r = renderReview(root, rest[0], opts);
    if (r.problems?.length) say(r.problems);
    if (r.file) console.log(`Wrote ${posix(path.relative(root, r.file))} (${Math.round(r.bytes / 1024)} KB). Send it to the reviewers (a shared folder or Teams; mail often drops .html files), then take their answers in with \`bdd.mjs import\`.`);
    for (const w of r.warnings ?? []) console.log(`Note: ${w}`);
    if (r.code !== 2) {
      const { features } = readFeatures(root);
      const f = features.find((x) => x.id === rest[0]);
      const g = f ? gaps(root, f) : { problems: [], notes: [] };
      for (const p of [...g.problems, ...g.notes]) console.log(`Note: ${p} (bdd.mjs gaps ${rest[0]})`);
    }
    return r.code;
  }
  if (command === 'import') {
    if (!rest.length) { say(['import needs the answer files']); return 2; }
    const r = importAnswers(root, rest);
    if (r.problems?.length) say(r.problems);
    return r.code;
  }
  if (command === 'decision' && rest[0] === 'list' && rest.length === 2) {
    const r = listDecisions(root, rest[1], opts);
    if (opts.json) { if (!printJson(r)) return 2; }
    else {
      if (r.problems.length) say(r.problems);
      if (r.decisions) console.log(['判断履歴', ...r.decisions.map(d => JSON.stringify(d)), '現在の差', ...r.differences.map(differenceText), 'タグ別の判断', ...r.requirements.map(requirementText)].join('\n'));
    }
    return r.code;
  }
  if (command === 'resolution' || command === 'decision') {
    if (rest.length !== 2 || rest[0] !== 'import') { say([command === 'resolution' ? 'resolution import FILE' : 'decision import FILE [--build-id ID] | decision list ID [--json]']); return 2; }
    const r = importResolutions(root, rest[1], opts);
    if (r.problems.length) say(r.problems);
    else console.log(`${r.feature}: 判断を ${r.added}件記録しました${r.added ? '' : '（同じ内容が記録済み）'}`);
    return r.code;
  }
  if (command === 'agree') {
    if (!rest[0]) { say(['agree needs the id of a feature']); return 2; }
    const r = agree(root, rest[0], { testsChangedAfterReview: Boolean(opts['tests-changed-after-review']) });
    if (r.problems?.length) say([`${rest[0]} cannot be agreed yet:`, ...r.problems.map((p) => `  ${p}`)]);
    return r.code;
  }
  if (command === 'check') {
    if (!rest[0]) { say(['check needs the id of a feature']); return 2; }
    const context = createProjectContext(root, { featureId: rest[0] });
    const { features, problems } = context.parsed;
    if (problems.length) { say(problems); return 2; }
    const f = features.find((x) => x.id === rest[0]);
    if (!f) { say([`no feature has the id ${rest[0]}`]); return 2; }
    const r = check(root, f, undefined, opts.buildId, context);
    console.log(`${f.scenarios.length}シナリオ・${comparisonText(r.comparison)}`);
    for (const n of r.notices) console.log(`Note: ${n}`);
    if (r.done && r.noAutomatic) return 0;
    if (r.done) { console.log(`${f.id}: done. Every scenario that runs passed on the new system with the tests that passed on the old one${f.scenarios.some((s) => s.tags.includes('@手動')) ? '; the @手動 ones above are for a person to check' : ''}.`); return 0; }
    say([`${f.id} is not done:`, ...r.problems.map((p) => `  ${p}`)]);
    return 1;
  }
  if (command === 'gaps' || command === 'compare') {
    if (!rest[0]) { say([`${command} needs the id of a feature`]); return 2; }
    const { features, problems } = readFeatures(root);
    if (problems.length) { say(problems); return 2; }
    const f = features.find((x) => x.id === rest[0]);
    if (!f) { say([`no feature has the id ${rest[0]}`]); return 2; }
    if (command === 'gaps') {
      const g = gaps(root, f);
      for (const e of g.entries) console.log(`  ${e.manual ? '?' : e.reached ? '✓' : '✗'}  ${e.entry}${e.by ? ` (cannot run on the old system: ${e.by.join(', ')} name it; a person checks that they cover it)` : e.manual ? ' (not an address: a person checks that a scenario covers it)' : ''}`);
      if (!g.entries.length) console.log(`  (plan.md lists no entry point for ${f.id})`);
      for (const n of g.notes) console.log(`Note: ${n}`);
      if (g.problems.length) { say([`${f.id} leaves out:`, ...g.problems.map((p) => `  ${p}`)]); return 1; }
      console.log(`${f.id}: 入口と結果の検査で問題は見つかりませんでした（旧側で期待値を検証した自動例 ${g.outcomes.verified}/${g.outcomes.total}）。`);
      return 0;
    }
    const { renderCompare } = await import('./bdd-compare.mjs');
    const r = renderCompare(root, f.id, opts);
    if (r.problems?.length) { say(r.problems); return r.code; }
    console.log(comparisonText(r.comparison));
    for (const i of r.comparison.issues) console.log(issueText(i));
    for (const n of r.comparison.notices) console.log(noticeText(n));
    const lines = differenceLines(r.compared);
    for (const l of lines) console.log(`  ${l}`);
    console.log(`Wrote ${posix(path.relative(root, r.file))}: ${r.differing} of ${r.compared.length} scenario(s) differ beyond what the steps check${r.differing ? '; open it and decide, with the person, whether each difference is meant' : ''}. Screens are compared pixel by pixel in the page itself.`);
    return 0;
  }
  if (command === 'ddl') {
    const r = ddl(root, opts);
    const names = r.detail ? r.names : r;
    for (const w of r.code === 2 ? [] : r.warnings ?? []) console.log(`Note: ${w}`);
    if (names?.counts) console.log(`Read ${r.counts.old} table(s) of the old DDL and ${r.counts.new} of the new schema.`);
    if (r.detail?.counts) console.log(`SQL Server詳細比較 旧 ${r.detail.counts.old} 表、新 ${r.detail.counts.new} 表`);
    for (const a of r.detail?.allowed ?? []) console.log(`  allowed by schema-exceptions.json: ${a}`);
    for (const a of names?.allowed ?? []) console.log(`  allowed by design.md: ${a}`);
    if (r.problems?.length) { say([names?.code === 1 ? 'The new schema differs from the old DDL (design.md keeps the old names and column counts; an exception goes in its table under 「データベース」):' : '', ...r.problems.map((p) => `  ${p}`)].filter(Boolean)); return r.code; }
    if (r.detail) console.log('SQL Server詳細比較で未承認の差はありません。');
    if (names?.counts) console.log('The new schema keeps every old table and column by name, and the column counts.');
    return 0;
  }
  if (command === 'accept') {
    if (rest.length) { say(['accept --reviewer NAME --reason TEXT [--build-id ID] [--at ISO] [--new PATH...] [--schema-old FILE --schema-new FILE]']); return 2; }
    const r = accept(root, opts);
    if (r.problems.length) say(r.problems);
    else console.log(r.acceptance.label);
    return r.code;
  }
  if (command === 'finish') {
    const r = finish(root, opts);
    console.log(r.acceptance.label);
    for (const n of r.notices) console.log(`Note: ${n}`);
    if (r.problems.length) {
      say(['Not finished yet:', ...r.problems.map((x) => `  ${x}`)]);
      console.log(`Wrote ${FINISH_REPORT} with what is left; the migration is not finished.`);
    } else {
      console.log(`${FINISH_REPORT} を作成しました。人が確認してください。`);
    }
    return r.code;
  }
  if (command === 'status') {
    const r = status(root);
    if (opts.json) return !printJson(r) ? 2 : r.problems.length ? 1 : 0;
    if (r.problems.length) say(r.problems);
    // Every step runs status, so it lists what holds the finish only once the
    // features are done, and never without a limit; --json has all of it.
    console.log(`受入: ${r.acceptance.label}`);
    const left = r.finishProblems.filter((p) => !r.problems.includes(p));
    if (r.acceptance.code === 'working') {
      if (r.manualPending.length) console.log(`手動確認・タグ別の判断の記録待ち ${r.manualPending.length}件（bdd.mjs decision list <ID>）`);
    } else {
      const lines = [...new Set([...left, ...r.manualPending.map(requirementText)])];
      for (const line of lines.slice(0, 20)) console.log(line);
      if (lines.length > 20) console.log(`ほか ${lines.length - 20}件（bdd.mjs status --json、機能別は bdd.mjs decision list <ID>）`);
    }
    for (const note of r.inventory.notices) console.log(note);
    if (r.analysis) {
      const { mode, state, counts, checkedAt, problem } = r.analysis;
      console.log(`inventory (${mode}): ${state} ${checkedAt ?? ''} ${counts ? JSON.stringify(counts) : problem ?? ''}`);
    }
    console.log(`old system: ${r.oldSystem}${r.oldSystem === 'unknown' ? ' (ask the person whether a test copy can run; setup.mjs --old-system)' : r.oldSystem === 'none' ? ' (every scenario is @元で未確認; agreed on reading only)' : ''}`);
    for (const [step, a] of Object.entries(r.steps)) console.log(`${step}: ${a.approved ? `approved${a.changed.length ? `, changed since: ${a.changed.join(', ')}` : ''}` : a.broken ? 'seal broken (not trusted)' : 'not approved'}`);
    if (!r.rows.length) console.log(`No feature in ${'migration/plan.md'} or under ${FEATURES_DIR}/ yet.`);
    for (const x of r.rows) console.log(x.written ? `${x.id}  ${x.name}  scenarios ${x.scenarios} | old ${x.old} | answered ${x.answered} | agreed ${x.agreed} | new ${x.new} | next: ${x.next}${x.planned ? '' : ' (not in plan.md)'}` : `${x.id}  ${x.name}  | next: ${x.next}`);
    if (r.waiting.questions.length) console.log(`Questions waiting for the person: ${r.waiting.questions.join(', ')}${r.waiting.withoutRecommendation ? ` (${r.waiting.withoutRecommendation} without a recommendation)` : ''}; ask them together (the canvas's questions page, or one list in the chat)`);
    if (r.records.legacy.length) console.log(`Note: ${r.records.legacy.length} record(s) predate record seals and are accepted as they are, so a change to them would not be seen: ${r.records.legacy.slice(0, 8).join(', ')}${r.records.legacy.length > 8 ? ', …' : ''}. The next command that writes a record seals what it writes (docs/SAFEGUARDS.md).`);
    if (r.next) console.log(`Next: ${r.next}`);
    return r.problems.length ? 1 : 0;
  }
  if (command === 'questions') {
    if (rest[0] === 'migrate') {
      const r = migrateQuestions(root);
      if (r.problems?.length) say(r.problems);
      else console.log(`Wrote ${QUESTIONS_JSON} (${r.count} question(s)) and rendered ${QUESTIONS} from it. The JSON is now the record: edit it, then run \`bdd.mjs questions sync\`.`);
      return r.code;
    }
    if (rest[0] === 'sync') {
      const r = syncQuestionsMarkdown(root);
      if (r.problems?.length) say(r.problems);
      else console.log(`Rendered ${QUESTIONS} from ${QUESTIONS_JSON} (${r.count} question(s)).`);
      return r.code;
    }
    say(['questions migrate or questions sync']);
    return 2;
  }
  if (command === 'approve') {
    const r = approve(root, rest[0]);
    if (r.problems?.length) say([`${rest[0] ?? ''} cannot be approved yet:`, ...r.problems.map((p) => `  ${p}`)]);
    return r.code;
  }
  if (command === 'reopen') {
    if (!rest[0]) { say(['reopen needs the id of a feature']); return 2; }
    const r = reopen(root, rest[0]);
    if (r.problems?.length) say(r.problems);
    return r.code;
  }
  say(['usage: bdd.mjs init | inventory init | inventory scan [--json] | inventory check ID [--json] | approve survey|design | run old|new --base URL [--build-id ID] | gaps ID | review ID | import FILE... | resolution import FILE | agree ID | reopen ID | compare ID | check ID | ddl [--old PATH] [--new PATH] [--schema-old FILE --schema-new FILE] | decision import FILE [--build-id ID] | decision list ID [--json] | finish [--new PATH] [--schema-old FILE --schema-new FILE] [--build-id ID] [--accept-differences] | accept --reviewer NAME --reason TEXT [--build-id ID] [--at ISO] [--new PATH...] [--schema-old FILE --schema-new FILE] | questions migrate|sync | status [--json [--out FILE]]   (see the top of scripts/bdd.mjs)']);
  return 2;
}
