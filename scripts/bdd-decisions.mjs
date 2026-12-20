// @ts-check
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { HEADING_ID, isOpenQuestion } from './questions.mjs';

/** @typedef {{id?:string, heading:string, example?:boolean, answer?:string|null}} Question */
/** @typedef {{kind:'missing-resolution', findingId:string, disposition:'linked'|'excluded'|'question', linkedScenarioIds?:string[], questionId?:string, reviewer:string, reason?:string, at:string}} Missing */
/** @typedef {{findingId:string, reviewer:string, missing:string}} Finding */

/** @param {string} feature @param {string} reviewer @param {string} missing */
export function findingFor(feature, reviewer, missing) {
  missing = missing.normalize('NFC').trim().replace(/\s+/gu, ' ');
  reviewer = reviewer.trim();
  const findingId = createHash('sha256').update(JSON.stringify([feature, reviewer, missing])).digest('hex');
  return { findingId, reviewer, missing };
}

/** @param {Question[]} questions @param {string} id */
function questionFor(questions, id) {
  const matches = questions.filter(q => !q.example && (q.id ?? q.heading.match(HEADING_ID)?.[1]) === id);
  return matches.length === 1 ? matches[0] : null;
}

/** @param {string} feature @param {{reviewer:string, missing?:string}[]} answers @param {Decision[]} decisions @param {string[]} ids @param {Question[]} questions */
export function findingsFor(feature, answers, decisions, ids, questions) {
  /** @type {Map<string,Finding>} */
  const unique = new Map();
  for (const a of answers) {
    if (typeof a.missing !== 'string' || !a.missing.trim()) continue;
    const finding = findingFor(feature, a.reviewer, a.missing);
    unique.set(finding.findingId, finding);
  }
  const latest = new Map(decisions.filter(d => d.kind === 'missing-resolution').map(d => [d.findingId, d]));
  return [...unique.keys()].sort().map(key => {
    const decision = latest.get(key);
    const question = decision?.questionId && questionFor(questions, decision.questionId);
    const answered = !decision?.questionId || Boolean(question && !isOpenQuestion(question));
    const resolved = answered && Boolean(decision?.reviewer?.trim() && (
      (decision.disposition === 'linked' && decision.linkedScenarioIds?.length && decision.linkedScenarioIds.every(id => ids.includes(id))) ||
      (decision.disposition === 'excluded' && decision.reason?.trim())
    ));
    return { ...unique.get(key), resolved, ...(decision && { decision }), ...(question && { answerHash: createHash('sha256').update(question.answer ?? '').digest('hex') }) };
  });
}

/** @param {unknown} value */
const filled = value => typeof value === 'string' && value.trim() !== '';

/**
 * @typedef {Record<string,any>} Row
 * @typedef {'difference-approval'|'manual-observation'|'unverified-approval'|'estimate-approval'} Kind
 * @typedef {{feature:string, scenario:string, exampleKey:string, kind:string, target:string, oldValueDigest:string, newValueDigest:string, differenceId:string, line:string}} Difference
 * @typedef {{lock:string, openFiles:Record<string,string>}} Version
 * @typedef {Version & {kind:Kind, reviewer:string, reason:string, at:string, action:string, scenario?:string, scenarioHash?:string, differenceId?:string, difference?:Difference, buildId?:string, runId?:string, evidenceHash?:string, evidenceRef?:string, result?:string}} Approval
 * @typedef {Missing|Approval} Decision
 * @typedef {Version & {feature:string, scenarios:import('./bdd-state.mjs').Scenario[], differences:Difference[], buildId?:string, runId?:string, evidenceHash:(ref:string)=>string}} Current
 * @typedef {Current & {findingIds:string[], ids:string[], questions:Question[]}} Context
 * @param {Record<string,any>} row
 * @param {Decision|undefined} prior
 * @param {Context} context
 * @returns {Missing}
 */
function missingResolution(row, prior, { findingIds, ids, questions }) {
  if (prior && prior.kind !== 'missing-resolution') throw new Error('kind が異なります');
  const { findingId, disposition, linkedScenarioIds, reviewer, reason, at } = row;
  if (!findingIds.includes(findingId)) throw new Error('未知の findingId です');
  const questionId = row.questionId ?? prior?.questionId;
  if (questionId !== undefined && (!filled(questionId) || !questionFor(questions, questionId))) throw new Error('進行中の質問の questionId を指定してください');
  if (prior?.questionId && prior.questionId !== questionId && disposition !== 'question') throw new Error('参照する質問が異なります');
  if (disposition === 'linked') {
    if (!Array.isArray(linkedScenarioIds) || !linkedScenarioIds.length || new Set(linkedScenarioIds).size !== linkedScenarioIds.length || !linkedScenarioIds.every(id => ids.includes(id))) throw new Error('linkedScenarioIds に現行のシナリオを指定してください');
  } else {
    if (linkedScenarioIds !== undefined && (!Array.isArray(linkedScenarioIds) || linkedScenarioIds.length)) throw new Error('linked のみシナリオを指定できます');
    if (disposition === 'excluded') {
      if (!filled(reason)) throw new Error('対象外の理由 reason が必要です');
    } else if (disposition !== 'question' || !questionId) throw new Error('disposition または questionId が不正です');
  }
  return { kind: 'missing-resolution', findingId, disposition, linkedScenarioIds, questionId, reviewer, reason, at };
}

/** @param {unknown} at */
export function validTime(at) {
  return typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(at) && Number.isFinite(Date.parse(at));
}

/** @type {Record<Kind,{tag:string, required:string[], optional:string[]}>} */
const rules = {
  'difference-approval': { tag: '@変更', required: ['oldExpectation', 'newExpectation'], optional: [] },
  'manual-observation': { tag: '@手動', required: ['result', 'buildId', 'evidenceRef'], optional: ['procedure', 'oldUnavailableReason'] },
  'unverified-approval': { tag: '@元で未確認', required: ['unavailableReason', 'basis'], optional: [] },
  'estimate-approval': { tag: '@推定', required: ['scope'], optional: ['followUp'] },
};

/** @param {Row} row @param {Decision|undefined} _prior @param {Context} context @returns {Approval} */
function approval(row, _prior, context) {
  const { action, reviewer, at, reason, scenario, differenceId } = row;
  /** @type {Kind} */
  const kind = row.kind;
  const { lock, openFiles, buildId, runId } = context;
  const manual = kind === 'manual-observation';
  if (!filled(reason) || action !== (manual ? 'review' : 'approve')) throw new Error('reason または action が不正です');
  const base = { kind, action, reviewer, reason, at, lock, openFiles, runId, buildId };
  if (differenceId !== undefined) {
    if (scenario !== undefined || kind !== 'difference-approval') throw new Error('differenceId と scenario は併用できません');
    const difference = context.differences.find(d => d.differenceId === differenceId);
    if (!difference || !filled(runId)) throw new Error('現行の比較済みの差の differenceId と新側実行IDが必要です');
    return { ...base, differenceId, difference };
  }
  const rule = rules[kind];
  const s = context.scenarios.find(s => s.id === scenario);
  if (!s?.tags.includes(rule.tag)) throw new Error(`${rule.tag} の scenario を指定してください`);
  const fields = [...rule.required, ...rule.optional.filter(k => row[k] !== undefined)];
  for (const k of fields) if (!filled(row[k])) throw new Error(`${k} が必要です`);
  const extra = Object.fromEntries(fields.map(k => [k, row[k]]));
  if (manual) {
    if (!['passed', 'failed'].includes(row.result)) throw new Error('result は passed または failed です');
    if (!filled(buildId)) throw new Error('未確定のビルドです。--build-id ID を指定してください');
    if (buildId !== row.buildId) throw new Error('buildId が現在のビルドと一致しません');
    extra.evidenceHash = context.evidenceHash(row.evidenceRef);
  }
  return { ...base, scenario, scenarioHash: s.hash, ...extra };
}

/** @param {Row} d */
const scenarioKey = d => d.scenario;
/** @param {Row} d @param {Version} version */
const differenceKey = (d, version) => d.differenceId === undefined ? d.scenario
  : JSON.stringify([d.differenceId, version.lock, Object.entries(version.openFiles).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);

// 判断の種類を増やしても、判断者・日時の検査と追記の規則は共通にする。
const handlers = {
  'missing-resolution': { key: (/** @type {Row} */ d) => d.findingId, validate: missingResolution },
  'difference-approval': { key: differenceKey, validate: approval },
  'manual-observation': { key: scenarioKey, validate: approval },
  'unverified-approval': { key: scenarioKey, validate: approval },
  'estimate-approval': { key: scenarioKey, validate: approval },
};

/** @param {Row} d */
export function validDecision(d) {
  if (!d || !filled(d.reviewer) || !validTime(d.at)) return false;
  if (d.kind === 'missing-resolution') {
    if (!filled(d.findingId)) return false;
    if (d.disposition === 'linked') return Array.isArray(d.linkedScenarioIds) && d.linkedScenarioIds.length > 0 && d.linkedScenarioIds.every(filled);
    return d.disposition === 'excluded' ? filled(d.reason) : d.disposition === 'question' && filled(d.questionId);
  }
  if (typeof d.kind !== 'string' || !Object.hasOwn(rules, d.kind) || !filled(d.reason) || !filled(d.lock) || !d.openFiles || typeof d.openFiles !== 'object' || Array.isArray(d.openFiles)) return false;
  const manual = d.kind === 'manual-observation';
  if (d.action !== (manual ? 'review' : 'approve')) return false;
  if (d.differenceId !== undefined) {
    const diff = d.difference;
    return d.kind === 'difference-approval' && d.scenario === undefined && filled(d.runId) && diff?.differenceId === d.differenceId
      && [diff.feature, diff.scenario, diff.exampleKey, diff.kind, diff.line].every(filled) && typeof diff.target === 'string'
      && [d.differenceId, diff.oldValueDigest, diff.newValueDigest].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v));
  }
  return filled(d.scenario) && filled(d.scenarioHash) && rules[/** @type {Kind} */ (d.kind)].required.every(k => filled(d[k]))
    && (!manual || (['passed', 'failed'].includes(d.result) && /^[a-f0-9]{64}$/.test(d.evidenceHash)));
}

/** @param {any} data @param {Decision[]} history @param {Context} context */
export function appendDecisions(data, history, context) {
  if (data.schemaVersion !== undefined && data.schemaVersion !== 1) throw new Error('schemaVersion は 1 です');
  if (Object.hasOwn(data, 'decisions') && Object.hasOwn(data, 'resolutions')) throw new Error('decisions と resolutions は併用できません');
  const rows = Object.hasOwn(data, 'decisions') ? data.decisions : Object.hasOwn(data, 'resolutions') ? data.resolutions : [data];
  if (!Array.isArray(rows) || !rows.length) throw new Error('decisions または resolutions に処置を指定してください');
  const seen = new Set();
  const result = [...history];
  const latest = [...history].reverse();
  for (const row of rows) {
    const kind = row?.kind === undefined ? 'missing-resolution' : row.kind;
    if (!row || typeof kind !== 'string' || !Object.hasOwn(handlers, kind)) throw new Error('処置の kind が不正です');
    if (row.schemaVersion !== undefined && row.schemaVersion !== 1) throw new Error('schemaVersion は 1 です');
    if (row.feature !== undefined && row.feature !== context.feature) throw new Error('feature が異なります');
    const handler = handlers[/** @type {keyof typeof handlers} */ (kind)];
    const { reviewer, reason, at } = row;
    if (!filled(reviewer) || !validTime(at)) throw new Error('reviewer と日時 at が必要です');
    if (reason !== undefined && typeof reason !== 'string') throw new Error('reason は文字列です');
    const key = handler.key(row, context);
    const target = JSON.stringify([kind, key]);
    if (seen.has(target)) throw new Error('同じ対象の判断が重複しています');
    seen.add(target);
    const prior = latest.find(d => d.kind === kind && handler.key(d, d.kind === 'missing-resolution' ? context : d) === key);
    const decision = handler.validate(row, prior, context);
    if (prior && JSON.stringify(prior) === JSON.stringify(decision)) continue;
    if (prior && Date.parse(at) <= Date.parse(prior.at)) throw new Error('処置を変更するときは新しい日時を指定してください');
    result.push(decision);
  }
  return result;
}

/** @param {Current} current @param {Decision[]} history */
export function decisionState(current, history) {
  const approvals = history.filter(d => d.kind !== 'missing-resolution').reverse();
  /** @param {Approval} d */
  const sameVersion = d => d.lock === current.lock && isDeepStrictEqual(d.openFiles, current.openFiles);
  const differences = current.differences.map(diff => ({
    ...diff, approved: approvals.some(d => d.differenceId === diff.differenceId && sameVersion(d)
      && d.difference && isDeepStrictEqual({ ...d.difference, line: diff.line }, diff)),
  }));
  const requirements = [];
  for (const s of current.scenarios) {
    for (const [kind, rule] of Object.entries(rules)) {
      if (!s.tags.includes(rule.tag)) continue;
      const decision = approvals.find(d => d.kind === kind && d.scenario === s.id);
      let failed = false;
      let reason = !decision ? '未提出' : !sameVersion(decision) || decision.scenarioHash !== s.hash ? '版変更' : '';
      if (kind === 'manual-observation' && decision && !reason) {
        if (!current.buildId) reason = '対象ビルド未確認';
        else if (decision.buildId !== current.buildId) reason = '対象ビルド変更';
        else {
          try {
            if (current.evidenceHash(decision.evidenceRef ?? '') !== decision.evidenceHash) reason = '証拠変更';
          } catch { reason = '証拠未確認'; }
          failed = !reason && decision.result === 'failed';
          if (failed) reason = '手動確認で不一致・要修正';
        }
      }
      requirements.push({ feature: current.feature, scenario: s.id, tag: rule.tag, kind, decision, reason, fulfilled: !reason, failed });
    }
  }
  return { differences, requirements, manualPending: requirements.filter(r => !r.fulfilled) };
}
