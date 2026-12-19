// @ts-check
// Finds and runs command line tools (npm, git, the Copilot CLI, toolchains)
// without a shell, for setup.mjs and doctor.mjs. On Windows a tool's .cmd shim
// needs cmd.exe, which looks in the current folder before PATH and cannot work
// in a network (UNC) folder, so an npm shim runs as `node <its script>` instead.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { envValue } from './util.mjs';

/**
 * How to run a found tool: the command, arguments that go before the
 * caller's, and, for a Windows .cmd shim that has no script to run
 * directly, the batch file cmd.exe must run.
 * @typedef {{ command: string, prefixArgs: string[], batch?: string }} Launch
 */

// Finds a command line tool without a shell. Returns { command, prefixArgs,
// batch? } or null when it is not found on Windows (elsewhere the plain name is
// returned and a missing tool shows as notFound when it runs). On Windows,
// `<name>.exe` runs directly, and an npm shim `<name>.cmd` runs as
// `node <dir>/node_modules/<npmScript>` when `npmScript` names the package's
// script. `extraDirs` are searched after PATH.
/** @param {string} name
 * @param {{ npmScript?: string, extraDirs?: string[], platform?: string, env?: NodeJS.ProcessEnv, exists?: (p: string) => boolean }} [options]
 * @returns {Launch | null} */
export function findCommand(name, { npmScript, extraDirs = [], platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  if (platform !== 'win32') return { command: name, prefixArgs: [] };
  const win = path.win32;
  const dirs = [...envValue(env, 'PATH').split(';'), ...extraDirs]
    .map((dir) => (dir || '').trim().replace(/^"(.*)"$/, '$1'))
    // Relative PATH entries would resolve inside the repository being migrated.
    .filter((dir) => dir && win.isAbsolute(dir));
  let batch = null;
  for (const dir of dirs) {
    const exe = win.join(dir, `${name}.exe`);
    if (exists(exe)) return { command: exe, prefixArgs: [] };
    const cmd = win.join(dir, `${name}.cmd`);
    if (!exists(cmd)) continue;
    const script = npmScript && win.join(dir, 'node_modules', ...npmScript.split('/'));
    if (script && exists(script)) return { command: process.execPath, prefixArgs: [script] };
    batch ??= cmd;
  }
  if (batch) return { command: envValue(env, 'ComSpec') || 'cmd.exe', prefixArgs: [], batch };
  return null;
}

const SAFE_BATCH_ARG = /^[A-Za-z0-9_.@=:\\/-]+$/;

// Runs `<launch> <args>` and returns spawnSync's result, or { notFound: true }.
// `hint` says how to install a version that needs no cmd.exe.
/** @param {Launch | null} launch @param {string[]} args
 * @param {import('node:child_process').SpawnSyncOptions} [options] @param {string} [hint]
 * @returns {import('node:child_process').SpawnSyncReturns<string> & { notFound?: boolean }} */
export function runCommand(launch, args, options = {}, hint = '') {
  if (!launch) return /** @type {any} */ ({ notFound: true, status: null, stdout: '', stderr: '' });
  const base = /** @type {import('node:child_process').SpawnSyncOptionsWithStringEncoding} */ ({ encoding: 'utf8', windowsHide: true, ...options, shell: false });
  const instead = hint ? ` Install it with "${hint}".` : '';
  if (launch.batch) {
    const rawCwd = options.cwd ?? process.cwd();
    const cwd = typeof rawCwd === 'string' ? rawCwd : fileURLToPath(rawCwd);
    if (/^\\\\/.test(path.resolve(cwd))) {
      return /** @type {any} */ ({ status: null, stdout: '', stderr: '', error: new Error(`cmd.exe cannot run ${launch.batch} in a network (UNC) folder.${instead} Or work from a drive letter.`) });
    }
    const unsafe = /[%^&!"<>|]/.test(launch.batch) ? launch.batch : args.find((arg) => !SAFE_BATCH_ARG.test(arg));
    if (unsafe !== undefined) {
      return /** @type {any} */ ({ status: null, stdout: '', stderr: '', error: new Error(`cannot pass "${unsafe}" to ${launch.batch} safely.${instead}`) });
    }
    const line = `"${[`"${launch.batch}"`, ...args].join(' ')}"`;
    return spawnSync(launch.command, ['/d', '/s', '/c', line], { ...base, windowsVerbatimArguments: true });
  }
  const result = spawnSync(launch.command, [...launch.prefixArgs, ...args], base);
  if (/** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code === 'ENOENT') return { ...result, notFound: true };
  return result;
}

// npm, which setup uses to install the scenario tools. On Windows npm.cmd runs as
// `node <dir>/node_modules/npm/bin/npm-cli.js`.
/** @param {Parameters<typeof findCommand>[1]} [options] @returns {Launch | null} */
export function findNpm(options = {}) {
  // Node's own folder holds npm.cmd and node_modules/npm, also when PATH lacks it.
  return findCommand('npm', { npmScript: 'npm/bin/npm-cli.js', extraDirs: [path.dirname(process.execPath)], ...options });
}
