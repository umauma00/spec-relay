import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

const made = [];
// Retries cover files a virus scanner or indexer still holds open on Windows.
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

export function tempDir(prefix = 'spec-relay-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export function write(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

export function quiet(fn) {
  const { log, error } = console;
  console.log = () => {}; console.error = () => {};
  try { return fn(); } finally { console.log = log; console.error = error; }
}

export const crlf = (text) => text.replace(/\r?\n/g, '\r\n');

// A repository that setup.mjs set up, without installing anything: the
// settings file and the folders the kit's scripts look for.
export function setUpRepo(settings = {}) {
  const dir = tempDir();
  write(dir, 'migration/kit.json', `${JSON.stringify({ kit: '0.90.0', sourceRoot: '.', targetRoot: 'app', sourceLanguage: 'PHP', targetLanguage: 'TypeScript', language: 'ja', parallel: 4, models: { analyst: 'session', checker: 'session', implementer: 'session' }, hooks: 'off', ...settings }, null, 2)}\n`);
  return dir;
}
