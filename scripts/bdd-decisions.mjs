// @ts-check
import { createHash } from 'node:crypto';
import { HEADING_ID, isOpenQuestion } from './questions.mjs';

/** @typedef {{id?:string, heading:string, example?:boolean, answer?:string|null}} Question */
/** @typedef {{kind:'missing-resolution', findingId:string, disposition:'linked'|'excluded'|'question', linkedScenarioIds?:string[], questionId?:string, reviewer:string, reason?:string, at:string}} Decision */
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
 * @typedef {{findingIds:string[], ids:string[], questions:Question[]}} Context
 * @param {Record<string,any>} row
 * @param {Decision|undefined} prior
 * @param {Context} context
 * @returns {Decision}
 */
function missingResolution(row, prior, { findingIds, ids, questions }) {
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

// 判断の種類を増やしても、判断者・日時の検査と追記の規則は共通にする。
const handlers = {
  'missing-resolution': {
    key: (/** @type {{findingId:string}} */ d) => d.findingId,
    validate: missingResolution,
  },
};

/** @param {any} data @param {Decision[]} history @param {Context} context */
export function appendDecisions(data, history, context) {
  const rows = Object.hasOwn(data, 'resolutions') ? data.resolutions : [data];
  if (!Array.isArray(rows) || !rows.length) throw new Error('resolutions に処置を指定してください');
  const seen = new Set();
  const result = [...history];
  for (const row of rows) {
    const kind = row?.kind === undefined ? 'missing-resolution' : row.kind;
    if (!row || typeof kind !== 'string' || !Object.hasOwn(handlers, kind)) throw new Error('処置の kind が不正です');
    const handler = handlers[/** @type {keyof typeof handlers} */ (kind)];
    const { reviewer, reason, at } = row;
    if (!filled(reviewer) || !filled(at) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(at) || !Number.isFinite(Date.parse(at))) throw new Error('reviewer と日時 at が必要です');
    if (reason !== undefined && typeof reason !== 'string') throw new Error('reason は文字列です');
    const key = handler.key(row);
    const target = JSON.stringify([kind, key]);
    if (seen.has(target)) throw new Error('同じ対象の判断が重複しています');
    seen.add(target);
    const prior = [...history].reverse().find(d => d.kind === kind && handler.key(d) === key);
    const decision = handler.validate(row, prior, context);
    if (prior && JSON.stringify(prior) === JSON.stringify(decision)) continue;
    if (prior && Date.parse(at) <= Date.parse(prior.at)) throw new Error('処置を変更するときは新しい日時を指定してください');
    result.push(decision);
  }
  return result;
}
