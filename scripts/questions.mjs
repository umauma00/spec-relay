// The running questions (migration/questions.md 「進行中の質問」) as structured
// data. When migration/questions.json is there, it is the source of truth for
// the structured fields (id, 分類, whether there is a recommendation, the rule
// the 理由 names, whether the person has answered) and questions.md is a view
// rendered from it (`bdd.mjs questions sync`). Without the JSON file nothing
// changes: questions.md is read as before, and `bdd.mjs questions migrate`
// makes the JSON from it. The survey (Q) and design (D) questions still live
// in their Markdown; only the R questions moved, because they are not part of
// an approval hash and only the orchestrator writes them.
import fs from 'node:fs';
import path from 'node:path';

export const QUESTIONS_JSON = 'migration/questions.json';
export const QUESTIONS_MD = 'migration/questions.md';

const RECOMMENDATION_KINDS = ['recommended', 'none'];
const RULE_KINDS = ['rule', 'off', 'none'];
const ANSWER_STATES = ['open', 'answered'];
const ENTRY_KEYS = ['id', 'title', 'category', 'question', 'evidence', 'recommendation', 'reason', 'rule', 'searched', 'answer'];
const TEXT_KEYS = ['title', 'category', 'question', 'evidence', 'reason', 'searched'];

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// What is wrong with a parsed questions.json: [] when it may be used. The
// completeness of a question (a 推奨, a 理由, a 根拠 naming a file, the rule
// for its 分類) is not checked here: adviceProblems / ruleProblems in bdd.mjs
// check it the same way for both shapes. This checks the shape itself, so a
// typo in a field name or an enum is a clear error instead of a question
// silently read as something else.
export function validateQuestionsJson(data) {
  const where = QUESTIONS_JSON;
  if (!isObject(data)) return [`${where} is not a JSON object; fix it, or delete it and run \`bdd.mjs questions migrate\` to make it again from ${QUESTIONS_MD}`];
  const problems = [];
  for (const key of Object.keys(data)) if (!['kind', 'version', 'questions'].includes(key)) problems.push(`${where}: unknown field "${key}" (kind, version and questions are the fields)`);
  if (data.kind !== 'spec-relay-questions') problems.push(`${where}: "kind" is not "spec-relay-questions"`);
  if (data.version !== 1) problems.push(`${where}: "version" is not 1 (this kit reads version 1)`);
  if (!Array.isArray(data.questions)) { problems.push(`${where}: "questions" is not a list`); return problems; }
  const ids = new Set();
  data.questions.forEach((q, i) => {
    const at = `${where} questions[${i}]${isObject(q) && typeof q.id === 'string' ? ` (${q.id})` : ''}`;
    if (!isObject(q)) { problems.push(`${at} is not an object`); return; }
    for (const key of Object.keys(q)) if (!ENTRY_KEYS.includes(key)) problems.push(`${at}: unknown field "${key}" (${ENTRY_KEYS.join(', ')} are the fields)`);
    if (typeof q.id !== 'string' || !/^R\d+$/.test(q.id)) problems.push(`${at}: "id" is not an R number (R1, R2, ...)`);
    else if (ids.has(q.id)) problems.push(`${at}: the id ${q.id} is there twice; R numbers are never reused`);
    else ids.add(q.id);
    for (const key of TEXT_KEYS) if (typeof q[key] !== 'string') problems.push(`${at}: "${key}" is not text`);
    const rec = q.recommendation;
    if (!isObject(rec) || !RECOMMENDATION_KINDS.includes(rec.kind) || typeof rec.text !== 'string' || Object.keys(rec).some((k) => !['kind', 'text'].includes(k))) {
      problems.push(`${at}: "recommendation" is not { "kind": "recommended" | "none", "text": "..." } ("none" is 推奨なし, said in the reason)`);
    }
    const rule = q.rule;
    if (rule !== null && rule !== undefined) {
      const idsOk = isObject(rule) && Array.isArray(rule.ids) && rule.ids.every((id) => typeof id === 'string' && id.trim());
      if (!isObject(rule) || !RULE_KINDS.includes(rule.kind) || Object.keys(rule).some((k) => !['kind', 'ids'].includes(k)) || (rule.kind === 'none' ? rule.ids !== undefined && !(Array.isArray(rule.ids) && !rule.ids.length) : !idsOk || !rule.ids.length)) {
        problems.push(`${at}: "rule" is not null, { "kind": "rule", "ids": ["<決まりの番号>"] }, { "kind": "off", "ids": [...] } or { "kind": "none" }`);
      }
    }
    const answer = q.answer;
    if (!isObject(answer) || !ANSWER_STATES.includes(answer.state) || typeof answer.text !== 'string' || Object.keys(answer).some((k) => !['state', 'text'].includes(k))) {
      problems.push(`${at}: "answer" is not { "state": "open" | "answered", "text": "..." }`);
    } else if (answer.state === 'answered' && !answer.text.trim()) {
      problems.push(`${at}: the answer is "answered" but its text is empty; write the person's answer, or make it "open"`);
    }
  });
  return problems;
}

// The 理由 as a person reads it: the rule it names first, as in the Markdown.
export function reasonText(q) {
  const rule = q.rule;
  if (!rule) return q.reason ?? '';
  const prefix = rule.kind === 'none' ? '決まりなし：' : rule.kind === 'off' ? `決まりから外す（${rule.ids.join('、')}）：` : `決まり ${rule.ids.join('、')}：`;
  return `${prefix}${q.reason ?? ''}`;
}

// One JSON entry in the shape bdd.mjs and canvas.mjs already use for a
// question read from Markdown, plus the structured fields themselves
// (recommendationKind, rule, answerState) so the checks read the enums
// instead of guessing them from the words.
export function questionObject(q) {
  const none = q.recommendation.kind === 'none';
  return {
    heading: `${q.id}${q.category ? ` ${q.category}` : ''}${q.title ? `：${q.title}` : ''}`,
    example: false,
    id: q.id,
    category: q.category,
    question: q.question,
    evidence: q.evidence,
    recommendation: none ? (q.recommendation.text.trim() ? `なし（${q.recommendation.text.trim()}）` : 'なし') : q.recommendation.text,
    recommendationKind: q.recommendation.kind,
    reason: reasonText(q),
    rule: q.rule ?? null,
    searched: q.searched,
    answer: q.answer.state === 'answered' ? q.answer.text : '（未回答）',
    answerState: q.answer.state,
  };
}

// The running questions of a repository: { source: 'json' | 'markdown',
// questions, problems }. The JSON file, when there, wins over the Markdown
// view; a broken one is a problem, never a silent fall back to the view
// (the view may be older than the answers the JSON holds).
export function loadRunningQuestions(root, parseMarkdown) {
  const file = path.join(root, QUESTIONS_JSON);
  if (!fs.existsSync(file)) {
    let text = null;
    try { text = fs.readFileSync(path.join(root, QUESTIONS_MD), 'utf8'); } catch { /* no questions yet */ }
    return { source: 'markdown', questions: parseMarkdown(text) ?? [], problems: [] };
  }
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (error) {
    return { source: 'json', questions: [], problems: [`${QUESTIONS_JSON} is not JSON (${error.message}); fix it by hand, or delete it and run \`bdd.mjs questions migrate\` to make it again from ${QUESTIONS_MD} (answers written only in the JSON would be lost)`] };
  }
  const problems = validateQuestionsJson(data);
  if (problems.length) return { source: 'json', questions: [], problems };
  return { source: 'json', questions: data.questions.map(questionObject), problems: [] };
}

// questions.md as a view of the JSON: the same shape the template asks for,
// so a person (and the legacy reading) sees the questions as before.
export function renderQuestionsMarkdown(data) {
  const lines = [
    '# 進行中の質問',
    '',
    '<!-- spec-relay: このファイルは migration/questions.json から作った表示です（bdd.mjs questions sync）。質問の追加・推奨・答えは questions.json に書き、ここは直接直しません（直しても次の sync で上書きされます）。questions.json がないリポジトリでは、このファイル自体が正です。 -->',
    '',
    '## 進行中の質問',
    '',
  ];
  for (const q of data.questions) {
    const o = questionObject(q);
    lines.push(
      `### ${o.heading}`,
      '',
      `- **分類**：${q.category}`,
      `- **質問**：${q.question}`,
      `- **根拠**：${q.evidence}`,
      `- **推奨**：${o.recommendation}`,
      `- **理由**：${o.reason}`,
      `- **探したこと**：${q.searched}`,
      `- **答え**：${o.answer}`,
      '',
    );
  }
  return `${lines.join('\n')}`;
}

export function writeQuestionsJson(root, data) {
  fs.mkdirSync(path.join(root, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(root, QUESTIONS_JSON), `${JSON.stringify(data, null, 2)}\n`);
}

// Make the Markdown view again from the JSON: { code, problems }.
export function syncQuestionsMarkdown(root) {
  const file = path.join(root, QUESTIONS_JSON);
  if (!fs.existsSync(file)) return { code: 1, problems: [`${QUESTIONS_JSON} is not there; ${QUESTIONS_MD} is the record as it is (run \`bdd.mjs questions migrate\` to move the structured fields into JSON)`] };
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (error) {
    return { code: 1, problems: [`${QUESTIONS_JSON} is not JSON (${error.message}); fix it by hand before syncing`] };
  }
  const problems = validateQuestionsJson(data);
  if (problems.length) return { code: 1, problems };
  fs.mkdirSync(path.join(root, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(root, QUESTIONS_MD), renderQuestionsMarkdown(data));
  return { code: 0, problems: [], count: data.questions.length };
}
