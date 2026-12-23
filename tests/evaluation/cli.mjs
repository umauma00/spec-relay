import { readFileSync } from 'node:fs';
import { aggregate, summary, validate } from './scoring.mjs';

export function run(paths, output = console) {
  try {
    if (!paths.length) throw new Error('使い方 node tests/evaluation/score.mjs 記録.json ...');
    const rows = aggregate(paths.map((path) => {
      try {
        const record = JSON.parse(readFileSync(path, 'utf8'));
        validate(record);
        return record;
      } catch (error) {
        throw new Error(`${path}  ${error.message}`);
      }
    }));
    output.log(summary(rows));
    const failures = rows.filter((row) => row.taskId === '合計').reduce((sum, row) => sum + row.falseCompletions, 0);
    if (failures) {
      output.error(`採用基準未達（誤った完了 合計 ${failures} 件）`);
      return 2;
    }
    return 0;
  } catch (error) {
    output.error(error.message);
    return 1;
  }
}
