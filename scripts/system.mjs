// The systems the scenarios run against: the address a run may use, whether
// something answers there, and starting and stopping the new system for a run.
import { spawn } from 'node:child_process';
import { killTree, track, windowsScript } from './run.mjs';

const LOCAL = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i;

// This machine, by name or loopback address (outside.mjs checks its targets
// the same way: another host only when the person named it with --allow-host).
export const isLocalHost = (hostname) => LOCAL.test(String(hostname ?? ''));

// The base URL of a system, or { problem }. Requests can change data, so the
// host is this machine unless the person named it.
export function baseUrl(text, allow = []) {
  let url;
  try { url = new URL(text); } catch { return { problem: `--base ${text} is not a URL` }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { problem: `--base ${text} is not an http or https URL` };
  if (url.username || url.password) return { problem: '--base holds a user name or password; a step signs in with secret(NAME) from support.mjs instead' };
  if (url.search || url.hash) return { problem: `--base ${text} has a query or a fragment; give the address the paths start from` };
  if (!isLocalHost(url.hostname) && !allow.includes(url.hostname.toLowerCase())) {
    return { problem: `--base ${text} is not this machine. Requests can change data, so a system on another host must be one the person named as a test system: after they did, add --allow-host ${url.hostname}` };
  }
  return { url };
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// What fetch says when the server answered and only its certificate is not one
// Node.js trusts: a development certificate (IIS Express, ASP.NET Core), which
// Windows trusts and Node.js does not know.
const CERTIFICATE = /^(?:DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID)$/;

// Whether anything answers at the URL (any status counts: it is listening).
export async function answers(url, send = fetch) {
  try { const r = await send(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) }); await r.arrayBuffer().catch(() => {}); return true; } catch (error) { return CERTIFICATE.test(error?.cause?.code ?? ''); }
}

// Starts the new system with its command and waits until it answers:
// { stop, tail } or { problem, output }. Something that already answers would
// be code from an earlier run, not the code as it is now, so that is a problem.
// `stop()` resolves to whether something still answers afterwards (a server the
// command started outside its own process tree).
export async function startSystem(command, cwd, base, { waitMs = 60000, settleMs = 5000, platform = process.platform, send = fetch } = {}) {
  if (await answers(base, send)) return { problem: `something already answers at ${base.origin} before --start ran; stop it, so the comparison runs the code as it is now` };
  const [file, args, extra] = platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', windowsScript(command)], {}]
    : ['/bin/sh', ['-c', command], { detached: true }];
  const chunks = [];
  let size = 0;
  const keep = (chunk) => { chunks.push(chunk); size += chunk.length; while (size > 64 * 1024 && chunks.length > 1) size -= chunks.shift().length; };
  const tail = () => Buffer.concat(chunks).toString('utf8');
  let child;
  let exited = null;
  try { child = spawn(file, args, { cwd, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...extra }); } catch (error) { return { problem: `could not start \`${command}\`: ${error.message}`, output: '' }; }
  const untrack = track(child);
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  child.on('error', (error) => { exited ??= error.message; });
  // Exit code 0 may be a launcher that started the server and returned
  // (docker compose up -d, Start-Process): keep waiting for the answer then.
  child.on('exit', (code) => { if (code !== 0) exited ??= `exit code ${code}`; });
  const stop = async () => {
    // Also after the command's own process ended: what it started may still run.
    killTree(child, platform);
    untrack();
    child.stdout.destroy(); child.stderr.destroy();
    // The port is free again before the next run asks whether something answers.
    for (const until = Date.now() + settleMs; ;) { if (!await answers(base, send)) return false; if (Date.now() >= until) return true; await sleep(200); }
  };
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (await answers(base, send)) return { stop, tail };
    if (exited !== null) { await stop(); return { problem: `the --start command ended before ${base.origin} answered (${exited}): ${command}`, output: tail() }; }
    await sleep(300);
  }
  await stop();
  return { problem: `${base.origin} did not answer within ${waitMs / 1000} seconds of starting \`${command}\` (--wait-seconds changes the limit)`, output: tail() };
}
