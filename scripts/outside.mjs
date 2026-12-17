// The outside systems of a migration, played by the kit during a run, the
// same way for the old and the new system: each dependency in
// tests/bdd/stubs.json gets a small server on this machine that both systems
// are set to call instead of the real one (design.md 外部とのつながり).
//
//   { "warehouse": { "kind": "http", "port": 9101, "level": 4 },
//     "zip":       { "kind": "http", "port": 9102, "level": 2, "target": "https://zip.test.example.jp" },
//     "mail":      { "kind": "mail", "port": 2525, "folder": "migration/.work/mail" } }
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

export const STUBS_FILE = 'stubs.json';
export const STUBS_DIR = 'stubs';
const BODY_KEPT = 8000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const posix = (p) => p.split(path.sep).join('/');

// { deps: [{ name, kind, port, level, target, folder }], problems }
export function readOutside(root, bddDir = path.join(root, 'tests', 'bdd')) {
  const file = path.join(bddDir, STUBS_FILE);
  if (!fs.existsSync(file)) return { deps: [], problems: [] };
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (error) { return { deps: [], problems: [`tests/bdd/${STUBS_FILE} is not JSON: ${error.message}`] }; }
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
    if (d.kind === 'http') {
      const level = Number(d.level);
      if (![1, 2, 3, 4].includes(level)) { problems.push(`${where}: level 1 (its test environment), 2 (a recording), 3 (made from its contract) or 4 (never sent on)`); continue; }
      if (port === null) { problems.push(`${where}: an http dependency needs a port`); continue; }
      let target = null;
      if (level <= 2) {
        try { target = new URL(d.target); } catch { problems.push(`${where}: level ${level} needs "target", the address of its test environment`); continue; }
      }
      deps.push({ name, kind: 'http', port, level, target: target?.href ?? null });
    } else if (d.kind === 'mail') {
      if (port === null && !d.folder) { problems.push(`${where}: a mail dependency needs a port (SMTP), a folder (pickup), or both`); continue; }
      const inTests = d.folder && !path.relative(bddDir, path.resolve(root, String(d.folder))).startsWith('..');
      if (inTests) { problems.push(`${where}: the folder must be outside tests/bdd/ (its mails would become part of the tests); migration/.work/mail, for example`); continue; }
      deps.push({ name, kind: 'mail', port, folder: d.folder ? String(d.folder) : null, level: 4 });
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

const globRe = (pattern) => new RegExp(`^${String(pattern).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
const queryOf = (search) => Object.fromEntries(new URLSearchParams(search));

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

// A recorded answer for this call: the same scenario, method, path, query and
// body first; then the same without the body; then the same call in another scenario.
export function recordingFor(recorded, call, scenario) {
  const same = (r) => r.method === call.method && r.path === call.path && (r.query ?? '') === call.query;
  return recorded.find((r) => same(r) && r.scenario === scenario && r.bodyHash === call.bodyHash)
    ?? recorded.find((r) => same(r) && r.scenario === scenario)
    ?? recorded.find((r) => same(r));
}

const clip = (text) => (text.length > BODY_KEPT ? `${text.slice(0, BODY_KEPT)}…` : text);
const listen = (server, port) => new Promise((resolve) => {
  server.once('error', (error) => resolve(error));
  server.listen(port, '127.0.0.1', () => { server.removeAllListeners('error'); resolve(null); });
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

// Starts every dependency and the control address. { control, stop, notes,
// recordings, problem }. record: level 2 dependencies send the calls on and
// keep the answers (only `run old --record`).
export async function startOutside(root, deps, { record = false, bddDir = path.join(root, 'tests', 'bdd') } = {}) {
  const servers = [];
  const notes = [];
  const recordings = new Map(); // `${name}\n${feature}` -> [answers]
  let current = null; // { feature, scenario, line, calls: {}, mails: {}, replies: [], pending: 0, seen: {} }
  const rulesCache = new Map();
  const rulesOf = (name, feature) => {
    const key = `${name}\n${feature}`;
    if (!rulesCache.has(key)) {
      const r = replyRules(bddDir, name, feature);
      for (const p of r.problems) if (!notes.includes(p)) notes.push(p);
      rulesCache.set(key, r);
    }
    return rulesCache.get(key);
  };
  const note = (text) => { if (!notes.includes(text) && notes.length < 50) notes.push(text); };
  const keep = (kind, name, item) => {
    if (!current) return;
    const list = (current[kind][name] ??= []);
    if (list.length < 200) list.push(item); else current.cut = true;
  };

  const stop = async () => { await Promise.all(servers.map((s) => new Promise((resolve) => { s.close(() => resolve()); s.closeAllConnections?.(); }))); };
  const fail = async (problem) => { await stop(); return { problem }; };

  for (const dep of deps) {
    if (dep.kind === 'http') {
      const server = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x');
        const bytes = await readBody(req);
        const text = bytes.toString('utf8');
        const call = { method: req.method, path: u.pathname, query: u.search, bodyHash: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
        const scenario = current?.scenario ?? null;
        const feature = current?.feature ?? null;
        if (current) current.pending += 1;
        const item = { method: call.method, path: call.path, ...(call.query ? { query: call.query } : {}), ...(bytes.length ? { body: clip(text), contentType: String(req.headers['content-type'] ?? '') } : {}), status: 0, answeredBy: '' };
        keep('calls', dep.name, item);
        try {
          const set = current?.replies.find((r) => r.name === dep.name && ruleFits(r.rule, call, scenario));
          const rules = feature ? rulesOf(dep.name, feature) : { own: [], shared: [], recorded: [] };
          const fromFile = set ? null : [...rules.own, ...rules.shared].find((r) => ruleFits(r, call, scenario));
          let reply = set?.rule ?? fromFile;
          item.answeredBy = set ? 'step' : fromFile ? 'file' : '';
          if (!reply && dep.level === 2 && !record) {
            const r = recordingFor(rules.recorded, call, scenario);
            if (r) { reply = r; item.answeredBy = 'recording'; }
          }
          if (!reply && (dep.level === 1 || (dep.level === 2 && record))) {
            const target = new URL(dep.target);
            const to = new URL(`${target.pathname.replace(/\/+$/, '')}${call.path}${call.query}`, target.origin);
            const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding'].includes(k)));
            try {
              const r = await fetch(to, { method: call.method, headers, body: ['GET', 'HEAD'].includes(call.method) ? undefined : bytes, redirect: 'manual', signal: AbortSignal.timeout(30000) });
              const answer = Buffer.from(await r.arrayBuffer());
              const keepHeaders = Object.fromEntries(['content-type', 'location'].map((k) => [k, r.headers.get(k)]).filter(([, v]) => v));
              reply = { status: r.status, headers: keepHeaders, bodyBase64: answer.toString('base64') };
              item.answeredBy = 'target';
              if (dep.level === 2 && feature) {
                const key = `${dep.name}\n${feature}`;
                const list = recordings.get(key) ?? [];
                list.push({ scenario, method: call.method, path: call.path, query: call.query, bodyHash: call.bodyHash, ...reply });
                recordings.set(key, list);
              }
            } catch (error) {
              note(`${dep.name}: ${call.method} ${call.path} could not reach ${dep.target} (${error.message})`);
            }
          }
          if (!reply) {
            note(`${dep.name}: nothing answers ${call.method} ${call.path}${call.query}${scenario ? ` (${scenario})` : ''}; it got 501. Add a reply in tests/bdd/${STUBS_DIR}/${dep.name}/${dep.level === 2 ? ' or record it with run old --record' : ''}`);
            reply = { status: 501, body: `spec-relay: no reply for ${call.method} ${call.path}` };
            item.answeredBy = 'none';
          }
          item.status = Number(reply.status) || 200;
          send(res, reply);
        } catch (error) {
          note(`${dep.name}: ${error.message}`);
          if (!res.headersSent) send(res, { status: 500, body: 'spec-relay: the stub failed' });
        } finally { if (current) current.pending -= 1; }
      });
      const error = await listen(server, dep.port);
      if (error) return fail(`${dep.name}: port ${dep.port} on 127.0.0.1 is in use (${error.code ?? error.message}); stop what uses it or change the port in tests/bdd/${STUBS_FILE} and in both systems' settings`);
      servers.push(server);
    } else if (dep.kind === 'mail' && dep.port) {
      const server = net.createServer((socket) => smtpSession(socket, {
        begin: () => { if (current) current.pending += 1; },
        done: () => { if (current) current.pending -= 1; },
        mail: (raw, envelopeTo) => {
          try { keep('mails', dep.name, parseMail(raw, { envelopeTo })); } catch (error) { note(`${dep.name}: a mail could not be read (${error.message})`); }
        },
      }));
      const error = await listen(server, dep.port);
      if (error) return fail(`${dep.name}: port ${dep.port} on 127.0.0.1 is in use (${error.code ?? error.message}); stop what uses it or change the port in tests/bdd/${STUBS_FILE} and in both systems' settings`);
      servers.push(server);
    }
  }
  const folders = deps.filter((d) => d.kind === 'mail' && d.folder).map((d) => ({ name: d.name, dir: path.resolve(root, d.folder) }));
  const listFolder = (dir) => { try { return fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.eml')); } catch { return []; } };
  const readFolders = () => {
    if (!current) return;
    for (const f of folders) {
      const fresh = listFolder(f.dir).filter((n) => !current.seen[f.name].has(n)).sort();
      for (const n of fresh) {
        current.seen[f.name].add(n);
        try { keep('mails', f.name, parseMail(fs.readFileSync(path.join(f.dir, n)))); } catch (error) { note(`${f.name}: ${n} could not be read (${error.message})`); }
      }
    }
  };
  const settle = async () => {
    for (const until = Date.now() + 3000; current && current.pending > 0 && Date.now() < until;) await sleep(50);
    if (folders.length) await sleep(150);
    readFolders();
  };

  // The control address the scenarios use.
  const control = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = (await readBody(req)).toString('utf8');
    let data = {};
    try { data = body ? JSON.parse(body) : {}; } catch { /* empty */ }
    const answer = (value) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (u.pathname === '/begin') {
      for (const f of folders) fs.mkdirSync(f.dir, { recursive: true });
      current = { feature: data.feature ?? null, scenario: data.scenario ?? null, line: data.line ?? null, calls: {}, mails: {}, replies: [], pending: 0, seen: Object.fromEntries(folders.map((f) => [f.name, new Set(listFolder(f.dir))])) };
      return answer({ ok: true });
    }
    if (u.pathname === '/reply') {
      if (!current) return answer({ error: 'no scenario is running' });
      if (!deps.some((d) => d.name === data.name && d.kind === 'http')) return answer({ error: `tests/bdd/${STUBS_FILE} has no http dependency named ${data.name}` });
      current.replies.unshift({ name: data.name, rule: data.rule ?? {} });
      return answer({ ok: true });
    }
    if (u.pathname === '/calls') {
      await settle();
      return answer({ calls: current?.calls ?? {}, mails: current?.mails ?? {} });
    }
    if (u.pathname === '/end') {
      await settle();
      const result = { calls: current?.calls ?? {}, mails: current?.mails ?? {}, ...(current?.cut ? { cut: true } : {}) };
      current = null;
      return answer(result);
    }
    res.writeHead(404); res.end();
  });
  const error = await listen(control, 0);
  if (error) return fail(`the kit's control address could not start: ${error.message}`);
  servers.push(control);
  return {
    control: `http://127.0.0.1:${control.address().port}`,
    notes,
    // The recordings of a `run old --record`, written next to the reply files.
    writeRecordings(features) {
      const written = [];
      for (const dep of deps.filter((d) => d.kind === 'http' && d.level === 2)) {
        for (const feature of features) {
          const list = recordings.get(`${dep.name}\n${feature}`) ?? [];
          const file = path.join(bddDir, STUBS_DIR, dep.name, `${feature}.recorded.json`);
          if (!list.length) { if (fs.existsSync(file)) { fs.rmSync(file); written.push(`${posix(path.relative(root, file))} (removed: no calls)`); } continue; }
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

// Enough SMTP for a system to hand over a mail: no relay, no authentication.
export function smtpSession(socket, { mail, begin = () => {}, done = () => {} }) {
  let buffer = Buffer.alloc(0);
  let inData = false;
  let to = [];
  let busy = false;
  const say = (line) => { if (!socket.destroyed) socket.write(`${line}\r\n`); };
  const finish = () => { if (busy) { busy = false; done(); } };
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
        const cut = text.slice(0, end).length;
        const rest = text.slice(end).replace(/^(\r\n)?\.\r\n/, '');
        const raw = Buffer.from(text.slice(0, cut).replace(/(^|\r\n)\.\./g, '$1.'), 'latin1');
        buffer = Buffer.from(rest, 'latin1');
        inData = false;
        mail(raw, to);
        to = [];
        finish();
        say('250 2.0.0 accepted');
        continue;
      }
      const i = buffer.indexOf('\r\n');
      if (i < 0) { if (buffer.length > 64 * 1024) socket.destroy(); return; }
      const line = buffer.subarray(0, i).toString('utf8');
      buffer = buffer.subarray(i + 2);
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === 'EHLO') { socket.write('250-spec-relay\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 SIZE 52428800\r\n'); }
      else if (verb === 'HELO') say('250 spec-relay');
      else if (verb === 'MAIL') { if (!busy) { busy = true; begin(); } to = []; say('250 2.1.0 ok'); }
      else if (verb === 'RCPT') { const m = line.match(/<([^>]*)>/); if (m) to.push(m[1]); say('250 2.1.5 ok'); }
      else if (verb === 'DATA') { inData = true; say('354 end with <CRLF>.<CRLF>'); }
      else if (verb === 'RSET') { to = []; finish(); say('250 2.0.0 ok'); }
      else if (verb === 'NOOP') say('250 2.0.0 ok');
      else if (verb === 'QUIT') { say('221 2.0.0 bye'); socket.end(); finish(); return; }
      else say('502 5.5.2 not here');
    }
  });
}

// The calls and mails of one scenario as the run compares them: bodies as JSON
// with sorted keys where they are JSON.
export function outsideKey(item) {
  if ('subject' in item) return JSON.stringify([item.to, item.cc ?? [], item.subject, item.body]);
  let body = item.body ?? '';
  try { body = JSON.stringify(sortKeys(JSON.parse(body))); } catch { /* not JSON */ }
  return JSON.stringify([item.method, item.path, item.query ?? '', body]);
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
