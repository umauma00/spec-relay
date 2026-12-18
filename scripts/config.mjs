// The settings of a migration, in migration/kit.json of the repository being
// migrated. setup.mjs writes the file; the person may change the values later.
//
//   {
//     "kit": "0.90.0",                 the kit version that last set the repository up
//     "sourceRoot": "legacy",          the existing code, read-only for every agent ("." = the repository)
//     "targetRoot": "app",             where the new code goes
//     "sourceLanguage": "PHP 5.6", "targetLanguage": "TypeScript",
//     "language": "ja",                the language of the documents and of the review pages
//     "parallel": 4,                   how many subagents run at once
//     "models": { "analyst": "session", "checker": "session", "implementer": "session" },
//     "hooks": "off",                  "on": the kit's hook denies the edits SAFEGUARDS lists
//     "oldSystem": "unknown"           whether a test copy of the old system runs: "runs",
//                                      "partly", "none" or "unknown" (asked first, at setup)
//   }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KIT_VERSION = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'package.json'), 'utf8')).version;
export const CONFIG = 'migration/kit.json';
export const ROLES = ['analyst', 'checker', 'implementer'];
export const DEFAULTS = { sourceRoot: '.', targetRoot: '', sourceLanguage: '', targetLanguage: '', language: 'ja', parallel: 4, models: { analyst: 'session', checker: 'session', implementer: 'session' }, hooks: 'off', oldSystem: 'unknown' };
// What the person said about running the old system (a test copy, never production).
export const OLD_SYSTEM = ['runs', 'partly', 'none', 'unknown'];

// The settings with defaults for what is missing, or null when the repository
// was not set up (no migration/kit.json, or a file that is not JSON).
export function readConfig(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, CONFIG), 'utf8'); } catch { return null; }
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  return { ...DEFAULTS, ...data, models: { ...DEFAULTS.models, ...(data.models ?? {}) } };
}

// The repository at or above `start` that spec-relay set up, or null.
export function findRoot(start) {
  for (let dir = path.resolve(start || '.'); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, CONFIG))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

export const hooksOn = (config) => /^(on|true|yes|enforce)$/i.test(String(config?.hooks ?? '').trim());
export const posix = (p) => String(p).split(path.sep).join('/').replace(/\\/g, '/');
// A folder setting as a repository-relative path without ./ and trailing slashes ('' for the repository itself).
export const folder = (value) => posix(String(value ?? '').trim()).replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/^\.$/, '');
