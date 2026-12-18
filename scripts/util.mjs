// @ts-check
// Small helpers the kit's scripts share. doctor.mjs does not use this file:
// it must still explain a broken kit (and an old Node.js) on its own, so it
// keeps its copies and imports nothing but Node.js itself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A path with forward slashes, as records and messages name files.
 * @param {unknown} p @returns {string} */
export const posix = (p) => String(p).split(path.sep).join('/').replace(/\\/g, '/');

const ESCAPES = /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });
/** Text for HTML, in text and in attribute values alike.
 * @param {unknown} s @returns {string} */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Whether the module at `importMetaUrl` is the program Node.js was started with.
 * @param {string} importMetaUrl @returns {boolean} */
export function invokedDirectly(importMetaUrl) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(importMetaUrl)); } catch { return false; }
}

/** An environment value by name; Windows names are case-insensitive.
 * @param {NodeJS.ProcessEnv} env @param {string} name @returns {string} */
export function envValue(env, name) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? '' : env[key] ?? '';
}
