import { readFileSync } from 'node:fs';

const tasks = JSON.parse(readFileSync(new URL('./tasks.json', import.meta.url), 'utf8'));
const metrics = {
  faults: { detected: '検出', total: '誤実装数' },
  independent: { passed: '合格', evaluable: '評価可能', needsCorrection: '評価データ要修正' },
  analysis: { necessaryChecks: '必要な検証項目', addedExamples: '追加例', defects: '発見した不具合' },
  review: { falsePositives: '誤検出', needsReview: '要確認', personMinutes: '確認人分', rerunMinutes: '再実行分', requests: '利用回数' },
  coverage: { read: '読取', unsupported: '未対応', failed: '失敗', excluded: '意図した除外' },
};

function requireValue(ok, path) {
  if (!ok) throw new Error(`${path} が未記入または不正です`);
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateTask(result, task) {
  const id = task.id;
  requireValue(count(result.falseCompletions), `${id}.falseCompletions`);
  requireValue(nonempty(result.failureReasons), `${id}.failureReasons`);
  for (const [group, fields] of Object.entries(metrics)) {
    for (const key of Object.keys(fields)) {
      requireValue(count(result[group]?.[key]), `${id}.${group}.${key}`);
    }
  }
  const { independent, faults } = result;
  requireValue(independent.passed <= independent.evaluable, `${id}.independent.passed`);
  const names = Object.keys(task.faults);
  requireValue(faults.total === names.length && Object.keys(faults.details ?? {}).length === names.length, `${id}.faults.total/details`);
  for (const name of names) {
    requireValue(['検出', '未検出', '未試験'].includes(faults.details[name]), `${id}.faults.details.${name}`);
  }
  requireValue(faults.detected === names.filter((name) => faults.details[name] === '検出').length, `${id}.faults.detected`);
}

export function validate(record) {
  requireValue(record?.kind === 'spec-relay-evaluation', 'kind');
  requireValue(record.schemaVersion === 1, 'schemaVersion');
  requireValue(['A', 'B', 'C'].includes(record.condition), 'condition');
  requireValue([1, 2, 3].includes(record.trial), 'trial');
  const { startedAt, environment, limits, resume } = record;
  requireValue(nonempty(startedAt) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(startedAt)
    && Number.isFinite(Date.parse(startedAt)) && new Date(startedAt).toISOString() === startedAt.replace('Z', '.000Z'), 'startedAt');
  for (const key of ['model', 'reasoning', 'kitRevision', 'os']) {
    requireValue(nonempty(environment?.[key]), `environment.${key}`);
  }
  requireValue(['CLI', 'VS Code'].includes(environment.copilot), 'environment.copilot');
  for (const key of ['minutes', 'requests', 'elapsedMinutes']) {
    requireValue(count(limits?.[key]) && (key === 'elapsedMinutes' || limits[key] > 0), `limits.${key}`);
  }
  requireValue(limits.timeReached === (limits.elapsedMinutes >= limits.minutes), 'limits.timeReached');
  requireValue(typeof resume?.switched === 'boolean', 'resume.switched');
  requireValue((resume.switched ? ['可', '不可', '未確認'] : ['対象外']).includes(resume.result), 'resume.result');
  requireValue(Array.isArray(record.tasks) && record.tasks.length === tasks.length, 'tasks');
  let requests = 0;
  for (const task of tasks) {
    const result = record.tasks.find((item) => item?.taskId === task.id);
    requireValue(result, `tasks.taskId (${task.id})`);
    validateTask(result, task);
    requests += result.review.requests;
  }
  requireValue(limits.usageReached === (requests >= limits.requests), 'limits.usageReached');
}

export function aggregate(records) {
  const seen = new Set();
  const groups = new Map();
  for (const record of records) {
    validate(record);
    const { condition, trial, limits, environment } = record;
    const key = `${environment.copilot} ${condition}${trial}`;
    if (seen.has(key)) throw new Error(`試行が重複しています（${key}）`);
    seen.add(key);
    for (const taskId of [...tasks.map((task) => task.id), '合計']) {
      const results = taskId === '合計' ? record.tasks : record.tasks.filter((item) => item.taskId === taskId);
      const group = `${environment.copilot} ${condition} ${taskId}`;
      if (!groups.has(group)) {
        groups.set(group, { copilot: environment.copilot, condition, taskId, trials: 0, limited: 0, falseCompletions: 0 });
      }
      const row = groups.get(group);
      row.trials++;
      if (limits.timeReached || limits.usageReached) row.limited++;
      for (const result of results) {
        row.falseCompletions += result.falseCompletions;
        for (const [section, fields] of Object.entries(metrics)) {
          for (const field of Object.keys(fields)) {
            row[field] = (row[field] ?? 0) + result[section][field];
          }
        }
      }
      row.detectionRate = row.total ? row.detected / row.total : null;
      row.passRate = row.evaluable ? row.passed / row.evaluable : null;
    }
  }
  return [...groups.values()];
}

export function summary(rows) {
  const labels = {
    copilot: '形態', condition: '条件', taskId: '課題', trials: '試行数', limited: '上限到達',
    falseCompletions: '誤った完了', ...Object.assign({}, ...Object.values(metrics)),
    detectionRate: '検出率', passRate: '合格率',
  };
  return [
    Object.values(labels).join('\t'),
    ...rows.map((row) => Object.keys(labels).map((key) => {
      if (!key.endsWith('Rate')) return row[key];
      return row[key] === null ? '—' : `${(row[key] * 100).toFixed(1)}%`;
    }).join('\t')),
  ].join('\n');
}
