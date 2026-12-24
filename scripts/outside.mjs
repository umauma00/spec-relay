// The outside systems of a migration, played by the kit during a run, the
// same way for the old and the new system: each dependency in
// tests/bdd/stubs.json gets a small server on this machine that both systems
// are set to call instead of the real one (design.md 外部とのつながり).
//
//   { "warehouse": { "kind": "http", "port": 9101, "level": 4 },
//     "zip":       { "kind": "http", "port": 9102, "level": 2, "target": "https://zip.test.example.jp" },
//     "mail":      { "kind": "mail", "port": 2525, "folder": "migration/.work/mail" } }
// (each may add "host": "0.0.0.0" when a system in WSL, Docker or a VM calls it;
// the default 127.0.0.1 is this machine only: point the systems at 127.0.0.1,
// not localhost, which Windows may try as ::1 first. A target on another host,
// like zip.test.example.jp above, also needs --allow-host <host> on the run
// command: the person names it as a test environment, as with --base)
//
// HTTP levels (one per dependency, chosen in the target design):
//   1 its test environment: every call goes on to `target`; the kit only records it
//   2 a recording: `run old --record` sends the calls to `target` once and keeps
//     each answer in stubs/<name>/<feature id>.recorded.json; later runs, old
//     and new, get those answers
//   3 made from its contract (specification, types): answers in reply files;
//     scenarios that get them carry @推定
//   4 a call that cannot be undone (payments, writes to another system): never
//     sent on; answers in reply files; what was sent is what the run compares
// Reply files: stubs/<name>/*.json (shared) and stubs/<name>/<feature id>.json,
// each a list of { "method", "path" ("*" matches any part), "query", "scenario",
// "status", "headers", "json" or "body" }. A step may also set one for its
// scenario (outside.reply in support.mjs). The first that fits answers; a call
// nothing answers gets 501 and is named in the run's output.
// Mail: an SMTP server on `port`, a pickup folder (`folder`, .eml files: .NET's
// SpecifiedPickupDirectory, PHP's sendmail_path with tests/bdd/sendmail.cjs), or both.
//
// The scenarios (support.mjs) reach the kit through a control address on
// 127.0.0.1: begin and end of each scenario, replies set by steps, the calls so far.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseMail } from './mail.mjs';
import { posix } from './util.mjs';
import { isLocalHost } from './system.mjs';

export const STUBS_FILE = 'stubs.json';
export const STUBS_DIR = 'stubs';
const BODY_KEPT = 8000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;


// { deps: [{ name, kind, port, level, target, folder }], problems }
// allow: the hosts the person named with --allow-host. Every target,
// whether level 1 or 2 or written on level 3 or 4, is checked the same way
// as --base (system.mjs): calls go on to a level 1 or 2 target, so it must
// be a test environment the person named, never production by a typo (and a
// target on level 3 or 4 would be a trap if the level later changed).
const shownTarget = (url) => (url.host ? `${url.protocol}//${url.host}${url.pathname}` : url.protocol);
export function readOutside(root, bddDir = path.join(root, 'tests', 'bdd'), allow = [], cache) {
  const file = path.join(bddDir, STUBS_FILE);
  if (!fs.existsSync(file)) return { deps: [], problems: [] };
  let data;
  try {
    const bytes = cache?.bytes ?? fs.readFileSync(file);
    if (cache) cache.bytes = bytes;
    data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) { return { deps: [], problems: [`tests/bdd/${STUBS_FILE} is not JSON: ${error.message}`] }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { deps: [], problems: [`tests/bdd/${STUBS_FILE} must be an object: { "name": { "kind": "http", "port": 9101, "level": 4 } }`] };
  const deps = [];
  const problems = [];
  const ports = new Map();
  for (const [name, d] of Object.entries(data)) {
    const where = `tests/bdd/${STUBS_FILE} ${name}`;
    if (!NAME.test(name)) { problems.push(`${where}: a name of letters, digits, - and _ (it is also a folder name)`); continue; }
    if (!d || typeof d !== 'object') { problems.push(`${where}: an object`); continue; }
    const port = d.port === undefined ? null : Number(d.port);
    if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) { problems.push(`${where}: port must be a number from 1 to 65535`); continue; }
    if (port !== null) { if (ports.has(port)) problems.push(`${where}: port ${port} is also ${ports.get(port)}'s`); ports.set(port, name); }
    // 127.0.0.1 unless a system in WSL, Docker or a VM must reach it (0.0.0.0 or that interface).
    const host = d.host === undefined ? '127.0.0.1' : String(d.host);
    if (!/^[\w.:-]+$/.test(host)) { problems.push(`${where}: host must be an address such as 127.0.0.1 or 0.0.0.0`); continue; }
    if (d.kind === 'http') {
      const level = Number(d.level);
      if (![1, 2, 3, 4].includes(level)) { problems.push(`${where}: level 1 (its test environment), 2 (a recording), 3 (made from its contract) or 4 (never sent on)`); continue; }
      if (port === null) { problems.push(`${where}: an http dependency needs a port`); continue; }
      let target = null;
      if (level <= 2 || d.target !== undefined) {
        try { target = new URL(d.target); } catch {
          if (level <= 2) { problems.push(`${where}: level ${level} needs "target", the address of its test environment`); continue; }
          problems.push(`${where}: "target" is not a URL (level ${level} never sends calls on, so it needs no target)`);
        }
      }
      if (target) {
        const shown = shownTarget(target);
        if (target.protocol !== 'http:' && target.protocol !== 'https:') problems.push(`${where}: "target" ${shown} is not an http or https URL`);
        if (target.username || target.password) problems.push(`${where}: "target" holds a user name or password; the test environment's own sign-in belongs in its settings, not in stubs.json`);
        if (target.search || target.hash) problems.push(`${where}: "target" ${shown} has a query or a fragment; give the address the paths start from`);
        if (!isLocalHost(target.hostname) && !allow.includes(target.hostname.toLowerCase())) {
          problems.push(`${where}: "target" ${shown} is not this machine. Calls go on to it, so it must be the test environment the person named: after they did, add --allow-host ${target.hostname} to the run command`);
        }
      }
      // Keep the entry even when target validation added problems: gaps and
      // finish call readOutside with allow=[] and still need deps for their
      // level checks and report.
      deps.push({ name, kind: 'http', port, host, level, target: target?.href ?? null });
    } else if (d.kind === 'mail') {
      if (port === null && !d.folder) { problems.push(`${where}: a mail dependency needs a port (SMTP), a folder (pickup), or both`); continue; }
      const rel = d.folder ? path.relative(bddDir, path.resolve(root, String(d.folder))) : '..';
      const inTests = !rel.startsWith('..') && !path.isAbsolute(rel);
      if (inTests) { problems.push(`${where}: the folder must be outside tests/bdd/ (its mails would become part of the tests); migration/.work/mail, for example`); continue; }
      deps.push({ name, kind: 'mail', port, host, folder: d.folder ? String(d.folder) : null, level: 4 });
    } else problems.push(`${where}: kind "http" or "mail"`);
  }
  return { deps, problems };
}

// A reply file's rules, or a problem.
function readRules(file, rel) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (error) { return { rules: [], problem: `${rel} is not JSON: ${error.message}` }; }
  if (!Array.isArray(data)) return { rules: [], problem: `${rel} must be a list of replies` };
  return { rules: data.filter((r) => r && typeof r === 'object').map((r) => ({ ...r, from: rel })) };
}

// The replies of a dependency for one feature: its own file first, then the shared ones.
export function replyRules(bddDir, name, featureId) {
  const dir = path.join(bddDir, STUBS_DIR, name);
  const own = []; const shared = []; const recorded = []; const problems = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json')).sort(); } catch { return { own, shared, recorded, problems }; }
  for (const n of names) {
    const rel = `tests/bdd/${STUBS_DIR}/${name}/${n}`;
    const isRecording = /\.recorded\.json$/i.test(n);
    const base = n.replace(/(\.recorded)?\.json$/i, '');
    const mine = featureId && base.toLowerCase() === String(featureId).toLowerCase();
    if (isRecording && !mine) continue;
    const { rules, problem } = readRules(path.join(dir, n), rel);
    if (problem) { problems.push(problem); continue; }
    if (isRecording) recorded.push(...rules);
    else if (mine) own.push(...rules);
    else if (!isRecording) shared.push(...rules);
  }
  // A feature's own folder: stubs/<name>/<ID>/*.json.
  const ownDir = featureId ? fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.isDirectory() && e.name.toLowerCase() === String(featureId).toLowerCase()) : null;
  if (ownDir) {
    for (const n of fs.readdirSync(path.join(dir, ownDir.name)).filter((x) => x.toLowerCase().endsWith('.json')).sort()) {
      const { rules, problem } = readRules(path.join(dir, ownDir.name, n), `tests/bdd/${STUBS_DIR}/${name}/${ownDir.name}/${n}`);
      if (problem) problems.push(problem); else own.push(...rules);
    }
  }
  return { own, shared, recorded, problems };
}

// "*" matches any characters, "/" included.
const globRe = (pattern) => new RegExp(`^${String(pattern).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
const queryOf = (search) => Object.fromEntries(new URLSearchParams(search));
// The text of bytes that are UTF-8, or null (Shift_JIS, EUC-JP, a binary).
const utf8 = (bytes) => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; } };
// One name or value of a query or a form, decoded. Old systems send Shift_JIS
// or EUC-JP (%82%A0): what is not UTF-8 stays its bytes, one letter each after
// a mark, so that two different texts never read as the same.
const NOT_UTF8 = '\ufffe';
function formPart(raw) {
  const spaced = raw.replace(/\+/g, ' ');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: letters above one byte are text already.
  const one = /[^\u0000-\u00ff]/.test(spaced) ? Buffer.from(spaced, 'utf8').toString('latin1') : spaced;
  const bytes = Buffer.from(one.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  return utf8(bytes) ?? `${NOT_UTF8}${bytes.toString('latin1')}`;
}
// The query with its parameters in order: ?b=2&a=1 is ?a=1&b=2.
export const sortedQuery = (search) => {
  const p = String(search ?? '').replace(/^\?/, '').split('&').filter(Boolean)
    .map((part) => { const i = part.indexOf('='); return i < 0 ? [formPart(part), ''] : [formPart(part.slice(0, i)), formPart(part.slice(i + 1))]; })
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  return p.length ? `?${new URLSearchParams(p)}` : '';
};
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
// A body as both systems' calls compare it: JSON with sorted keys, a form with
// sorted fields, anything else as it is (its bytes, when it is not UTF-8). The
// hash covers all of it, not only the part a run record keeps.
export function bodyHash(bytes, contentType = '') {
  const raw = Buffer.from(bytes);
  const text = utf8(raw);
  let norm = text ?? raw;
  if (/x-www-form-urlencoded/i.test(contentType) && !/^\s*[[{]/.test(text ?? '')) norm = sortedQuery(raw.toString('latin1'));
  else if (text !== null && (/json/i.test(contentType) || /^\s*[[{]/.test(text))) { try { norm = JSON.stringify(sortKeys(JSON.parse(text))); } catch { /* not JSON */ } }
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

// The part of a body a run record keeps for a person to read: in the charset it
// names, else UTF-8, else Shift_JIS (which old Japanese systems send unnamed).
export function bodyText(bytes, contentType = '') {
  const named = String(contentType).match(/charset\s*=\s*"?([\w.-]+)/i)?.[1];
  const known = { sjis: 'shift_jis', 'x-sjis': 'shift_jis', cp932: 'shift_jis', 'windows-31j': 'shift_jis' }[String(named).toLowerCase()] ?? named;
  if (known && !/^utf-?8$/i.test(known)) { try { return new TextDecoder(known).decode(bytes); } catch { /* not a charset the decoder knows */ } }
  return utf8(bytes) ?? new TextDecoder('shift_jis').decode(bytes);
}

// Values a run record must not hold: the record is committed, and the review and
// compare pages show it. A key, token or password becomes *** and the start of
// its hash, so that another value still shows as a difference. Both sides of a
// name count: user[password], ctl00$Password, passwordConfirm.
const SECRET = /(?:^|_)(?:(?:api|access|private|secret|subscription|auth|client|app|shared|encryption|signing)_?key|token|secret|pass_?word|passwd|pwd|pass|passphrase|signature|sig|authorization|credentials?)(?:_?(?:\d|confirm(?:ation)?|current|new|old))*$/;
const isSecret = (name) => /パスワード|暗証番号/.test(name) || SECRET.test(String(name)
  .replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase()
  .replace(/[^a-z0-9]+/g, '_').replace(/_$/, ''));
// The same value written in another way (%2F and %2f) has the same hash.
const masked = (value, plain = value) => (value === '' || /^\*{3}[0-9a-f]{6}$/.test(value) ? value : `***${crypto.createHash('sha256').update(plain).digest('hex').slice(0, 6)}`);
export const maskQuery = (search) => String(search ?? '').split('&').map((part, i) => {
  const at = part.indexOf('=');
  if (at < 0) return part;
  const name = formPart(part.slice(i === 0 && part[0] === '?' ? 1 : 0, at));
  const value = part.slice(at + 1);
  const plain = formPart(value);
  if (isSecret(name) || /^key$/i.test(name)) return `${part.slice(0, at)}=${masked(value, plain)}`;
  // A JSON or XML text in a parameter.
  const inner = /^\s*[[{<]/.test(plain) ? maskMarkup(plain) : plain;
  return inner === plain ? part : `${part.slice(0, at)}=${encodeURIComponent(inner)}`;
}).join('&');
// Where the string, number, list or object that starts at `from` ends.
function jsonEnd(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') { for (i += 1; i < text.length && text[i] !== '"'; i += 1) if (text[i] === '\\') i += 1; } else if (c === '[' || c === '{') depth += 1;
    else if (c === ']' || c === '}') { depth -= 1; if (depth < 0) return i; } else if (depth === 0 && /[,\s<&;]/.test(c)) return i;
    if (depth === 0 && /["\]}]/.test(c)) return Math.min(i + 1, text.length);
  }
  return text.length;
}
// JSON members, XML elements and attributes with a secret name, wherever they
// stand: a JSON text inside a form field, an XML text inside CDATA.
function maskMarkup(text) {
  let json = '';
  let done = 0;
  const string = /"((?:[^"\\]|\\.)*)"\s*:\s*/g;
  for (let m = string.exec(text); m; m = string.exec(text)) {
    const from = string.lastIndex;
    if (from >= text.length || !isSecret(m[1])) continue;
    const to = jsonEnd(text, from);
    const raw = text.slice(from, to);
    if (/^(?:null|true|false)?$/.test(raw)) continue;
    json += `${text.slice(done, from)}"${masked(/^".*"$/s.test(raw) ? raw.slice(1, -1) : raw.replace(/^"/, ''))}"`;
    done = to;
    string.lastIndex = to;
  }
  const xml = json + text.slice(done);
  let out = '';
  done = 0;
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?([\w.-]+)(?:\s[^<>]*)?>/g)) {
    const from = m.index + m[0].length;
    if (m.index < done || m[0].endsWith('/>') || !isSecret(m[1])) continue;
    const value = /^(?:<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|[^<])*/.exec(xml.slice(from))[0];
    if (!value.trim()) continue;
    out += xml.slice(done, from) + masked(value);
    done = from + value.length;
  }
  return (out + xml.slice(done))
    .replace(/(\s)([\w.:-]+)=(["'])((?:(?!\3)[\s\S])*)(?:\3|$)/g, (all, space, name, quote, value) => (isSecret(name) ? `${space}${name}=${quote}${masked(value)}${quote}` : all));
}
// The start of a body, masked. It may stop in the middle of a value, so each
// kind of value also ends where the text ends. Only the start: some of these
// patterns are slow on a long text.
export function maskBody(whole, contentType = '') {
  const text = clip(whole);
  const start = /^\s*([[{<"])/.exec(text)?.[1];
  if (/x-www-form-urlencoded/i.test(contentType) && !start) return maskQuery(text);
  const boundary = /multipart\//i.test(contentType) || /^--\S+\r?\ncontent-/i.test(text) ? /(?:^|\n)(--[^\r\n]+)/.exec(text)?.[1] : null;
  if (boundary) {
    // Each part begins with the end of the boundary's line; the line break before the next boundary is the boundary's.
    return text.split(boundary).map((part) => {
      const head = /\r?\n\r?\n/.exec(part);
      if (!head) return part;
      const from = head.index + head[0].length;
      const end = /\r?\n$/.exec(part.slice(from));
      const to = end ? from + end.index : part.length;
      const named = /\bname=(?:"([^"\r\n]*)"|([^;\s]+))/i.exec(part.slice(0, from));
      const name = named?.[1] ?? named?.[2];
      const value = part.slice(from, to);
      return part.slice(0, from) + (name !== undefined && isSecret(name) ? masked(value) : maskMarkup(value)) + part.slice(to);
    }).join(boundary);
  }
  // A form without its type, or one name=value a line.
  if (!start && /^[^\s=&]+=/.test(text)) return text.split(/(\r?\n)/).map((line) => maskQuery(line)).join('');
  return maskMarkup(text);
}

export function ruleFits(rule, call, scenario) {
  if (rule.scenario && String(rule.scenario).toLowerCase() !== String(scenario ?? '').toLowerCase()) return false;
  if (rule.method && String(rule.method).toUpperCase() !== call.method) return false;
  if (rule.path && !globRe(rule.path).test(call.path)) return false;
  if (rule.query !== undefined) {
    const want = typeof rule.query === 'string' ? queryOf(rule.query.replace(/^\?/, '')) : rule.query ?? {};
    const have = queryOf(call.query.replace(/^\?/, ''));
    if (Object.entries(want).some(([k, v]) => have[k] !== String(v))) return false;
  }
  return true;
}

// A recorded answer for this call, and whether it is the call's own: the same
// scenario, method, path, query and body, the same occurrence (the second
// identical call gets the second answer). Otherwise, marked as not its own,
// the same call with another body, then the same call in another scenario.
export function recordingFor(recorded, call, scenario, seq = 0) {
  const same = (r) => r.method === call.method && r.path === call.path && sortedQuery(maskQuery(r.query)) === sortedQuery(maskQuery(call.query));
  const exact = recorded.filter((r) => same(r) && r.scenario === scenario && r.bodyHash === call.bodyHash);
  if (exact.length) return { reply: exact.find((r) => (r.seq ?? 0) === seq) ?? exact[exact.length - 1], own: true };
  const near = recorded.find((r) => same(r) && r.scenario === scenario) ?? recorded.find((r) => same(r));
  return near ? { reply: near, own: false } : null;
}

const clip = (text) => (text.length > BODY_KEPT ? `${text.slice(0, BODY_KEPT)}…` : text);
// A call as the run record keeps it; a step gets it as it came (outside.calls).
// The body is masked before it is clipped, so that no value is cut in half.
const maskedBodies = new WeakMap();
const forRecord = (c) => ({ ...c, ...(c.query ? { query: maskQuery(c.query) } : {}), ...(maskedBodies.has(c) ? { body: maskedBodies.get(c) } : {}) });
const listen = (server, port, host) => new Promise((resolve) => {
  server.once('error', (error) => resolve(error));
  server.listen(port, host, () => { server.removeAllListeners('error'); resolve(null); });
});
const readBody = (req) => new Promise((resolve) => { const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', () => resolve(Buffer.concat(chunks))); });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function send(res, { status = 200, headers = {}, json, body, bodyBase64 }) {
  let bytes = Buffer.alloc(0);
  const head = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (json !== undefined) { bytes = Buffer.from(JSON.stringify(json)); head['content-type'] ??= 'application/json; charset=utf-8'; }
  else if (bodyBase64 !== undefined) bytes = Buffer.from(String(bodyBase64), 'base64');
  else if (body !== undefined) { bytes = Buffer.from(String(body)); head['content-type'] ??= 'text/plain; charset=utf-8'; }
  head['content-length'] = String(bytes.length);
  res.writeHead(Number(status) || 200, head);
  res.end(bytes);
}

const SETTLE_MS = 5000; // the longest a scenario's end waits for calls and mails still on their way
const QUIET_MS = 200; // and the quiet it waits for after the last one

// Starts every dependency and the control address. { control, stop, notes,
// writeRecordings, problem }. record: level 2 dependencies send the calls on
// and keep the answers (only `run old --record`).
export async function startOutside(root, deps, { record = false, bddDir = path.join(root, 'tests', 'bdd') } = {}) {
  const servers = [];
  const sockets = new Set();
  const notes = [];
  const recordings = new Map(); // `${name}\n${feature}` -> { scenarios: Set, list: [] }
  let current = null; // the running scenario: { feature, scenario, calls, mails, replies, pending, seq, cut }
  let lastActivity = 0;
  const touch = () => { lastActivity = Date.now(); };
  const rulesCache = new Map();
  const note = (text) => { if (!notes.includes(text) && notes.length < 50) notes.push(text); };
  const rulesOf = (name, feature) => {
    const key = `${name}\n${feature}`;
    if (!rulesCache.has(key)) {
      const r = replyRules(bddDir, name, feature);
      for (const p of r.problems) note(p);
      rulesCache.set(key, r);
    }
    return rulesCache.get(key);
  };
  // What came belongs to the scenario that was running when it started; what
  // came between scenarios, or after its scenario ended, is named.
  const keep = (scn, kind, name, item, what) => {
    if (!scn) { note(`${name}: ${what} came while no scenario was running (before the first, or between two); it is not in any scenario's record`); return; }
    if (scn !== current) note(`${name}: ${what} came after ${scn.scenario ?? 'its scenario'} ended; it is not in its record (the system sends it late: wait for it in a step)`);
    // biome-ignore lint/suspicious/noAssignInExpressions: initializes the record bucket list on first use.
    const list = (scn[kind][name] ??= []);
    if (!scn.keys[kind].has(name)) scn.keys[kind].set(name, new Map());
    if (kind === 'mails') addKey(scn.keys[kind].get(name), outsideKey(item));
    if (list.length < 200) list.push(item); else scn.cut = true;
  };

  const stop = async () => {
    for (const s of sockets) s.destroy();
    await Promise.all(servers.map((s) => new Promise((resolve) => { s.close(() => resolve()); s.closeAllConnections?.(); })));
  };
  const fail = async (problem) => { await stop(); return { problem }; };
  const serve = async (server, dep) => {
    server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    const error = await listen(server, dep.port, dep.host ?? '127.0.0.1');
    if (error) return `${dep.name}: port ${dep.port} on ${dep.host ?? '127.0.0.1'} is in use (${error.code ?? error.message}); stop what uses it or change the port in tests/bdd/${STUBS_FILE} and in both systems' settings`;
    servers.push(server);
    return null;
  };

  for (const dep of deps) {
    if (dep.kind === 'http') {
      const server = http.createServer(async (req, res) => {
        const scn = current;
        if (scn) scn.pending += 1;
        touch();
        try {
          // The path as sent: //orders/1 stays //orders/1 (WHATWG parsing would read a host).
          const raw = String(req.url ?? '/');
          const q = raw.indexOf('?');
          const bytes = await readBody(req);
          const contentType = String(req.headers['content-type'] ?? '');
          const call = { method: req.method, path: q < 0 ? raw : raw.slice(0, q), query: q < 0 ? '' : raw.slice(q), bodyHash: bodyHash(bytes, contentType) };
          const scenario = scn?.scenario ?? null;
          const feature = scn?.feature ?? null;
          const text = bytes.length ? bodyText(bytes, contentType) : '';
          const item = { method: call.method, path: call.path, ...(call.query ? { query: call.query } : {}), ...(bytes.length ? { body: clip(text), contentType, bodyHash: call.bodyHash } : {}), status: 0, answeredBy: '' };
          if (text) maskedBodies.set(item, maskBody(text, contentType));
          keep(scn, 'calls', dep.name, item, `${call.method} ${call.path}${maskQuery(call.query)}`);
          const seqKey = `${dep.name} ${call.method} ${call.path} ${sortedQuery(call.query)} ${call.bodyHash}`;
          // biome-ignore lint/suspicious/noAssignInExpressions: increments and returns the per-request sequence counter.
          const seq = scn ? (scn.seq[seqKey] = (scn.seq[seqKey] ?? -1) + 1) : 0;
          const set = scn?.replies.find((r) => r.name === dep.name && ruleFits(r.rule, call, scenario));
          const rules = feature ? rulesOf(dep.name, feature) : { own: [], shared: [], recorded: [] };
          const fromFile = set ? null : [...rules.own, ...rules.shared].find((r) => ruleFits(r, call, scenario));
          let reply = set?.rule ?? fromFile;
          item.answeredBy = set ? 'step' : fromFile ? 'file' : '';
          if (!reply && dep.level === 2 && !record) {
            const r = recordingFor(rules.recorded, call, scenario, seq);
            if (r) { reply = r.reply; item.answeredBy = r.own ? 'recording' : 'recording of another call'; }
          }
          if (!reply && (dep.level === 1 || (dep.level === 2 && record))) {
            const target = new URL(dep.target);
            const to = `${target.origin}${target.pathname.replace(/\/+$/, '')}${call.path.startsWith('/') ? '' : '/'}${call.path}${call.query}`;
            const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding'].includes(k)));
            try {
              const r = await fetch(to, { method: call.method, headers, body: ['GET', 'HEAD'].includes(call.method) ? undefined : bytes, redirect: 'manual', signal: AbortSignal.timeout(30000) });
              const answer = Buffer.from(await r.arrayBuffer());
              const keepHeaders = Object.fromEntries(['content-type', 'location'].map((k) => [k, r.headers.get(k)]).filter(([, v]) => v));
              reply = { status: r.status, headers: keepHeaders, bodyBase64: answer.toString('base64') };
              item.answeredBy = 'target';
              if (dep.level === 2 && feature && scenario) {
                const key = `${dep.name}\n${feature}`;
                const rec = recordings.get(key) ?? { scenarios: new Set(), list: [] };
                rec.scenarios.add(scenario);
                // An error of the test environment is not a reply to keep for ever.
                if (r.status >= 500) note(`${dep.name}: ${call.method} ${call.path} got ${r.status} from ${dep.target}; not recorded (record again when it answers)`);
                else rec.list.push({ scenario, seq, method: call.method, path: call.path, query: maskQuery(call.query), bodyHash: call.bodyHash, ...reply });
                recordings.set(key, rec);
              }
            } catch (error) {
              note(`${dep.name}: ${call.method} ${call.path} could not reach ${dep.target} (${error.message})`);
            }
          }
          if (!reply) {
            note(`${dep.name}: nothing answers ${call.method} ${call.path}${maskQuery(call.query)}${scenario ? ` (${scenario})` : ''}; it got 501. Add a reply in tests/bdd/${STUBS_DIR}/${dep.name}/${dep.level === 2 ? ' or record it with run old --record' : ''}`);
            reply = { status: 501, body: `spec-relay: no reply for ${call.method} ${call.path}` };
            item.answeredBy = 'none';
          }
          item.status = Number(reply.status) || 200;
          // The status and source of the reply are part of outsideKey.
          if (scn) addKey(scn.keys.calls.get(dep.name), outsideKey(item));
          send(res, reply);
        } catch (error) {
          if (scn) scn.error = error.message;
          note(`${dep.name}: ${error.message}`);
          if (!res.headersSent) send(res, { status: 500, body: 'spec-relay: the stub failed' });
        } finally { if (scn) scn.pending -= 1; touch(); }
      });
      const problem = await serve(server, dep);
      if (problem) return fail(problem);
    } else if (dep.kind === 'mail' && dep.port) {
      const server = net.createServer((socket) => {
        let scn = null;
        smtpSession(socket, {
          // A connection counts from when it opens until its mail is handed over
          // (or it closes): a pooled connection waiting idle does not.
          active: (on) => {
            touch();
            // A new mail belongs to the scenario running when it starts.
            if (scn) scn.pending -= 1;
            scn = on ? current : null;
            if (scn) scn.pending += 1;
          },
          mail: (raw, envelopeTo) => {
            touch();
            const owner = scn;
            try { const m = parseMail(raw, { envelopeTo }); keep(owner, 'mails', dep.name, m, `the mail 「${m.subject}」`); } catch (error) { if (owner) owner.error = error.message; note(`${dep.name}: a mail could not be read (${error.message})`); }
          },
        });
      });
      const problem = await serve(server, dep);
      if (problem) return fail(problem);
    }
  }
  // Pickup folders: the .eml files that came since the last look, oldest first;
  // a file still being written (changed in the last moment, or locked) waits.
  const folders = deps.filter((d) => d.kind === 'mail' && d.folder).map((d) => ({ name: d.name, dir: path.resolve(root, d.folder), seen: new Set() }));
  // A folder that cannot be listed is not an empty folder: "no mail" may
  // only be concluded from a listing that actually succeeded.
  const listFolder = (dir) => {
    try { return { names: fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.eml')) }; }
    catch (error) { return { names: [], error }; }
  };
  for (const f of folders) {
    fs.mkdirSync(f.dir, { recursive: true });
    const listed = listFolder(f.dir);
    if (listed.error) f.listError = listed.error;
    for (const n of listed.names) f.seen.add(n);
  }
  const readFolders = (scn, { final = false } = {}) => {
    let waiting = 0;
    for (const f of folders) {
      const listed = listFolder(f.dir);
      const failure = listed.error ?? f.listError;
      if (failure) {
        if (final) {
          if (scn) scn.error = `${f.name}: mail folder could not be listed (${failure.message})`;
          note(`${f.name}: mail folder could not be listed (${failure.message})`);
        } else waiting += 1;
        continue;
      }
      const fresh = [];
      for (const n of listed.names.filter((name) => !f.seen.has(name))) {
        try { fresh.push({ n, t: fs.statSync(path.join(f.dir, n)).mtimeMs }); }
        catch (error) {
          if (final) {
            if (scn) scn.error = `${f.name}: ${n} could not be checked (${error.message})`;
            note(`${f.name}: ${n} could not be checked (${error.message})`);
          } else waiting += 1;
        }
      }
      fresh.sort((a, b) => a.t - b.t || (a.n < b.n ? -1 : 1));
      for (const { n, t } of fresh) {
        if (!final && Date.now() - t < 100) { waiting += 1; continue; }
        let m;
        try { m = parseMail(fs.readFileSync(path.join(f.dir, n))); } catch (error) {
          if (final) {
            if (scn) scn.error = error.message;
            f.seen.add(n);
            note(`${f.name}: ${n} could not be read (${error.message})`);
          } else waiting += 1;
          continue;
        }
        f.seen.add(n);
        keep(scn, 'mails', f.name, m, `the mail 「${m.subject}」 (${n})`);
      }
    }
    return waiting;
  };
  const settle = async (scn) => {
    const until = Date.now() + SETTLE_MS;
    for (;;) {
      const waiting = readFolders(scn);
      const busy = (scn?.pending ?? 0) > 0 || waiting > 0 || Date.now() - lastActivity < QUIET_MS;
      if (!busy) break;
      if (Date.now() >= until) {
        if (scn) scn.error = '外部送信の待機時間を超えました';
        note(`${scn?.scenario ?? 'a scenario'}: calls or mails were still on their way ${SETTLE_MS / 1000} s after the scenario's last step; its record may miss them`);
        break;
      }
      await sleep(50);
    }
    readFolders(scn, { final: true });
  };

  // The control address the scenarios use.
  const control = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = (await readBody(req)).toString('utf8');
    let data = {};
    try { data = body ? JSON.parse(body) : {}; } catch { /* empty */ }
    const answer = (value) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (u.pathname === '/begin') {
      // What came after the last scenario's end and before this one is named, not counted.
      readFolders(null, { final: true });
      current = { feature: data.feature ?? null, scenario: data.scenario ?? null, line: data.line ?? null, calls: {}, mails: {}, keys: { calls: new Map(), mails: new Map() }, replies: [], pending: 0, seq: {} };
      return answer({ ok: true });
    }
    if (u.pathname === '/reply') {
      if (!current) return answer({ error: 'no scenario is running' });
      if (!deps.some((d) => d.name === data.name && d.kind === 'http')) return answer({ error: `tests/bdd/${STUBS_FILE} has no http dependency named ${data.name}` });
      current.replies.unshift({ name: data.name, rule: data.rule ?? {} });
      return answer({ ok: true });
    }
    if (u.pathname === '/calls') {
      const scn = current;
      await settle(scn);
      return answer({ calls: scn?.calls ?? {}, mails: scn?.mails ?? {} });
    }
    if (u.pathname === '/end') {
      const scn = current;
      await settle(scn);
      current = null;
      const totals = {};
      for (const kind of ['calls', 'mails']) {
        if (scn?.keys[kind].size) totals[kind] = Object.fromEntries([...scn.keys[kind]].map(([name, counts]) => [name, summarizeCounts(counts)]));
      }
      return answer({
        calls: Object.fromEntries(Object.entries(scn?.calls ?? {}).map(([name, list]) => [name, list.map(forRecord)])), mails: scn?.mails ?? {},
        ...(Object.keys(totals).length ? { totals } : {}),
        ...(scn?.cut ? { cut: true } : {}),
        ...(scn?.error ? { error: scn.error } : {}),
      });
    }
    res.writeHead(404); res.end();
  });
  control.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  const error = await listen(control, 0, '127.0.0.1');
  if (error) return fail(`the kit's control address could not start: ${error.message}`);
  servers.push(control);
  return {
    control: `http://127.0.0.1:${control.address().port}`,
    notes,
    // The recordings of a `run old --record`, next to the reply files: the
    // scenarios this run recorded replace theirs, the others keep theirs.
    writeRecordings(features) {
      const written = [];
      for (const dep of deps.filter((d) => d.kind === 'http' && d.level === 2)) {
        for (const feature of features) {
          const rec = recordings.get(`${dep.name}\n${feature}`);
          if (!rec) continue;
          const file = path.join(bddDir, STUBS_DIR, dep.name, `${feature}.recorded.json`);
          let before = [];
          try { before = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
          const list = [...(Array.isArray(before) ? before : []).filter((r) => !rec.scenarios.has(r.scenario)), ...rec.list];
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
          written.push(posix(path.relative(root, file)));
        }
      }
      return written;
    },
    stop,
  };
}

// Enough SMTP for a system to hand over a mail: no relay; AUTH PLAIN and LOGIN
// accept any name and password (legacy systems are often set to sign in).
// active(true) when the connection opens or a new mail starts, active(false)
// once a mail is handed over or the connection ends.
export function smtpSession(socket, { mail, active = () => {} }) {
  let buffer = Buffer.alloc(0);
  let inData = false;
  let to = [];
  let busy = false;
  let auth = null; // 'plain' | 'login-user' | 'login-pass'
  const say = (line) => { if (!socket.destroyed) socket.write(`${line}\r\n`); };
  const setBusy = (on, again = false) => { if (busy !== on || (on && again)) { busy = on; active(on); } };
  setBusy(true);
  const finish = () => setBusy(false);
  socket.on('error', finish);
  socket.on('close', finish);
  say('220 spec-relay test mail');
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (inData) {
        const text = buffer.toString('latin1');
        const end = text.search(/(^|\r\n)\.\r\n/);
        if (end < 0) return;
        const rest = text.slice(end).replace(/^(\r\n)?\.\r\n/, '');
        const raw = Buffer.from(text.slice(0, end).replace(/(^|\r\n)\.\./g, '$1.'), 'latin1');
        buffer = Buffer.from(rest, 'latin1');
        inData = false;
        mail(raw, to);
        to = [];
        say('250 2.0.0 accepted');
        finish();
        continue;
      }
      const i = buffer.indexOf('\r\n');
      if (i < 0) { if (buffer.length > 64 * 1024) socket.destroy(); return; }
      const line = buffer.subarray(0, i).toString('utf8');
      buffer = buffer.subarray(i + 2);
      if (auth) {
        if (auth === 'login-user') { auth = 'login-pass'; say('334 UGFzc3dvcmQ6'); } else { auth = null; say('235 2.7.0 accepted'); }
        continue;
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === 'EHLO') { socket.write('250-spec-relay\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 52428800\r\n'); }
      else if (verb === 'HELO') say('250 spec-relay');
      else if (verb === 'AUTH') {
        const [, kind, initial] = line.split(/\s+/);
        if (/^plain$/i.test(kind ?? '')) { if (initial) say('235 2.7.0 accepted'); else { auth = 'plain'; say('334 '); } }
        else if (/^login$/i.test(kind ?? '')) { if (initial) { auth = 'login-pass'; say('334 UGFzc3dvcmQ6'); } else { auth = 'login-user'; say('334 VXNlcm5hbWU6'); } }
        else say('504 5.5.4 PLAIN or LOGIN');
      }
      else if (verb === 'MAIL') { setBusy(true, true); to = []; say('250 2.1.0 ok'); }
      else if (verb === 'RCPT') { const m = line.match(/<([^>]*)>/); if (m) to.push(m[1]); say('250 2.1.5 ok'); }
      else if (verb === 'DATA') { inData = true; say('354 end with <CRLF>.<CRLF>'); }
      else if (verb === 'RSET') { to = []; finish(); say('250 2.0.0 ok'); }
      else if (verb === 'NOOP') say('250 2.0.0 ok');
      else if (verb === 'QUIT') { say('221 2.0.0 bye'); socket.end(); finish(); return; }
      else say('502 5.5.2 not here');
    }
  });
}

// One call or mail as the old and the new run compare it: the call with its
// query and body in order (the body's hash covers all of it), the reply it got
// and from where; the mail with its sender, every recipient, subject, text
// and the names of its attachments.
export function outsideKey(item) {
  if ('subject' in item) return JSON.stringify([item.from ?? '', item.to ?? [], item.cc ?? [], item.bcc ?? [], item.subject, item.body, item.attachments ?? []]);
  const body = item.bodyHash ?? (item.body ? bodyHash(Buffer.from(item.body), item.contentType) : '');
  return JSON.stringify([item.method, item.path, sortedQuery(maskQuery(item.query)), body, item.status ?? 0, item.answeredBy ?? '']);
}

// Keep one entry per distinct key, including calls beyond the display limit.
function addKey(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function summarizeCounts(counts) {
  const sorted = [...counts.keys()].sort().map(key => [key, counts.get(key)]);
  const count = sorted.reduce((sum, [, n]) => sum + n, 0);
  return { count, digest: crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex') };
}

export function summarizeKeys(keys) {
  const counts = new Map();
  for (const key of keys) addKey(counts, key);
  return summarizeCounts(counts);
}
