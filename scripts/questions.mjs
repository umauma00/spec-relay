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

export const HEADING_ID = /^(R\d+)(?=$|[\s：:])/;
export const QUESTIONS_JSON = 'migration/questions.json';
export const QUESTIONS_MD = 'migration/questions.md';
export const QUESTIONS_VIEW_COMMENT = '<!-- spec-relay: このファイルは migration/questions.json から作った表示です（bdd.mjs questions sync）。質問の追加・推奨・答えは questions.json に書き、ここは直接直しません（直しても次の sync で上書きされます）。questions.json がないリポジトリでは、このファイル自体が正です。 -->';

const RECOMMENDATION_KINDS = ['recommended', 'none'];
const RULE_KINDS = ['rule', 'off', 'none'];
const ANSWER_STATES = ['open', 'answered'];
const ENTRY_KEYS = ['id', 'title', 'category', 'question', 'evidence', 'recommendation', 'reason', 'rule', 'searched', 'answer'];
const TEXT_KEYS = ['title', 'category', 'question', 'evidence', 'reason', 'searched'];

export const isUnansweredText = (answer) => answer === null || answer === undefined || /^(?:[（(]未回答[)）])?$/.test(String(answer).trim());

// Whether a question still waits for the person's answer: JSON questions say
// so in answerState (so an answered text of "（未回答）" stays answered);
// Markdown questions fall back to inspecting the 答え words.
export const isOpenQuestion = (q) => (q?.answerState ? q.answerState !== 'answered' : isUnansweredText(q?.answer));

// Escape text for the Markdown view so stray HTML comments cannot swallow
// later questions when read by legacy Markdown parsing.
const escapeViewText = (s) => String(s ?? '').replace(/\r\n|\r/g, '\n').replace(/<!--/g, '&lt;!--');
const singleLine = (s) => escapeViewText(s).replace(/\n+/g, ' ').trim();
// Indent continuation lines by two spaces so lines starting with ###, ##, or
// "- **答え**：" stay inside the same bullet in both display and legacy parsing.
const formatField = (s) => escapeViewText(s).split('\n').map((line, i) => (i === 0 ? line : line ? `  ${line}` : '')).join('\n');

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
  const idNumbers = new Set();
  data.questions.forEach((q, i) => {
    const at = `${where} questions[${i}]${isObject(q) && typeof q.id === 'string' ? ` (${q.id})` : ''}`;
    if (!isObject(q)) { problems.push(`${at} is not an object`); return; }
    for (const key of Object.keys(q)) if (!ENTRY_KEYS.includes(key)) problems.push(`${at}: unknown field "${key}" (${ENTRY_KEYS.join(', ')} are the fields)`);
    if (typeof q.id !== 'string' || !/^R[1-9]\d*$/.test(q.id)) {
      problems.push(`${at}: "id" is not an R number starting at R1 with no leading zeros (R1, R2, ...)`);
      if (typeof q.id === 'string' && /^R\d+$/.test(q.id)) {
        const norm = q.id.slice(1).replace(/^0+/, '') || '0';
        if (norm !== '0') {
          if (idNumbers.has(norm)) problems.push(`${at}: the id number ${norm} is there twice (${q.id}); R numbers are never reused`);
          else idNumbers.add(norm);
        }
      }
    } else {
      const norm = q.id.slice(1);
      if (ids.has(q.id) || idNumbers.has(norm)) problems.push(`${at}: the id ${q.id} is there twice; R numbers are never reused`);
      else { ids.add(q.id); idNumbers.add(norm); }
    }
    for (const key of TEXT_KEYS) if (typeof q[key] !== 'string') problems.push(`${at}: "${key}" is not text`);
    const rec = q.recommendation;
    if (!isObject(rec) || !RECOMMENDATION_KINDS.includes(rec.kind) || typeof rec.text !== 'string' || Object.keys(rec).some((k) => !['kind', 'text'].includes(k))) {
      problems.push(`${at}: "recommendation" is not { "kind": "recommended" | "none", "text": "..." } ("none" is 推奨なし, said in the reason)`);
    }
    const rule = q.rule;
    if (rule !== null && rule !== undefined) {
      const ruleShapeOk = isObject(rule) && RULE_KINDS.includes(rule.kind) && Object.keys(rule).every((k) => k === 'kind' || k === 'ids');
      if (!ruleShapeOk) {
        problems.push(`${at}: "rule" is not null, { "kind": "rule", "ids": ["<決まりの番号>"] }, { "kind": "off", "ids": [...] } or { "kind": "none" }`);
      } else if (rule.kind === 'none') {
        if (rule.ids !== undefined && !(Array.isArray(rule.ids) && !rule.ids.length)) {
          problems.push(`${at}: "rule" is not null, { "kind": "rule", "ids": ["<決まりの番号>"] }, { "kind": "off", "ids": [...] } or { "kind": "none" }`);
        }
      } else if (!Array.isArray(rule.ids) || !rule.ids.length || !rule.ids.every((id) => typeof id === 'string' && id.length > 0 && !/\s/.test(id))) {
        problems.push(`${at}: "rule" is not null, { "kind": "rule", "ids": ["<決まりの番号>"] }, { "kind": "off", "ids": [...] } or { "kind": "none" } (rule.ids entries must be non-empty strings without whitespace)`);
      } else {
        const seen = new Set();
        const dups = [];
        for (const id of rule.ids) {
          const key = id.normalize('NFKC');
          if (seen.has(key)) dups.push(id);
          else seen.add(key);
        }
        if (dups.length) problems.push(`${at}: "rule.ids" has duplicate id(s): ${dups.join(', ')}`);
      }
    }
    const answer = q.answer;
    if (!isObject(answer) || !ANSWER_STATES.includes(answer.state) || typeof answer.text !== 'string' || Object.keys(answer).some((k) => !['state', 'text'].includes(k))) {
      problems.push(`${at}: "answer" is not { "state": "open" | "answered", "text": "..." }`);
    } else if (answer.state === 'answered' && !answer.text.trim()) {
      problems.push(`${at}: the answer is "answered" but its text is empty; write the person's answer, or make it "open"`);
    } else if (answer.state === 'open' && answer.text.trim()) {
      problems.push(`${at}: the answer is "open" but its text is not empty; clear "text", or make "state" "answered"`);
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
  const category = singleLine(q.category);
  const title = singleLine(q.title);
  return {
    heading: `${q.id}${category ? ` ${category}` : ''}${title ? `：${title}` : ''}`,
    example: false,
    id: q.id,
    category,
    question: q.question,
    evidence: q.evidence,
    recommendation: none ? (q.recommendation.text.trim() ? `なし（${q.recommendation.text.trim()}）` : 'なし') : q.recommendation.text,
    recommendationKind: q.recommendation.kind,
    reason: reasonText(q),
    // Keep the unprefixed reason so adviceProblems checks the body itself
    // instead of letting a rule prefix count as a filled reason.
    reasonBody: q.reason ?? '',
    rule: q.rule ?? null,
    searched: q.searched,
    answer: q.answer.state === 'answered' ? q.answer.text : '（未回答）',
    answerState: q.answer.state,
  };
}

// Separate filesystem read errors (EISDIR, EACCES, ...) from JSON parse errors.
function readQuestionsJsonFile(root, actionHint) {
  const file = path.join(root, QUESTIONS_JSON);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { data: null, problems: [`${QUESTIONS_JSON} could not be read (${error.code ? `${error.code}: ` : ''}${error.message}); fix the path or permissions${actionHint}`] };
  }
  try {
    return { data: JSON.parse(raw.replace(/^\uFEFF/, '')), problems: [] };
  } catch (error) {
    return { data: null, problems: [`${QUESTIONS_JSON} is not JSON (${error.message}); fix it by hand${actionHint}`] };
  }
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
  const read = readQuestionsJsonFile(root, `, or delete it and run \`bdd.mjs questions migrate\` to make it again from ${QUESTIONS_MD} (answers written only in the JSON would be lost)`);
  if (read.problems.length) return { source: 'json', questions: [], problems: read.problems };
  const problems = validateQuestionsJson(read.data);
  if (problems.length) return { source: 'json', questions: [], problems };
  // The view must say what the record says: an answer written only into the
  // Markdown would otherwise be ignored here and overwritten by the next sync.
  let view = null;
  try { view = fs.readFileSync(path.join(root, QUESTIONS_MD), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); } catch { /* no view yet */ }
  const drift = view !== null && view.trimEnd() !== renderQuestionsMarkdown(read.data).trimEnd()
    ? [`${QUESTIONS_MD} differs from ${QUESTIONS_JSON}, which is the record: write the change (an answer, a new question) into ${QUESTIONS_JSON}, then run \`bdd.mjs questions sync\` to make ${QUESTIONS_MD} again`]
    : [];
  return { source: 'json', questions: read.data.questions.map(questionObject), problems: drift };
}

// questions.md as a view of the JSON: the same shape the template asks for,
// so a person (and the legacy reading) sees the questions as before.
export function renderQuestionsMarkdown(data) {
  const lines = [
    '# 進行中の質問',
    '',
    QUESTIONS_VIEW_COMMENT,
    '',
    '## 進行中の質問',
    '',
  ];
  for (const q of data.questions) {
    const o = questionObject(q);
    lines.push(
      `### ${o.heading}`,
      '',
      `- **分類**：${formatField(o.category)}`,
      `- **質問**：${formatField(q.question)}`,
      `- **根拠**：${formatField(q.evidence)}`,
      `- **推奨**：${formatField(o.recommendation)}`,
      `- **理由**：${formatField(o.reason)}`,
      `- **探したこと**：${formatField(q.searched)}`,
      `- **答え**：${formatField(o.answer)}`,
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
  const read = readQuestionsJsonFile(root, ' before syncing');
  if (read.problems.length) return { code: 1, problems: read.problems };
  const problems = validateQuestionsJson(read.data);
  if (problems.length) return { code: 1, problems };
  fs.mkdirSync(path.join(root, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(root, QUESTIONS_MD), renderQuestionsMarkdown(read.data));
  return { code: 0, problems: [], count: read.data.questions.length };
}

// migration/questions.md 「進行中の質問」: the person's decisions while the features are built.
export function runningQuestions(text) { return questionsIn(text, '進行中の質問'); }
// The running questions of a repository, from migration/questions.json when
// it is there (the structured fields' source of truth), else from
// questions.md as before: { source, questions, problems } (scripts/questions.mjs).
export function runningQuestionsFrom(root) { return loadRunningQuestions(root, runningQuestions); }
export function questionsIn(text, title) {
  const plain = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  // Every such section counts (one appended twice must not hide its questions).
  const sections = [...plain.matchAll(new RegExp(`^##[ \\t]*${title}[^\\n]*(?:\\n|$)([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))`, 'gm'))].map((m) => m[1]);
  if (!sections.length) return null;
  const fields = (block) => {
    const out = Object.create(null);
    let name = null;
    for (const line of block.split('\n')) {
      const m = line.match(/^[-*][ \t]*(?:\*\*)?([^*：:]+?)(?:\*\*)?[ \t]*[：:](.*)$/);
      // A field written twice: the first wins, unless it was left empty or （未回答）.
      if (m) { name = m[1].trim(); if (out[name] === undefined || isUnansweredText(out[name])) out[name] = m[2].replace(/\*\*/g, '').trim(); continue; }
      if (/^\S/.test(line)) { name = null; continue; }
      // An indented line goes on with the field above it (a nested bullet too).
      if (name !== null && line.trim() && out[name] !== undefined) out[name] = `${out[name]} ${line.trim().replace(/^[-*][ \t]*/, '')}`.trim();
    }
    return out;
  };
  return sections.flatMap((text) => [...text.matchAll(/^###[ \t]*(?!#)(.+)\n?([\s\S]*?)(?=^###(?!#)|(?![\s\S]))/gm)]).map(([, heading, block]) => {
    const f = fields(block);
    return { heading: heading.trim(), example: /[（(]例[)）]/.test(heading), category: f.分類 ?? '', question: f.質問 ?? '', evidence: f.根拠 ?? '', recommendation: f.推奨 ?? '', reason: f.理由 ?? '', searched: f.探したこと ?? '', answer: f.答え ?? null };
  });
}
