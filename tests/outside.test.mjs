// The outside systems the kit plays during a run (scripts/outside.mjs) and the
// mails it reads (scripts/mail.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { tempDir, write } from './helpers.mjs';
import { parseMail, decodeWords } from '../scripts/mail.mjs';
import { readOutside, replyRules, ruleFits, recordingFor, startOutside, outsideKey, summarizeKeys, bodyHash, bodyText, sortedQuery, maskQuery, maskBody } from '../scripts/outside.mjs';
import { outsideDifferences, findGaps, summarizeComparison, differenceLines } from '../scripts/bdd-trail.mjs';
import { stepOwner } from '../scripts/bdd-model.mjs';

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const post = async (base, where, body) => (await fetch(`${base}${where}`, { method: 'POST', body: JSON.stringify(body ?? {}) })).json();

test('mails as the business reads them: ISO-2022-JP, Shift_JIS, quoted-printable, multipart, Bcc', () => {
  // What PHP's mb_send_mail hands to sendmail.
  const jis = Buffer.concat([
    Buffer.from('To: member@example.com\r\nSubject: =?ISO-2022-JP?B?GyRCJDRDbUo4JCIkaiQsJEgbKEI=?=\r\n =?ISO-2022-JP?B?GyRCJCYkNCQ2JCQkXiQ5GyhC?=\r\nFrom: shop@example.com\r\nContent-Type: text/plain; charset=ISO-2022-JP\r\nContent-Transfer-Encoding: 7bit\r\n\r\n', 'latin1'),
    Buffer.from('\x1b$BCmJ8HV9f!\'\x1b(BA\r\n', 'latin1'),
  ]);
  assert.deepEqual(parseMail(jis), { from: 'shop@example.com', to: ['member@example.com'], cc: [], subject: 'ご注文ありがとうございます', body: '注文番号：A', attachments: [], charset: 'iso-2022-jp' });
  // Old PHP's mail() with a raw JIS subject, a display name with a comma, RFC 2231 file names, no closing boundary.
  const odd = parseMail(Buffer.concat([Buffer.from('To: "Yamada, Taro" <a@b.jp>, c@d.jp\r\nSubject: \x1b$B4A;z\x1b(B\r\nContent-Type: multipart/mixed; boundary=X\r\n\r\n--X\r\nContent-Type: text/plain; charset=x-unknown\r\n\r\nhi\r\n--X\r\nContent-Disposition: attachment; filename*=UTF-8\'\'%E8%AB%8B%E6%B1%82.pdf\r\n\r\nAA\r\n', 'latin1')]));
  assert.deepEqual([odd.to, odd.subject, odd.body, odd.attachments, odd.warnings], [['a@b.jp', 'c@d.jp'], '漢字', 'hi', ['請求.pdf'], ['charset x-unknown is not known; read as UTF-8']]);
  // Shift_JIS in quoted-printable, a Q-encoded subject, and a Bcc only the envelope knows.
  const qp = 'From: "Shop" <shop@example.com>\r\nTo: a@example.com\r\nSubject: =?UTF-8?Q?=E6=B3=A8=E6=96=87_OK?=\r\nContent-Type: text/plain; charset=Shift_JIS\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n=92=8D=95=B6=\r\n=82=C5=82=B7\r\n';
  const m = parseMail(qp, { envelopeTo: ['a@example.com', 'audit@example.com'] });
  assert.deepEqual([m.from, m.to, m.bcc, m.subject, m.body], ['shop@example.com', ['a@example.com'], ['audit@example.com'], '注文 OK', '注文です']);
  // HTML only, with an attachment: the text of the HTML, the attachment by name.
  const multi = 'To: b@example.com\r\nSubject: x\r\nContent-Type: multipart/mixed; boundary="B1"\r\n\r\n--B1\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n<p>こんにちは<br>二行目</p>\r\n--B1\r\nContent-Type: application/pdf; name="=?UTF-8?B?6KuL5rGC5pu4LnBkZg==?="\r\nContent-Disposition: attachment; filename="=?UTF-8?B?6KuL5rGC5pu4LnBkZg==?="\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==\r\n--B1--\r\n';
  const h = parseMail(multi);
  assert.deepEqual([h.body, h.attachments], ['こんにちは\n二行目', ['請求書.pdf']]);
  assert.equal(decodeWords('=?UTF-8?B?44GC?= =?UTF-8?B?44GE?= x'), 'あい x');
});

test('stubs.json: kinds, levels, ports and the mail folder are checked before a run', () => {
  const root = tempDir();
  write(root, 'tests/bdd/stubs.json', JSON.stringify({
    pay: { kind: 'http', port: 9101, level: 4 },
    zip: { kind: 'http', port: 9102, level: 2 },
    'bad name': { kind: 'http', port: 1, level: 4 },
    same: { kind: 'http', port: 9101, level: 3 },
    mail: { kind: 'mail', folder: 'tests/bdd/mail' },
    odd: { kind: 'ftp' },
  }));
  const { deps, problems } = readOutside(root);
  assert.deepEqual(deps.map((d) => d.name), ['pay', 'same']);
  assert.match(problems.join('\n'), /zip: level 2 needs "target"/);
  assert.match(problems.join('\n'), /bad name: a name of letters/);
  assert.match(problems.join('\n'), /same: port 9101 is also pay's/);
  assert.match(problems.join('\n'), /mail: the folder must be outside tests\/bdd\//);
  assert.match(problems.join('\n'), /odd: kind "http" or "mail"/);
  assert.deepEqual(readOutside(tempDir()), { deps: [], problems: [] });
});

test('stubs.json: a target calls go on to is guarded like --base', () => {
  const root = tempDir();
  const stubs = (target, level = 1) => write(root, 'tests/bdd/stubs.json', JSON.stringify({ zip: { kind: 'http', port: 9102, level, target } }));
  // This machine needs no naming, by loopback address or by name.
  for (const target of ['http://127.0.0.1:8080/api', 'http://localhost:8080', 'http://[::1]:8080']) {
    stubs(target);
    assert.deepEqual(readOutside(root).problems, [], target);
  }
  // Another host only when the person named it with --allow-host.
  stubs('https://zip.test.example.jp');
  assert.match(readOutside(root).problems.join('\n'), /zip: "target" https:\/\/zip\.test\.example\.jp\/ is not this machine.*--allow-host zip\.test\.example\.jp/);
  assert.deepEqual(readOutside(root, undefined, ['zip.test.example.jp']).problems, []);
  // A level 2 recording target is guarded the same way, and so is a target
  // written on a level that never sends (it would be a trap if the level changed).
  stubs('https://api.example.com', 2);
  assert.match(readOutside(root).problems.join('\n'), /--allow-host api\.example\.com/);
  stubs('https://api.example.com', 4);
  assert.match(readOutside(root).problems.join('\n'), /--allow-host api\.example\.com/);
  // Only http(s), no credentials, no query or fragment.
  // A target that is not a URL at all is not echoed: it may hold a sign-in or a key.
  stubs('http://u:pw@bad host/x?k=sec', 3);
  {
    const text = readOutside(root).problems.join('\n');
    assert.match(text, /"target" is not a URL/);
    assert.doesNotMatch(text, /pw|k=sec/);
  }
  stubs('ftp://127.0.0.1/files', 2);
  assert.match(readOutside(root).problems.join('\n'), /is not an http or https URL/);
  stubs('https://user:pass@127.0.0.1/api', 2);
  assert.match(readOutside(root).problems.join('\n'), /holds a user name or password/);
  stubs('http://127.0.0.1/api?key=secret', 2);
  assert.match(readOutside(root).problems.join('\n'), /has a query or a fragment/);
  stubs('http://127.0.0.1/api#fragsecret', 2);
  {
    const text = readOutside(root).problems.join('\n');
    assert.match(text, /has a query or a fragment/);
    assert.doesNotMatch(text, /fragsecret/);
  }
  // Credentials, query or fragment never leak in other target errors either.
  stubs('http://alice:s3cr3tpass@127.0.0.1/api?key=topsecret#fragsecret', 2);
  {
    const text = readOutside(root).problems.join('\n');
    assert.match(text, /holds a user name or password/);
    assert.match(text, /has a query or a fragment/);
    assert.doesNotMatch(text, /alice|s3cr3tpass|topsecret|fragsecret/);
  }
  stubs('https://alice:s3cr3tpass@api.example.com/api?key=topsecret#fragsecret', 2);
  {
    const text = readOutside(root).problems.join('\n');
    assert.match(text, /holds a user name or password/);
    assert.match(text, /has a query or a fragment/);
    assert.match(text, /"target" https:\/\/api\.example\.com\/api is not this machine.*--allow-host api\.example\.com/);
    assert.doesNotMatch(text, /alice|s3cr3tpass|topsecret|fragsecret/);
  }
  stubs('ftp://alice:s3cr3tpass@127.0.0.1/files?key=topsecret#fragsecret', 2);
  {
    const text = readOutside(root).problems.join('\n');
    assert.match(text, /"target" ftp:\/\/127\.0\.0\.1\/files is not an http or https URL/);
    assert.doesNotMatch(text, /alice|s3cr3tpass|topsecret|fragsecret/);
  }
  stubs('mailto:alice:s3cr3tpass@example.com?subject=topsecret#fragsecret', 2);
  {
    const text = readOutside(root).problems.join('\n');
    assert.match(text, /"target" mailto: is not an http or https URL/);
    assert.doesNotMatch(text, /alice|s3cr3tpass|topsecret|fragsecret/);
  }
});

test('replies: a step first, then the feature\'s own file, then the shared ones; recordings by scenario', () => {
  const root = tempDir();
  const bdd = path.join(root, 'tests', 'bdd');
  write(root, 'tests/bdd/stubs/pay/common.json', JSON.stringify([{ method: 'POST', path: '/charges', status: 200, json: { shared: true } }]));
  write(root, 'tests/bdd/stubs/pay/ORD.json', JSON.stringify([{ method: 'POST', path: '/charges', scenario: 'ORD-002', status: 402 }, { path: '/charges/*', query: { full: 1 }, status: 200 }]));
  write(root, 'tests/bdd/stubs/pay/ORD.recorded.json', JSON.stringify([{ scenario: 'ORD-001', method: 'GET', path: '/rate', query: '', bodyHash: 'x', status: 200, bodyBase64: 'MQ==' }]));
  write(root, 'tests/bdd/stubs/pay/EXP.recorded.json', JSON.stringify([{ scenario: 'EXP-001', method: 'GET', path: '/rate', query: '', status: 500 }]));
  const r = replyRules(bdd, 'pay', 'ORD');
  assert.deepEqual([r.own.length, r.shared.length, r.recorded.length], [2, 1, 1]);
  const call = { method: 'POST', path: '/charges', query: '' };
  assert.equal(ruleFits(r.own[0], call, 'ORD-002'), true);
  assert.equal(ruleFits(r.own[0], call, 'ORD-001'), false);
  assert.equal(ruleFits(r.own[1], { method: 'GET', path: '/charges/7', query: '?full=1' }, 'ORD-001'), true);
  assert.equal(ruleFits(r.own[1], { method: 'GET', path: '/charges/7', query: '' }, 'ORD-001'), false);
  assert.deepEqual([recordingFor(r.recorded, { method: 'GET', path: '/rate', query: '', bodyHash: 'x' }, 'ORD-001').own, recordingFor(r.recorded, { method: 'GET', path: '/rate', query: '', bodyHash: 'y' }, 'ORD-009').reply.status], [true, 200]);
  assert.equal(recordingFor(r.recorded, { method: 'GET', path: '/rate', query: '', bodyHash: 'y' }, 'ORD-009').own, false);
  // Each feature owns its replies and recordings: another feature's do not unsettle it.
  assert.equal(stepOwner('stubs/pay/ORD.json', ['ORD', 'EXP']), 'ORD');
  assert.equal(stepOwner('stubs/pay/exp.recorded.json', ['ORD', 'EXP']), 'EXP');
  assert.equal(stepOwner('stubs/pay/ORD/a.json', ['ORD', 'EXP']), 'ORD');
  assert.equal(stepOwner('stubs/pay/common.json', ['ORD', 'EXP']), null);
  assert.equal(stepOwner('stubs.json', ['ORD', 'EXP']), null);
});

test('a run\'s outside systems: replies, calls, 501 for what nothing answers, SMTP and a pickup folder', async () => {
  const root = tempDir();
  const bdd = path.join(root, 'tests', 'bdd');
  write(root, 'tests/bdd/stubs/pay/ORD.json', JSON.stringify([{ method: 'POST', path: '/charges', status: 201, json: { id: 'C-1' } }]));
  const [payPort, smtpPort] = [await freePort(), await freePort()];
  const deps = [{ name: 'pay', kind: 'http', port: payPort, level: 4 }, { name: 'mail', kind: 'mail', port: smtpPort, folder: 'mailbox', level: 4 }];
  const o = await startOutside(root, deps, { bddDir: bdd });
  assert.equal(o.problem, undefined);
  try {
    await post(o.control, '/begin', { feature: 'ORD', scenario: 'ORD-001', line: 9 });
    const charged = await fetch(`http://127.0.0.1:${payPort}/charges`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"amount":3700}' });
    assert.deepEqual([charged.status, await charged.json()], [201, { id: 'C-1' }]);
    assert.equal((await fetch(`http://127.0.0.1:${payPort}/refunds`, { method: 'POST' })).status, 501);
    // A step's own reply wins for its scenario.
    assert.deepEqual(await post(o.control, '/reply', { name: 'pay', rule: { method: 'POST', path: '/charges', status: 402 } }), { ok: true });
    assert.equal((await fetch(`http://127.0.0.1:${payPort}/charges`, { method: 'POST', body: '{}' })).status, 402);
    assert.match((await post(o.control, '/reply', { name: 'nope', rule: {} })).error, /no http dependency named nope/);
    // SMTP with AUTH LOGIN (the kit takes any name and password), with a line that starts with a dot.
    await new Promise((resolve, reject) => {
      const steps = ['EHLO t', 'AUTH LOGIN', 'dXNlcg==', 'cGFzcw==', 'MAIL FROM:<shop@example.com>', 'RCPT TO:<member@example.com>', 'DATA', 'To: member@example.com\r\nSubject: =?UTF-8?B?44GC?=\r\n\r\n..dot\r\nok\r\n.', 'QUIT'];
      const s = net.connect(smtpPort, '127.0.0.1');
      let buf = '';
      // biome-ignore lint/suspicious/noAssignInExpressions: loops while complete SMTP reply lines remain in the buffer.
      s.on('data', (d) => { buf += d; let m; while ((m = buf.match(/^\d{3} .*\r\n/m))) { buf = buf.slice(m.index + m[0].length); const next = steps.shift(); if (next === undefined) { s.end(); return; } s.write(`${next}\r\n`); } });
      s.on('close', resolve); s.on('error', reject);
    });
    // A pickup folder: only the files that came during the scenario.
    fs.writeFileSync(path.join(root, 'mailbox', 'b.eml'), 'To: x@example.com\r\nSubject: picked\r\n\r\nbody\r\n');
    const seen = await post(o.control, '/end');
    assert.deepEqual(seen.totals.calls.pay, summarizeKeys(seen.calls.pay.map(outsideKey)));
    assert.deepEqual(seen.totals.mails.mail, summarizeKeys(seen.mails.mail.map(outsideKey)));
    assert.deepEqual(seen.calls.pay.map((c) => [c.method, c.path, c.body ?? '', c.status, c.answeredBy]), [['POST', '/charges', '{"amount":3700}', 201, 'file'], ['POST', '/refunds', '', 501, 'none'], ['POST', '/charges', '{}', 402, 'step']]);
    assert.deepEqual(seen.mails.mail.map((m) => [m.to, m.subject, m.body]), [[['member@example.com'], 'あ', '.dot\nok'], [['x@example.com'], 'picked', 'body']]);
    assert.match(o.notes.join('\n'), /pay: nothing answers POST \/refunds \(ORD-001\); it got 501/);
    // The next scenario starts empty, and an old mail in the folder does not come back.
    await post(o.control, '/begin', { feature: 'ORD', scenario: 'ORD-002' });
    assert.deepEqual(await post(o.control, '/end'), { calls: {}, mails: {} });
    // The path as the system sent it: a double slash is not read as a host.
    await post(o.control, '/begin', { feature: 'ORD', scenario: 'ORD-003' });
    assert.equal((await fetch(`http://127.0.0.1:${payPort}//charges?b=2&a=1`, { method: 'POST' })).status, 501);
    assert.deepEqual((await post(o.control, '/end')).calls.pay.map((c) => [c.path, c.query]), [['//charges', '?b=2&a=1']]);
  } finally { await o.stop(); }
  // A port in use is named before anything runs.
  const busy = http.createServer().listen(payPort, '127.0.0.1');
  await new Promise((resolve) => { busy.on('listening', resolve); });
  try { assert.match((await startOutside(root, deps, { bddDir: bdd })).problem, new RegExp(`pay: port ${payPort} on 127.0.0.1 is in use`)); } finally { busy.close(); }
});

test('依存先ごとに外部送信の201件目を比較し、集計のない打ち切りは未比較にする', async () => {
  const root = tempDir();
  const port = await freePort();
  write(root, 'tests/bdd/stubs/wh/ORD.json', JSON.stringify([{ method: 'POST', path: '/orders', status: 201 }]));
  const server = await startOutside(root, [{ name: 'wh', kind: 'http', port, level: 4 }]);
  const record = async last => {
    await post(server.control, '/begin', { feature: 'ORD', scenario: 'ORD-001' });
    for (let i = 0; i < 201; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/orders`, { method: 'POST', body: i === 200 ? last : 'same' });
      assert.equal(res.status, 201);
      await res.text();
    }
    return post(server.control, '/end');
  };
  const feature = { id: 'ORD', scenarios: [{ id: 'ORD-001', hash: 'h', tags: [], pickles: [{ line: 3, values: null }] }] };
  const run = outside => ({ scenarios: { 'ORD-001': { hash: 'h', pickles: [{ line: 3, status: 'passed', outside, writeCounts: [] }] } } });
  try {
    const a = await record('same'); const b = await record('other');
    assert.equal(a.cut, true);
    assert.equal(a.calls.wh.length, 200);
    assert.deepEqual(a.calls, b.calls);
    assert.deepEqual(a.totals.calls.wh, summarizeKeys(Array(201).fill(outsideKey(a.calls.wh[0]))));
    assert.equal(summarizeComparison(feature, run(a), run(a)).equal, 1);
    const diff = summarizeComparison(feature, run(a), run(b));
    assert.equal(diff.different, 1);
    assert.equal(diff.notices[0].code, 'outside-cut');
    assert.match(differenceLines(diff.scenarios).join(), /wh.*旧201件・新201件/);
    delete b.totals;
    const missing = summarizeComparison(feature, run(a), run(b));
    assert.equal(missing.incomplete, 1);
    assert.equal(missing.issues[0].code, 'outside-incomplete');
    assert.deepEqual(differenceLines(missing.scenarios), []);
  } finally { await server.stop(); }
});

test('level 1 sends every call on; level 2 records once with --record and plays the recording back', async () => {
  const root = tempDir();
  const bdd = path.join(root, 'tests', 'bdd');
  let hits = 0;
  const target = http.createServer((req, res) => { hits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ zip: req.url })); });
  await new Promise((resolve) => { target.listen(0, '127.0.0.1', resolve); });
  const targetUrl = `http://127.0.0.1:${target.address().port}/api`;
  try {
    const port = await freePort();
    for (const level of [1, 2]) {
      const deps = [{ name: 'zip', kind: 'http', port, level, target: targetUrl }];
      // Recording (level 2 with --record) or the test environment (level 1).
      const o = await startOutside(root, deps, { bddDir: bdd, record: level === 2 });
      try {
        await post(o.control, '/begin', { feature: 'ORD', scenario: 'ORD-001' });
        assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/zip/1000001?full=1`)).json(), { zip: '/api/zip/1000001?full=1' });
        const seen = await post(o.control, '/end');
        assert.equal(seen.calls.zip[0].answeredBy, 'target');
        assert.deepEqual(o.writeRecordings(['ORD']), level === 2 ? ['tests/bdd/stubs/zip/ORD.recorded.json'] : []);
      } finally { await o.stop(); }
    }
    assert.equal(hits, 2);
    // Played back: the test environment is not called again.
    const o = await startOutside(root, [{ name: 'zip', kind: 'http', port, level: 2, target: targetUrl }], { bddDir: bdd });
    try {
      await post(o.control, '/begin', { feature: 'ORD', scenario: 'ORD-001' });
      assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/zip/1000001?full=1`)).json(), { zip: '/api/zip/1000001?full=1' });
      assert.equal((await post(o.control, '/end')).calls.zip[0].answeredBy, 'recording');
    } finally { await o.stop(); }
    assert.equal(hits, 2);
  } finally { target.close(); }
});

test('old and new: the same calls and mails, JSON keys in any order; an answer not from the real system needs @推定', () => {
  const call = (body) => ({ method: 'POST', path: '/shipments', body });
  assert.equal(outsideKey(call('{"a":1,"b":2}')), outsideKey(call('{"b":2,"a":1}')));
  const pickle = (calls, mails = {}) => ({ outside: { calls, mails } });
  assert.deepEqual(outsideDifferences(pickle({ wh: [call('{"order":"A-1","total":3700}')] }), pickle({ wh: [call('{"total":3700,"order":"A-1"}')] })), []);
  const d = outsideDifferences(pickle({ wh: [call('{"total":3700}')] }, { mail: [{ to: ['m@example.com'], subject: 'ご注文', body: 'x' }] }), pickle({ wh: [call('{"total":3200}')] }));
  assert.deepEqual(d.map((x) => [x.name, x.kind, x.onlyOld, x.onlyNew]), [
    ['wh', 'calls', ['POST /shipments (other content)'], ['POST /shipments (other content)']],
    ['mail', 'mails', ['mail 「ご注文」 to m@example.com'], []],
  ]);
  assert.equal(outsideDifferences({}, pickle({}))[0].kind, 'error');
  // Gaps: answers made from a contract without @推定, and a call nothing answered.
  const feature = { id: 'ORD', scenarios: [{ id: 'ORD-001', hash: 'h', tags: [], pickles: [{ line: 3 }], steps: [], background: [] }] };
  const oldRun = { scenarios: { 'ORD-001': { hash: 'h', status: 'passed', pickles: [{ line: 3, status: 'passed', outside: { calls: { zip: [{ method: 'GET', path: '/z', answeredBy: 'file' }, { method: 'GET', path: '/y', answeredBy: 'none' }] }, mails: {} } }] } } };
  const g = findGaps(feature, oldRun, [], [{ name: 'zip', kind: 'http', level: 3 }]);
  assert.match(g.problems.join('\n'), /ORD-001: got answers that are not the real system's from zip \(level 3\) but has no @推定/);
  // A hand-written answer for a level 1 or 2 system is a guess too; level 4 is answered by hand by design.
  assert.match(findGaps(feature, oldRun, [], [{ name: 'zip', kind: 'http', level: 1 }]).problems.join('\n'), /from zip \(level 1\) but has no @推定/);
  assert.doesNotMatch(findGaps(feature, oldRun, [], [{ name: 'zip', kind: 'http', level: 4 }]).problems.join('\n'), /no @推定/);
  const other = { scenarios: { 'ORD-001': { ...oldRun.scenarios['ORD-001'], pickles: [{ line: 3, status: 'passed', outside: { calls: { zip: [{ method: 'GET', path: '/z', answeredBy: 'recording of another call' }] }, mails: {} } }] } } };
  assert.match(findGaps(feature, other, [], [{ name: 'zip', kind: 'http', level: 2 }]).problems.join('\n'), /zip \(level 2, a recording of another call\)/);
  assert.match(g.problems.join('\n'), /ORD-001: zip had no reply for GET \/y \(it got 501\)/);
  feature.scenarios[0].tags = ['@推定'];
  assert.doesNotMatch(findGaps(feature, oldRun, [], [{ name: 'zip', kind: 'http', level: 3 }]).problems.join('\n'), /no @推定/);
});

test('two texts in Shift_JIS never compare as one: forms, queries and bodies; UTF-8 compares as before', () => {
  const form = 'application/x-www-form-urlencoded';
  const h = (text, type = form) => bodyHash(Buffer.from(text), type);
  assert.notEqual(h('name=%82%A0'), h('name=%82%A2'));
  assert.equal(h('b=1&name=%82%A0'), h('name=%82%a0&b=1'), 'the order and the case of %xx say nothing');
  assert.notEqual(sortedQuery('?q=%82%A0'), sortedQuery('?q=%82%A2'));
  const xml = (bytes) => bodyHash(Buffer.concat([Buffer.from('<n>'), Buffer.from(bytes), Buffer.from('</n>')]), 'text/xml; charset=Shift_JIS');
  assert.notEqual(xml([0x82, 0xa0]), xml([0x82, 0xa2]));
  // What recordings made before hold: the same hashes for UTF-8.
  const before = (text) => `?${new URLSearchParams([...new URLSearchParams(text)].sort((a, b) => (a[0] < b[0] ? -1 : 1)))}`;
  for (const q of ['b=2&a=%E3%81%82+x', 'a=1&b', 'x=a%2Bb&y=100%']) assert.equal(sortedQuery(q), before(q));
  assert.equal(sortedQuery('?名=あ'), before('名=あ'));
  assert.equal(h('{"b":1,"a":2}', 'application/json'), h('{"a":2,"b":1}', 'application/json'));
  assert.equal(bodyText(Buffer.from([0x82, 0xa0]), 'text/xml; charset=Windows-31J'), 'あ');
  assert.equal(bodyText(Buffer.from([0x82, 0xa0])), 'あ');
  assert.equal(bodyText(Buffer.from('あ')), 'あ');
});

test('a Bcc counts however the mail came: a .NET pickup folder, a sendmail header, the envelope', () => {
  const head = 'From: shop@example.com\r\nTo: member@example.com\r\nSubject: order\r\n';
  const pickup = parseMail(Buffer.from(`X-Sender: shop@example.com\r\nX-Receiver: member@example.com\r\nX-Receiver: audit@example.com\r\n${head}\r\nbody\r\n`));
  const sendmail = parseMail(Buffer.from(`${head}Bcc: <audit@example.com>\r\n\r\nbody\r\n`));
  const smtp = parseMail(Buffer.from(`${head}\r\nbody\r\n`), { envelopeTo: ['member@example.com', 'audit@example.com'] });
  const none = parseMail(Buffer.from(`${head}\r\nbody\r\n`));
  assert.deepEqual([pickup.bcc, none.bcc], [['audit@example.com'], undefined]);
  assert.equal(outsideKey(pickup), outsideKey(smtp));
  assert.equal(outsideKey(sendmail), outsideKey(smtp));
  assert.notEqual(outsideKey(none), outsideKey(smtp));
});

test('keys, tokens and passwords never reach a run record or a recording; another value is still a difference', async () => {
  assert.equal(maskQuery('?key=abc&size=1&api_key=&accessToken=t%201'), `${maskQuery('?key=abc')}&size=1&api_key=&${maskQuery('accessToken=t%201')}`);
  assert.match(maskQuery('?key=abc'), /^\?key=\*{3}[0-9a-f]{6}$/);
  assert.equal(maskQuery(maskQuery('?key=abc')), maskQuery('?key=abc'), 'masking again changes nothing');
  assert.notEqual(maskQuery('?token=a'), maskQuery('?token=b'));
  assert.equal(maskQuery('?monkey=a&keyword=b&tokens=3'), '?monkey=a&keyword=b&tokens=3');
  assert.doesNotMatch(maskBody('{"client_secret":"s3\\"x","password" : 12345,"key":"size","n":{"apiKey":"k9"}}', 'application/json'), /s3|x"|12345|k9/);
  assert.match(maskBody('{"key":"size","password":"p"}', 'application/json'), /^\{"key":"size","password":"\*{3}[0-9a-f]{6}"\}$/);
  assert.doesNotMatch(maskBody('grant_type=password&password=hunter2', 'application/x-www-form-urlencoded'), /hunter2/);
  assert.match(maskBody('grant_type=password&password=hunter2', 'application/x-www-form-urlencoded'), /^grant_type=password&/);
  assert.match(maskBody('<a:Password x="1">hunter2</a:Password><Name>n</Name>', 'text/xml'), /^<a:Password x="1">\*{3}[0-9a-f]{6}<\/a:Password><Name>n<\/Name>$/);
  assert.doesNotMatch(maskBody('--b\r\nContent-Disposition: form-data; name="token"\r\n\r\nhunter2\r\n--b--', 'multipart/form-data; boundary=b'), /hunter2/);
  // Names as frameworks write them, and bodies whose type says something else.
  for (const name of ['user[password]', 'data[User][password]', 'password_confirmation', 'password2', 'pass', 'passwordConfirm', 'ctl00$Password', 'XApiKey', 'PassWord', 'パスワード']) assert.doesNotMatch(maskQuery(`?${encodeURIComponent(name)}=hunter2`), /hunter2/, name);
  for (const name of ['compass', 'passed', 'tokens', 'signal', 'monkey', 'pass_count']) assert.match(maskQuery(`?${name}=v1`), /=v1$/, name);
  for (const [body, type] of [
    ['<r><Password><![CDATA[hunter2<]]></Password></r>', 'application/x-www-form-urlencoded'],
    ['<login user="a" password="hunter2"/>', 'text/xml'],
    ['{"password":["hunter2","hunter2"]}', 'application/json'],
    ['--b\r\nContent-Disposition: form-data; name="token"\r\n\r\none\r\nhunter2\r\n--b--', 'multipart/form-data; boundary=b'],
    ['user=a&password=hunter2', ''], ['password=hunter2', 'text/plain'],
  ]) assert.doesNotMatch(maskBody(body, type), /hunter2/, body);
  assert.equal(maskBody('--b\r\nContent-Disposition: form-data; name="memo"\r\n\r\none\r\ntwo\r\n--b--', 'multipart/form-data; boundary=b'), '--b\r\nContent-Disposition: form-data; name="memo"\r\n\r\none\r\ntwo\r\n--b--');
  assert.equal(maskBody('<r><Name>n</Name><Token></Token></r>', 'text/xml'), '<r><Name>n</Name><Token></Token></r>');
  assert.equal(maskQuery('?q={"a":1}&r=%7B%22a%22%3A1%7D'), '?q={"a":1}&r=%7B%22a%22%3A1%7D');
  assert.equal(maskQuery('?sig=a%2fb+c'), maskQuery('?sig=a%2Fb%20c'), 'one value written in two ways is one');
  // Lists, objects and texts inside a text; what stands beside them stays as it is.
  for (const [body, type, masked] of [
    ['{"users":[{"name":"a","password":"hunter2"},{"n":1}],"z":[1]}', 'application/json', /^\{"users":\[\{"name":"a","password":"\*{3}[0-9a-f]{6}"\},\{"n":1\}\],"z":\[1\]\}$/],
    ['{"password":["a]b","hunter2"],"n":[1]}', 'application/json', /^\{"password":"\*{3}[0-9a-f]{6}","n":\[1\]\}$/],
    ['{"credentials":{"id":1,"pin":"hunter2"},"n":null,"token":null}', 'application/json', /^\{"credentials":"\*{3}[0-9a-f]{6}","n":null,"token":null\}$/],
    ['<data><![CDATA[<password>hunter2</password>]]></data>', 'text/xml', /^<data><!\[CDATA\[<password>\*{3}[0-9a-f]{6}<\/password>\]\]><\/data>$/],
    ['<a password="hunter2>x" b="c"/>', 'text/xml', /^<a password="\*{3}[0-9a-f]{6}" b="c"\/>$/],
    ['<r q=\'5"\'>{"password":"hunter2"}</r>', 'text/xml', /^<r q='5"'>\{"password":"\*{3}[0-9a-f]{6}"\}<\/r>$/],
    ['--b\r\nContent-Disposition: form-data; name=password\r\n\r\nhunter2\r\n--b--', 'multipart/form-data; boundary=b', /\r\n\r\n\*{3}[0-9a-f]{6}\r\n--b--$/],
    [`n=1&json=${encodeURIComponent('{"password":"hunter2"}')}`, 'application/x-www-form-urlencoded', /^n=1&json=%7B%22password%22%3A%22\*{3}[0-9a-f]{6}%22%7D$/],
    ['json={"password":"hunter2"}', 'application/x-www-form-urlencoded', /^json=%7B%22password%22/],
    ['key=hunter2\nsize=10\nname=x', 'text/plain', /^key=\*{3}[0-9a-f]{6}\nsize=10\nname=x$/],
    ['--b\r\nContent-Type: text/xml\r\n\r\n<Password>hunter2</Password>\r\n--b--', 'multipart/related; boundary=b', /<Password>\*{3}[0-9a-f]{6}<\/Password>\r\n--b--$/],
    ['--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nhunt--er2\r\n--b--', 'multipart/form-data; boundary=b', /\r\n\r\n\*{3}[0-9a-f]{6}\r\n--b--$/],
  ]) { assert.match(maskBody(body, type), masked, body); assert.doesNotMatch(maskBody(body, type), /hunt/, body); }
  for (const same of ['<r>\n<Password />\n</r>\n', '{"a":"say \\"password\\": no","b":[{"c":1}]}', '<r><token>\n  <x>1</x></token></r>']) assert.equal(maskBody(same, ''), same);
  // Where the record cuts the body, the cut value is masked too; a big body takes no time.
  const pad = 'x'.repeat(7960);
  for (const [body, type] of [[`{"a":"${pad}","password":"hunter2hunter2`, 'application/json'], [`<r><a>${pad}</a><password>hunter2`, 'text/xml'], [`a=${pad}&password=hunter2`, 'application/x-www-form-urlencoded']]) assert.doesNotMatch(maskBody(`${body}${'hunter2'.repeat(200)}`, type), /hunter/, type);
  const began = Date.now();
  assert.match(maskQuery(`?token${'1'.repeat(5000)}x=1`), /x=1$/);
  for (const [unit, type] of [['a', 'application/x-www-form-urlencoded'], ['name="a" ', 'text/xml'], ['\\"', 'application/json'], ['<a>', 'text/xml'], ['"a":[', 'application/json'], ['--', 'multipart/form-data'], ['token1111111111', 'application/x-www-form-urlencoded'], ['<token>', 'text/xml'], ['"token":', 'application/json'], [' a="', 'text/xml']]) maskBody(`"${unit.repeat(3e6)}`.slice(unit === '\\"' ? 0 : 1), type);
  assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);

  const call = { method: 'GET', path: '/a', status: 200, answeredBy: 'target' };
  assert.equal(outsideKey({ ...call, query: '?key=abc' }), outsideKey({ ...call, query: maskQuery('?key=abc') }));

  const root = tempDir();
  const bdd = path.join(root, 'tests', 'bdd');
  const seenByTarget = [];
  const target = http.createServer((req, res) => { seenByTarget.push(req.url); res.end('ok'); });
  await new Promise((resolve) => { target.listen(0, '127.0.0.1', resolve); });
  try {
    const port = await freePort();
    const deps = [{ name: 'pay', kind: 'http', port, level: 2, target: `http://127.0.0.1:${target.address().port}` }];
    const send = () => fetch(`http://127.0.0.1:${port}/charge?api_key=SECRETQ&n=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: `{"password":"SECRETB","pad":"${'x'.repeat(9000)}"}` });
    for (const record of [true, false]) {
      const o = await startOutside(root, deps, { bddDir: bdd, record });
      try {
        await post(o.control, '/begin', { feature: 'ORD', scenario: 'ORD-001' });
        assert.equal(await (await send()).text(), 'ok');
        const step = await post(o.control, '/calls');
        assert.equal(step.calls.pay[0].query, '?api_key=SECRETQ&n=1', 'a step sees the call as it came');
        assert.match(step.calls.pay[0].body, /SECRETB/);
        const end = await post(o.control, '/end');
        assert.doesNotMatch(JSON.stringify(end), /SECRET/);
        assert.match(end.calls.pay[0].body, /^.{8000,8100}…$/);
        assert.equal(end.calls.pay[0].answeredBy, record ? 'target' : 'recording');
        if (record) {
          const [file] = o.writeRecordings(['ORD']);
          assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /SECRET/);
        }
      } finally { await o.stop(); }
    }
    assert.deepEqual(seenByTarget, ['/charge?api_key=SECRETQ&n=1'], 'the target gets the real key');
  } finally { target.close(); }
});
