// @ts-check
// The settings of a migration, in migration/kit.json of the repository being
// migrated. setup.mjs writes the file; the person may change the values later.
//
//   {
//     "kit": "0.90.0",                 the kit version that last set the repository up
//     "sourceRoot": "legacy",          the existing code, read-only for every agent ("." = the repository)
//     "targetRoot": "app",             where the new code goes
//     "sourceLanguage": "PHP 5.6", "targetLanguage": "TypeScript",
//     "language": "ja",                default display language for doctor (--lang overrides);
//                                      templates, HTML pages, canvas, finish.md and Gherkin are currently Japanese only
//     "parallel": 4,                   how many subagents run at once
//     "models": { "analyst": "session", "checker": "session", "reviewer": "session", "implementer": "session" },
//                                      the model each subagent role runs on ("session": not named in the
//                                      call, so Copilot's own choice: /subagents, else the session's model)
//     "efforts": { "analyst": "session", "checker": "session", "reviewer": "high", "implementer": "session" },
//                                      the reasoning effort of each role ("session" likewise)
//     "hooks": "off",                  "on": the kit's hook denies the edits SAFEGUARDS lists
//     "oldSystem": "unknown"           whether a test copy of the old system runs: "runs",
//                                      "partly", "none" or "unknown" (asked first, at setup)
//   }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { posix } from './util.mjs';

export { posix };

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KIT_VERSION = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'package.json'), 'utf8')).version;
export const CONFIG = 'migration/kit.json';
// The subagent roles, each an agent of com.github.copilot/agents/spec-relay-<role>.agent.md.
export const ROLES = ['analyst', 'checker', 'reviewer', 'implementer'];
/** @param {string} value @returns {Record<string, string>} */
const each = (value) => Object.fromEntries(ROLES.map((role) => [role, value]));
export const DEFAULTS = { sourceRoot: '.', targetRoot: '', sourceLanguage: '', targetLanguage: '', language: 'ja', parallel: 4, models: each('session'), efforts: { ...each('session'), reviewer: 'high' }, hooks: 'off', oldSystem: 'unknown' };
// Reasoning efforts a model may offer; a model that lacks the one asked for runs on its own default.
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// What the person said about running the old system (a test copy, never production).
export const OLD_SYSTEM = ['runs', 'partly', 'none', 'unknown'];

// What is in migration/kit.json: { data }, { problem } when the file is there
// but does not hold settings, or {} when there is none (not set up yet).
/** @param {string} root @returns {{ data?: any, problem?: string }} */
function loadConfig(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, CONFIG), 'utf8'); } catch (error) {
    return /** @type {any} */ (error).code === 'ENOENT' ? {} : { problem: `${CONFIG} cannot be read (${/** @type {Error} */ (error).message})` };
  }
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' && !Array.isArray(data) ? { data } : { problem: `${CONFIG} does not hold the settings ({ ... })` };
  } catch (error) { return { problem: `${CONFIG} is not valid JSON (${/** @type {Error} */ (error).message}); a backslash in a path is written as / or \\\\` }; }
}

// The settings with defaults for what is missing, or null when there are none
// to read; configProblem says when that is because the file is broken.
/** @param {string} root @returns {any} */
export function readConfig(root) {
  const { data } = loadConfig(root);
  return data ? withRoles({ ...DEFAULTS, ...data }) : null;
}
/** @param {string} root @returns {string | null} */
export const configProblem = (root) => loadConfig(root).problem ?? null;

// The settings with a model and an effort for every role: what kit.json holds,
// the defaults for what it lacks (a kit.json made before 0.98.0 has no
// reviewer and no efforts). A value that is not text counts as missing.
/** @param {any} config @returns {any} */
export function withRoles(config) {
  /** @param {any} saved @param {Record<string, string>} defaults @returns {Record<string, string>} */
  const fill = (saved, defaults) => Object.fromEntries(ROLES.map((role) => {
    const value = saved && typeof saved === 'object' && typeof saved[role] === 'string' ? saved[role].trim() : '';
    return [role, !value ? defaults[role] : value.toLowerCase() === 'session' ? 'session' : value];
  }));
  const efforts = fill(config.efforts, DEFAULTS.efforts);
  for (const role of ROLES) efforts[role] = efforts[role].toLowerCase();
  return { ...config, models: fill(config.models, DEFAULTS.models), efforts };
}

// The repository at or above `start` that spec-relay set up, or null.
/** @param {string} [start] @returns {string | null} */
export function findRoot(start) {
  for (let dir = path.resolve(start || '.'); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, CONFIG))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/** @param {{ hooks?: unknown } | null | undefined} config @returns {boolean} */
export const hooksOn = (config) => /^(on|true|yes|enforce)$/i.test(String(config?.hooks ?? '').trim());
// A folder setting as a repository-relative path without ./ and trailing slashes ('' for the repository itself).
/** @param {unknown} value @returns {string} */
export const folder = (value) => posix(String(value ?? '').trim()).replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/^\.$/, '');
