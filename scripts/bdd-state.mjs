// @ts-check
import { isDeepStrictEqual } from 'node:util';
import { findingsFor } from './bdd-decisions.mjs';

/** @typedef {{id:string, name:string, hash:string, tags:string[]}} Scenario */
/** @typedef {{id:string, scenarios:Scenario[]}} Feature */
/** @typedef {Record<string,string>} Files */
/** @typedef {{code:string, feature:string, scenario?:string, exampleKey?:string, reason:string, nextAction:string}} Reason */
/**
 * @typedef {{feature:string, side:string, lock:string, lockFiles?:Files, open?:Files,
 *   execution?:{status:string, stage?:string, reason?:string, launchError?:string},
 *   scenarios?:Record<string,{hash:string,status:string}>}} Run
 * @typedef {{id:string, hash:string, text?:string[], choice:keyof typeof CHOICES, comment?:string}} Answer
 * @typedef {{reviewer:string, exportedAt:string, lock?:string|null, answers:Answer[], missing?:string}} Submission
 * @typedef {{reviewer:string, at:string, choice:keyof typeof CHOICES, comment:string, lock:string|null, conflict?:boolean}} Current
 * @typedef {{current:Current[], earlier:{text:string[], at:string}|null}} Entry
 * @typedef {{from:string, to:string}} Pair
 * @typedef {{lock:string, lockFiles?:Files, scenarios:Files, findings?:ReturnType<typeof findingsFor>, approvedChanges?:Pair[], reviewedLocks?:string[], testsChangedAfterReview?:string[]}} Agreement
 */

// Tags with a meaning for the kit. Any other tag is kept and shown as it is.
export const TAG = {
  change: '@変更', // the new system behaves differently on purpose: not run on the old system
  unverified: '@元で未確認', // could not be run on the old system: the reason is in notes.md
  manual: '@手動', // checked by a person (printouts and the like): not run on either system
  estimated: '@推定', // an outside system answers from a contract, not from a recording
};
// 例が通っていても、後処理を含む実行全体の終了を別に確認する。
/** @param {Run|null|undefined} run */
export function executionProblem(run) {
  if (!run) return null;
  const e = run.execution;
  if (e?.status === 'passed' || e?.status === 'not-required') return null;
  const why = !e || e.status === 'running' ? '全体終了未確認'
    : `実行失敗（${e.stage ?? '検査'}、${e.reason}${e.launchError ? `、${e.launchError}` : ''}）`;
  return `${run.feature} (${run.side})：${why}。bdd.mjs run ${run.side} で再実行してください`;
}

// Whether a scenario runs on a side, or the tag that keeps it off.
/** @param {Scenario} scenario @param {string} side */
export function excludedOn(scenario, side) {
  if (scenario.tags.includes(TAG.manual)) return TAG.manual;
  if (side === 'old' && scenario.tags.includes(TAG.change)) return TAG.change;
  if (side === 'old' && scenario.tags.includes(TAG.unverified)) return TAG.unverified;
  return null;
}
/** @param {Files} before @param {Files} after */
export const lockChanges = (before = {}, after = {}) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]).sort();

// 新側専用の版は、両側のテストを固定する lock には含めない。
/** @param {Run|null|undefined} run @param {Files} open */
export const changedNewFiles = (run, open) => run ? lockChanges(run.open ?? {}, open) : [];

export const CHOICES = { keep: 'このままでよい', change: '変えたい', unused: '使っていない', unsure: '分からない' };

// For each scenario of a feature, the latest answer of each reviewer to the
// scenario as it is now (the same hash), and whether anyone answered an
// earlier version: { [id]: { current: [{ reviewer, choice, comment, at }], earlier: { text, at } | null } }.
/** @param {Feature} feature @param {Submission[]} answers */
export function answerState(feature, answers) {
  /** @type {Record<string,Entry>} */
  const out = Object.create(null);
  for (const s of feature.scenarios) out[s.id] = { current: [], earlier: null };
  /** @type {Map<string,{time:number, value:Current}>} */
  const latest = new Map();
  for (const file of answers) {
    for (const a of Array.isArray(file.answers) ? file.answers : []) {
      if (!a) continue;
      const entry = out[a.id];
      if (!entry) continue;
      const s = feature.scenarios.find((x) => x.id === a.id);
      if (a.hash !== s?.hash) {
        if (Array.isArray(a.text)) entry.earlier = { text: a.text, at: file.exportedAt };
        continue;
      }
      const key = `${a.id}\u0000${file.reviewer}`;
      const prior = latest.get(key);
      const time = Date.parse(file.exportedAt) || 0;
      const value = { reviewer: file.reviewer, at: file.exportedAt, choice: a.choice, comment: a.comment ?? '', lock: file.lock ?? null };
      if (!prior || prior.time < time) latest.set(key, { time, value });
      else if (prior.time === time && (prior.value.choice !== value.choice || prior.value.comment !== value.comment || prior.value.lock !== value.lock)) {
        prior.value.conflict = true;
      }
    }
  }
  for (const [key, { value }] of latest) out[key.split('\u0000')[0]].current.push(value);
  return out;
}

// The tests (lock hashes) of the pages whose answers count now; null for an
// answer file without one.
/** @param {ReturnType<typeof answerState>} state */
export const reviewedLocks = (state) => [...new Set(Object.values(state).flatMap((s) => s.current.filter(a => !a.conflict).map(a => a.lock)))];

/** @typedef {{hash:string, files:Files, problems:string[]}} Lock */
/** @typedef {{feature:Feature, lock:Lock, answers:Submission[], agreed?:Agreement|null, oldRun?:Run|null, newRun?:Run|null, open?:Files,
 * records?:string[], decisions?:import('./bdd-decisions.mjs').Decision[], questions?:import('./bdd-decisions.mjs').Question[],
 * comparison?:{issues:Reason[]}, outcomeIssues?:Reason[], acceptTestChanges?:boolean}} Input */

/** @param {Input} input */
export function evaluateFeature(input) {
  const { feature, lock, answers, agreed, oldRun, newRun, open = {}, records = [], decisions = [], questions = [], comparison, acceptTestChanges } = input;
  const { id, scenarios } = feature;
  const state = answerState(feature, answers);
  const findings = findingsFor(id, answers, decisions, scenarios.map(s => s.id), questions);
  /** @type {Reason[]} */
  const reasons = [];
  /** @param {string} code @param {string} reason @param {string} nextAction @param {string} [scenario] */
  const add = (code, reason, nextAction, scenario) => reasons.push({ code, feature: id, ...(scenario && { scenario }), reason, nextAction });
  const oldAction = 'rerun old';
  const newAction = 'rerun new';
  const review = 'answer the review (change scenarios, or ask again)';
  const fresh = 'review: make the page and send it';
  const hasAnswers = Object.values(state).some(s => s.current.length);
  const oldIssue = executionProblem(oldRun);
  const newIssue = executionProblem(newRun);
  const changedOpen = changedNewFiles(newRun, open);
  for (const p of records) if (!p.startsWith('migration/runs/new/')) add('record-invalid', p, 'restore record');
  for (const p of lock.problems) add('tests-invalid', p, 'fix tests');
  for (const s of scenarios) {
    const { current } = state[s.id];
    for (const a of current) {
      if (a.conflict) add('answer-conflict', `${s.id}: ${a.reviewer}（${a.at}）の回答が競合しています`, 'resolve conflict', s.id);
      else if (a.choice !== 'keep') add('answer-objection', `${s.id} 「${s.name}」: ${a.reviewer} answered 「${CHOICES[a.choice] ?? a.choice}」${a.comment ? `: ${a.comment}` : ''} (change the scenario and ask again, or delete it)`, review, s.id);
    }
  }
  for (const f of findings) if (!f.resolved) add('missing-unresolved', `${id}: 書かれていない動き（${f.findingId}）${f.reviewer}: ${f.missing}`, 'resolve missing');
  // Nothing of the feature runs on the old system (the person said it cannot,
  // or every scenario is new): a run from before says nothing about it.
  const onOld = scenarios.some(s => !excludedOn(s, 'old'));
  if (onOld && oldIssue) add('old-execution', oldIssue, oldAction);
  if (onOld && oldRun && oldRun.lock !== lock.hash) add('old-tests-changed', `${id}: tests/bdd/ changed after the last run on the old system (${lockChanges(oldRun.lockFiles, lock.files).slice(0, 8).join(', ')}); run them on the old system again first`, oldAction);
  for (const s of scenarios) {
    if (excludedOn(s, 'old')) continue;
    const r = oldRun?.scenarios?.[s.id];
    const label = `${s.id} 「${s.name}」`;
    if (!r || r.hash !== s.hash) {
      const reason = r ? `${s.id}: did not pass on the old system as it is now` : `${label}: not run on the old system as it is now (run \`bdd.mjs run old\`)`;
      add('old-stale', reason, oldRun ? 'run on the old system until every scenario passes' : 'check the scenarios against the code (checker) and as a reader (reviewer), then run on the old system until every scenario passes', s.id);
    } else if (r.status !== 'passed') add('old-failed', `${label}: failed on the old system`, oldAction, s.id);
  }
  for (const s of scenarios) if (!state[s.id].current.length) add('answer-missing', `${s.id} 「${s.name}」: no reviewer has answered it as it is now`, hasAnswers ? review : fresh, s.id);
  // 未知の版（旧側未実行の下書きなど）は変更前後の組を特定できない。
  const reviewed = reviewedLocks(state);
  if (reviewed.some(from => !from)) add('review-lock-missing', `${id}: 回答時のテスト版が不明です。レビューをやり直してください`, fresh);
  const stale = reviewed.filter(/** @returns {from is string} */ from => Boolean(from) && from !== lock.hash);
  // 旧形式でも明示的な差の承認と両方の版がある場合だけ同じ組として扱う。
  const approved = agreed?.lock === lock.hash && stale.every(from => {
    if (Array.isArray(agreed.approvedChanges)) return agreed.approvedChanges.some(pair => pair?.from === from && pair.to === lock.hash);
    return agreed.testsChangedAfterReview?.length && Array.isArray(agreed.reviewedLocks) && agreed.reviewedLocks.includes(from);
  });
  if (stale.length && !approved) add('review-tests-changed', `${id}: tests/bdd/ changed after the review page the answers came from was made. Review again or confirm the diff with --tests-changed-after-review`, 'review tests');
  // ここまでが合意を記録する前提。ここからは保存した判断との照合。
  const agreementReasons = reasons.filter(r => !(acceptTestChanges && r.code === 'review-tests-changed'));
  if (!agreed) add('not-agreed', `${id}: not agreed yet (bdd.mjs agree ${id})`, 'agree');
  else {
    if (agreed.lock !== lock.hash) add('agreement-tests-changed', `${id}: tests/bdd/ changed after the agreement: ${lockChanges(agreed.lockFiles, lock.files).join(', ')}`, 'review tests');
    for (const s of scenarios) {
      if (agreed.scenarios?.[s.id] === undefined) add('scenario-added', `${s.id}: added after the agreement; ask the reviewers about it first`, review, s.id);
      else if (agreed.scenarios[s.id] !== s.hash) add('scenario-changed', `${s.id}: changed after the agreement; ask the reviewers about it again`, review, s.id);
    }
    for (const key of Object.keys(agreed.scenarios ?? {})) if (!state[key]) add('scenario-removed', `${key}: agreed, but no longer in ${id}`, 'agree', key);
    if (!isDeepStrictEqual(findings, agreed.findings ?? [])) add('findings-changed', `${id}: 指摘または処置が合意時から変わりました`, 'agree');
  }
  // 新側の失敗や未比較は新側の再実行を妨げない。
  const runReasons = reasons.slice();
  for (const p of records) if (p.startsWith('migration/runs/new/')) add('new-record-invalid', p, newAction);
  if (!newRun && scenarios.some(s => !excludedOn(s, 'new'))) add('new-missing', `${id}: not run on the new system yet`, 'implement, run on the new system, then review the new code (reviewer)');
  else if (newRun) {
    if (newIssue) add('new-execution', newIssue, newAction);
    if (changedOpen.length) add('new-files-changed', `${id}: 新側専用ファイルの変更（${changedOpen.join(', ')}）。新側を再実行してください`, newAction);
    if (newRun.lock !== lock.hash) add('new-tests-changed', `${id}: tests/bdd/ changed after the run on the new system; run it again`, newAction);
    for (const s of scenarios) {
      if (excludedOn(s, 'new')) continue;
      const r = newRun.scenarios?.[s.id];
      if (r?.hash !== s.hash || r.status !== 'passed') add('new-stale', `${s.id}: did not pass on the new system as it is now`, newAction, s.id);
    }
  }
  reasons.push(...(comparison?.issues ?? []), ...(input.outcomeIssues ?? []));
  const agreementValid = !runReasons.length;
  const passed = (/** @type {Run|null|undefined} */ run, /** @type {string} */ side) => {
    if (!run || run.lock !== lock.hash || executionProblem(run) || (side === 'new' && changedOpen.length)) return 0;
    return scenarios.filter(s => !excludedOn(s, side) && run.scenarios?.[s.id]?.hash === s.hash && run.scenarios[s.id].status === 'passed').length;
  };
  const passedOld = passed(oldRun, 'old');
  const passedNew = passed(newRun, 'new');
  return { state, findings, stale, passedOld, passedNew, changedOpen, agreementReasons, runReasons, reasons, canAgree: !agreementReasons.length, agreementValid, canRunNew: agreementValid, automaticDone: !reasons.length, next: reasons[0]?.nextAction ?? 'done' };
}
