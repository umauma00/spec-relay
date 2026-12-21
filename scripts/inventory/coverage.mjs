// @ts-check
import { excludedOn, TAG } from '../bdd-state.mjs';
import { stepKinds } from '../bdd-trail.mjs';

/**
 * @typedef {{id:string,path:string,scope?:string,line:number,ambiguous?:boolean,confidence?:string}} Candidate
 * @typedef {{line:number,exampleKey:string,values:Record<string,string>|null,steps:{text:string}[]}} Example
 * @typedef {{id:string,name:string,hash:string,tags:string[],outline:boolean,pickles:Example[],steps:Step[],background:Step[]}} Scenario
 * @typedef {{kind:string,text:string}} Step
 * @typedef {{caseId:string,scenario:string,inputs?:Record<string,string>,observations?:string[],outcomeColumns?:string[]}} Case
 * @typedef {{ruleId:string,decision:string,candidateIds:string[],reason:string,decidedBy?:string,cases?:Case[]}} Rule
 * @typedef {{feature:string,version:number,rules:Rule[]}} Mapping
 * @typedef {{old?:any,oldFailure?:any,new?:any,compared:boolean,differs:boolean}} Comparison
 * @typedef {{id:string,scenarios:Scenario[],examples:Map<string,Comparison>,receivers:Set<string>,runs:Record<string,string>,oldAnalysis?:{files?:Record<string,string>,candidateIds?:string[]}|null}} Feature
 * @typedef {{code:string,reason:string,nextAction:string,feature?:string,ruleId?:string,caseId?:string,scenario?:string,
 *   inputs?:Record<string,string>,exampleKey?:string,sources?:Candidate[],blocking?:boolean,counts?:Record<string,number>,differs?:boolean}} Finding
 */

/** @param {unknown} x */
const text = x => typeof x === 'string' && x.trim() === x && x.length > 0;
/** @param {any} item @param {string[]} keys */
const shape = (item, keys) => item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).every(k => keys.includes(k));
/** @param {Set<string>} seen @param {string} id */
function claim(seen, id) {
  if (!text(id) || seen.has(id)) return false;
  seen.add(id);
  return true;
}

const stepText = (/** @type {any} */ st) => [st.text, st.docString ?? '', ...(st.table ?? []).flat()].join('\n');
/** @param {Scenario} s @param {string} column @param {boolean} outcomeOnly */
const referencedIn = (s, column, outcomeOnly) => [...s.background, ...s.steps]
  .some(st => (outcomeOnly ? st.kind === 'Outcome' : st.kind !== 'Outcome') && stepText(st).includes(`<${column}>`));
// A column only the outcome steps use is an expectation, not an input:
// selecting examples by it would let the expected answer pick its own row.
/** @param {Scenario} s @param {string} column */
const outcomeOnly = (s, column) => referencedIn(s, column, true) && !referencedIn(s, column, false);

// Recorded write paths are percent-encoded and query-sorted (support.mjs);
// normalize the selector the same way so a Japanese path still matches.
/** @param {string} name */
function normalizeWrite(name) {
  const cut = name.indexOf('?');
  const rawPath = cut < 0 ? name : name.slice(0, cut);
  let pathname = rawPath;
  try { pathname = new URL(rawPath, 'http://inventory.invalid').pathname; } catch { /* keep as written */ }
  if (cut < 0) return pathname;
  const query = new URLSearchParams(name.slice(cut + 1));
  query.sort();
  return query.size ? `${pathname}?${query}` : pathname;
}

// Only selectors belong here. In particular, reject verified and hand-written results.
/** @param {Mapping[]} mappings @param {Feature[]} features */
function validate(mappings, features) {
  const rules = new Set();
  const candidates = new Set();
  for (const m of mappings) {
    const f = features.find(f => f.id === m?.feature);
    if (!f || !shape(m, ['version', 'feature', 'rules']) || m.version !== 1 || !Array.isArray(m.rules)) throw new Error('Invalid inventory mapping: version, feature or rules');
    const cases = new Set();
    for (const r of m.rules) {
      const fail = (/** @type {string} */ key) => new Error(`${f.id} ${r?.ruleId ?? ''}: invalid or duplicate ${key}`);
      if (!shape(r, ['ruleId', 'candidateIds', 'decision', 'reason', 'cases', 'decidedBy']) || !claim(rules, r.ruleId)) throw fail('ruleId/fields');
      if (!Array.isArray(r.candidateIds) || !r.candidateIds.length || !r.candidateIds.every(id => claim(candidates, id))) throw fail('candidateIds');
      if (!text(r.reason) || !['test', 'exclude', 'manual', 'change', 'investigate'].includes(r.decision)) throw fail('decision/reason');
      if ((r.decision === 'exclude' || r.decidedBy !== undefined) && !text(r.decidedBy)) throw fail('decidedBy');
      if (r.decision !== 'test') {
        if (r.cases !== undefined) throw fail('cases');
        continue;
      }
      if (!Array.isArray(r.cases) || !r.cases.length) throw fail('cases');
      for (const c of r.cases) {
        if (!shape(c, ['caseId', 'scenario', 'inputs', 'observations', 'outcomeColumns']) || !claim(cases, c.caseId)) throw fail('caseId/fields');
        const s = f.scenarios.find(s => s.id === c.scenario);
        if (!s) throw fail('scenario');
        if (s.outline ? !c.inputs || typeof c.inputs !== 'object' || Array.isArray(c.inputs) || !Object.keys(c.inputs).length ||
          !Object.entries(c.inputs).every(([k, v]) => text(k) && typeof v === 'string' && !outcomeOnly(s, k) &&
            s.pickles.some(p => p.values && Object.hasOwn(p.values, k))) : c.inputs !== undefined) throw fail('inputs');
        if (c.outcomeColumns !== undefined && (!Array.isArray(c.outcomeColumns) || !c.outcomeColumns.length ||
          new Set(c.outcomeColumns).size !== c.outcomeColumns.length ||
          !c.outcomeColumns.every(k => text(k) && referencedIn(s, k, true) &&
            s.pickles.some(p => p.values && Object.hasOwn(p.values, k))))) throw fail('outcomeColumns');
        if (c.observations !== undefined && (!Array.isArray(c.observations) || new Set(c.observations).size !== c.observations.length ||
          !c.observations.every(o => text(o) && /^(?:(?:state|http|mail):\S+|write:(?!GET |HEAD |OPTIONS )[A-Z]+ \/\S*)$/.test(o)))) throw fail('observations');
      }
    }
  }
  return { rules, candidates };
}

/** @param {any} p @param {string} selector @param {Set<string>} receivers */
function count(p, selector, receivers) {
  const [kind, ...parts] = selector.split(':');
  const name = parts.join(':');
  if (kind === 'state') return p.stateAfter?.error ? NaN : p.stateAfter?.tables?.[name];
  if (kind === 'write') {
    if (!Array.isArray(p.writeCounts)) return undefined;
    let n = 0;
    for (const item of p.writeCounts) {
      if (!Number.isSafeInteger(item?.count) || item.count < 0 || !item.method || !item.path) return NaN;
      const wanted = name.replace(/^(\S+) (.*)$/, (_m, method, p) => `${method} ${normalizeWrite(p)}`);
      if (`${item.method} ${normalizeWrite(item.path)}` === wanted) n += item.count;
    }
    return n;
  }
  const field = kind === 'http' ? 'calls' : 'mails';
  const outside = p.outside;
  if (outside?.error) return NaN;
  const bucket = outside?.[field];
  if (!bucket || !receivers.has(selector)) return undefined;
  if (typeof bucket !== 'object' || Array.isArray(bucket)) return NaN;
  if (!Object.hasOwn(bucket, name)) return outside.totals?.[field]?.[name] ? NaN : 0;
  const items = bucket[name];
  if (!Array.isArray(items)) return NaN;
  for (const item of items) {
    if (kind === 'mail') {
      if (!Array.isArray(item?.to) || typeof item.subject !== 'string') return NaN;
    } else {
      if (!item?.method || !item.path) return NaN;
      if (/json/i.test(item.contentType ?? '')) {
        try { JSON.parse(item.body); } catch { return NaN; }
      }
    }
  }
  const total = outside.totals?.[field]?.[name];
  if (!total) return outside.cut ? NaN : items.length;
  return total.count >= items.length && (outside.cut || total.count === items.length) && /^[a-f0-9]{64}$/.test(total.digest) ? total.count : NaN;
}

/** @param {Feature} f @param {Case} c @param {boolean} none @param {string} [phase] @param {Candidate[]} [sources] @param {{mode?:string,manifestFiles?:Record<string,string>}} [context] @returns {Finding} */
function evaluateCase(f, c, none, phase = 'new', sources = [], context = {}) {
  const s = f.scenarios.find(s => s.id === c.scenario);
  if (!s) throw new Error(c.scenario);
  const matches = s.pickles.filter(p => !p.values || Object.entries(c.inputs ?? {}).every(([k, v]) => p.values?.[k] === v));
  if (!matches.length) return { code: 'missing-example', reason: '未記載', nextAction: '例を追加し、期待値を確認' };
  if (matches.length > 1) return { code: 'ambiguous-example', reason: '複数の例が一致', nextAction: '入力列を追加' };
  const p = matches[0];
  const exampleKey = p.exampleKey;
  // An example column no step references checks nothing: the outcome step
  // that used it was replaced or removed after the mapping was written.
  const unused = Object.keys(p.values ?? {}).filter(k => !referencedIn(s, k, true) && !referencedIn(s, k, false));
  if (unused.length) return { exampleKey, code: 'missing-outcome', reason: `例の列「${unused.join('、')}」をどのステップも使っていない`, nextAction: '結果ステップとならばを確認' };
  for (const k of c.outcomeColumns ?? []) {
    if (!p.values?.[k]?.trim()) return { exampleKey, code: 'wrong-expectation', reason: `結果列「${k}」が空または欠落`, nextAction: '例とならばを確認' };
  }
  const kinds = stepKinds(s);
  const outcomes = kinds.flatMap((step, i) => step.kind === 'Outcome' ? [i] : []);
  if (!outcomes.length || outcomes.some(i => !kinds[i].text.trim() || !p.steps[i])) {
    return { exampleKey, code: 'missing-outcome', reason: '結果ステップなし', nextAction: 'ならばを追加' };
  }
  for (const i of outcomes) {
    for (const [, key] of kinds[i].text.matchAll(/<([^<>]+)>/g)) {
      if (p.values && (!Object.hasOwn(p.values, key) || !p.values[key].trim())) {
        return { exampleKey, code: 'wrong-expectation', reason: `結果列「${key}」が空または欠落`, nextAction: '例とならばを確認' };
      }
    }
  }
  if (outcomes.some(i => !p.steps[i].text.trim())) return { exampleKey, code: 'missing-outcome', reason: '結果が空', nextAction: 'ならばを確認' };
  if (s.tags.includes(TAG.manual)) return { exampleKey, code: 'manual', reason: '@手動 は実行対象外', nextAction: '人が確認' };
  const pair = f.examples.get(exampleKey);
  const single = none || excludedOn(s, 'old');
  /** @type {Record<string,number>} */
  const counts = {};
  const failure = pair?.oldFailure;
  if (!single && failure?.exampleKey === exampleKey && outcomes.includes(failure.failedStep) && failure.checks?.[failure.failedStep] > 0) {
    return { exampleKey, code: 'wrong-expectation', reason: '旧側の結果検査が失敗', nextAction: '例の期待値と旧側の実行結果・ステップ実装を確認' };
  }
  if (!single && sources.length) {
    // The old run must have seen this rule's source as it is now: the file
    // unchanged, or the candidate itself unchanged (a comment edit). A
    // changed condition re-mapped to its new id needs a fresh old run.
    const recorded = f.oldAnalysis;
    const staleSource = recorded
      ? sources.some(src => recorded.files?.[src.path] !== context.manifestFiles?.[src.path] &&
          !recorded.candidateIds?.includes(src.id))
      : context.mode === 'required' && Boolean(f.runs?.old);
    if (staleSource) return { exampleKey, counts, code: 'old-source-changed', reason: recorded ? '旧側の実行後に条件の根拠が変わった' : '旧側の実行時に解析の版が記録されていない', nextAction: 'bdd.mjs run old で再確認' };
  }
  for (const side of /** @type {const} */ (['old', 'new'])) {
    if (single && side === 'old') continue;
    const result = pair?.[side];
    const checks = result?.checks;
    if (result?.exampleKey !== exampleKey || result?.status !== 'passed' || !Array.isArray(checks) || checks.length !== kinds.length ||
      !Array.from(checks).every(n => Number.isSafeInteger(n) && n >= 0) || !outcomes.every(i => checks[i] > 0)) {
      const code = side === 'old' ? 'not-run' : single ? 'code-only' : 'old-confirmed';
      // In the old-side phase (gaps before agreement) the new side has not
      // run yet by design; that is progress, not a gap.
      const blocking = !(phase === 'old' && side === 'new');
      return { exampleKey, counts, code, blocking, reason: `${single ? 'コード確認のみ。' : ''}${side} の有効な結果検査なし`, nextAction: `bdd.mjs run ${side} で検証` };
    }
    for (const selector of c.observations ?? []) {
      const n = count(result, selector, f.receivers);
      if (!Number.isSafeInteger(n) || n < 0) return {
        exampleKey, counts, code: n === undefined ? 'not-observed' : 'incomplete',
        reason: `${side} の ${selector} の記録不足`, nextAction: '受け口・記録を確認して再実行',
      };
      counts[`${side}:${selector}`] = n;
    }
  }
  if (single) return { exampleKey, counts, code: 'new-confirmed', reason: '新側のみ通過', nextAction: '旧側は人が確認', blocking: false };
  if (!pair?.compared) return { exampleKey, counts, code: 'incomplete', reason: '比較未完了', nextAction: '比較記録を確認' };
  return { exampleKey, counts, code: 'compared', differs: pair.differs, reason: pair.differs ? '差あり' : '一致', nextAction: pair.differs ? '差を確認' : '', blocking: false };
}

/** @param {{mappings:Mapping[],features:Feature[],candidates:Candidate[],highRiskCandidateIds:string[],requiredRuleIds:string[],none:boolean,phase?:string,mode?:string,manifestFiles?:Record<string,string>}} input */
export function evaluateInventory({ mappings, features, candidates, highRiskCandidateIds, requiredRuleIds, none, phase = 'new', mode = 'warn', manifestFiles = {} }) {
  const seen = validate(mappings, features);
  const high = new Set(highRiskCandidateIds);
  /** @type {Map<string,Candidate>} */
  const byId = new Map();
  for (const c of candidates) byId.set(c.id, byId.has(c.id) ? { ...c, ambiguous: true } : c);
  const stale = { code: 'stale', reason: '候補が消滅・変更・重複', nextAction: '再解析し対応表を再確認' };
  /** @type {Finding[]} */
  const findings = [];
  for (const ruleId of requiredRuleIds) if (!seen.rules.has(ruleId)) findings.push({ ruleId, code: 'missing-rule', reason: '必須規則なし', nextAction: '対応表を確認' });
  for (const id of high) if (!byId.has(id)) findings.push({ ...stale, reason: `高リスク候補なし ${id}` });
  for (const c of candidates) {
    if (seen.candidates.has(c.id)) continue;
    findings.push({ sources: [c], code: 'unclassified', blocking: high.has(c.id),
      reason: high.has(c.id) ? '高リスク未分類' : 'リスク未評価', nextAction: '機能と判断を人が指定' });
  }
  for (const m of mappings) {
    const f = features.find(f => f.id === m.feature);
    if (!f) throw new Error(m.feature);
    for (const r of m.rules) {
      const sources = r.candidateIds.flatMap(id => byId.get(id) ?? []);
      const base = { feature: m.feature, ruleId: r.ruleId, sources };
      if (sources.length !== r.candidateIds.length || sources.some(c => c.ambiguous)) {
        findings.push({ ...base, ...stale, reason: `${stale.reason} ${r.candidateIds.filter(id => !byId.has(id) || byId.get(id)?.ambiguous).join(', ')}` });
      }
      if (r.decision !== 'test') {
        const excluded = r.decision === 'exclude';
        findings.push({ ...base, code: r.decision, reason: r.reason, nextAction: excluded ? '' : '人が判断を確認', blocking: !excluded });
      }
      const ruleStale = sources.length !== r.candidateIds.length || sources.some(c => c.ambiguous);
      const seenExamples = new Set();
      for (const c of r.cases ?? []) {
        const result = evaluateCase(f, c, none, phase, sources, { mode, manifestFiles });
        if (result.exampleKey && seenExamples.has(result.exampleKey)) {
          findings.push({ ...base, ...c, exampleKey: result.exampleKey, code: 'duplicate-example', reason: '同じ具体例を複数の必須例に数えている', nextAction: '入力列を追加するかケースを分ける' });
          continue;
        }
        if (result.exampleKey) seenExamples.add(result.exampleKey);
        if (ruleStale && ['compared', 'old-confirmed', 'new-confirmed'].includes(result.code)) {
          findings.push({ ...base, ...c, ...result, code: 'stale', blocking: true, reason: stale.reason, nextAction: stale.nextAction });
          continue;
        }
        findings.push({ ...base, ...c, ...result });
      }
    }
  }
  return findings;
}
