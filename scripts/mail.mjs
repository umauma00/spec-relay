// A mail as the scenarios compare it: who it went to, its subject and its
// text, from the raw message (RFC 5322 with MIME). Old systems in Japan often
// send ISO-2022-JP or Shift_JIS; the text comes out as JavaScript strings.

// Charsets a decoder could not take are noted on the mail (they read as UTF-8).
let unknown = null;
const decoderFor = (charset) => {
  const name = String(charset || 'utf-8').trim().replace(/^"|"$/g, '').toLowerCase();
  const alias = { 'x-sjis': 'shift_jis', sjis: 'shift_jis', 'shift-jis': 'shift_jis', cp932: 'shift_jis', 'windows-31j': 'shift_jis', 'ms932': 'shift_jis', 'x-euc-jp': 'euc-jp', 'iso-2022-jp-ms': 'iso-2022-jp', 'iso-2022-jp-1': 'iso-2022-jp', 'iso-2022-jp-2': 'iso-2022-jp', 'iso-2022-jp-3': 'iso-2022-jp', 'cp50220': 'iso-2022-jp', 'cp50221': 'iso-2022-jp' };
  try { return new TextDecoder(alias[name] ?? name); } catch { unknown?.add(name); return new TextDecoder('utf-8'); }
};

// A header written without encoded words but with raw bytes (old PHP's
// mb_convert_encoding(..., 'JIS') then mail()): ISO-2022-JP when it has ESC,
// else UTF-8 when it is valid, else Shift_JIS.
function rawHeader(value) {
  const text = String(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: detects ESC (ISO-2022-JP) and raw 8-bit header bytes.
  if (!/[\x1b\x80-\xff]/.test(text)) return text;
  const bytes = Buffer.from(text, 'latin1');
  if (text.includes('\x1b')) return new TextDecoder('iso-2022-jp').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('shift_jis').decode(bytes); }
}

const latin1 = (buf) => Buffer.from(buf).toString('latin1');

// =?charset?B?...?= and =?charset?Q?...?= in a header; neighbours joined
// without the space between them.
export function decodeWords(text) {
  const word = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  return rawHeader(text)
    .replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?)/g, '$1')
    .replace(word, (_, charset, enc, data) => {
      const bytes = /b/i.test(enc)
        ? Buffer.from(data, 'base64')
        : Buffer.from(data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return decoderFor(charset.split('*')[0]).decode(bytes);
    });
}

function splitHead(raw) {
  const text = latin1(raw);
  const m = text.match(/\r?\n\r?\n/);
  const end = m ? m.index : text.length;
  const head = text.slice(0, end);
  const body = raw.subarray(m ? end + m[0].length : raw.length);
  const headers = {};
  // .NET's pickup folder writes one X-Receiver line per recipient, Bcc included.
  const receivers = [];
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    if (key === 'x-receiver') receivers.push(line.slice(i + 1).trim());
    if (!(key in headers)) headers[key] = line.slice(i + 1).trim();
  }
  return { headers, body, receivers };
}

// A parameter of a header (charset, boundary, filename), with RFC 2231's
// filename*=UTF-8''%E8%AB%8B... and its numbered pieces.
const param = (value, name) => {
  const v = String(value ?? '');
  const pieces = [...v.matchAll(new RegExp(`;\\s*${name}\\*(\\d+)?\\*?\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'gi'))];
  if (pieces.length) {
    const joined = pieces.sort((a, b) => Number(a[1] ?? 0) - Number(b[1] ?? 0)).map((m) => m[3] ?? m[2]).join('');
    const m = joined.match(/^([^']*)'[^']*'(.*)$/);
    if (m) { try { return decoderFor(m[1] || 'utf-8').decode(Buffer.from(m[2].replace(/%([0-9A-Fa-f]{2})/g, (_x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1')); } catch { return m[2]; } }
    return joined;
  }
  const m = v.match(new RegExp(`;\\s*${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'i'));
  return m ? (m[2] ?? m[1]) : '';
};

function bodyBytes(body, encoding) {
  const enc = String(encoding ?? '').trim().toLowerCase();
  if (enc === 'base64') return Buffer.from(latin1(body).replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (enc === 'quoted-printable') {
    return Buffer.from(latin1(body).replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  }
  return Buffer.from(body);
}

const htmlText = (html) => html
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// The text of a part: text/plain first, then text/html as text; attachments are named only.
function partText(headers, body, depth = 0) {
  const type = String(headers['content-type'] ?? 'text/plain').toLowerCase();
  if (type.startsWith('multipart/') && depth < 5) {
    const boundary = param(headers['content-type'], 'boundary');
    if (!boundary) return { text: '', attachments: [] };
    const b = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const all = latin1(body);
    // Without its closing --boundary-- the last part still counts.
    const closed = new RegExp(`--${b}--`).test(all);
    const split = all.split(new RegExp(`\\r?\\n?--${b}(?:--)?[ \\t]*\\r?\\n?`));
    const pieces = closed ? split.slice(1, -1) : split.slice(1);
    const parts = pieces.map((p) => { const s = splitHead(Buffer.from(p, 'latin1')); return { ...s, type: String(s.headers['content-type'] ?? 'text/plain').toLowerCase() }; });
    const attachments = [];
    let plain = null; let html = null; let nested = null;
    for (const p of parts) {
      const disposition = String(p.headers['content-disposition'] ?? '').toLowerCase();
      const name = decodeWords(param(p.headers['content-disposition'], 'filename') || param(p.headers['content-type'], 'name'));
      if (disposition.startsWith('attachment') || (name && !p.type.startsWith('text/'))) { attachments.push(name || p.type.split(';')[0]); continue; }
      if (p.type.startsWith('multipart/')) { nested ??= partText(p.headers, p.body, depth + 1); continue; }
      if (p.type.startsWith('text/plain') && plain === null) plain = partText(p.headers, p.body, depth + 1).text;
      else if (p.type.startsWith('text/html') && html === null) html = partText(p.headers, p.body, depth + 1).text;
    }
    return { text: plain ?? nested?.text ?? html ?? '', attachments: [...attachments, ...(nested?.attachments ?? [])] };
  }
  const text = decoderFor(param(headers['content-type'], 'charset') || 'utf-8').decode(bodyBytes(body, headers['content-transfer-encoding']));
  return { text: type.startsWith('text/html') ? htmlText(text) : text, attachments: [] };
}

// The addresses of a header: commas inside "Yamada, Taro" or (comments) do not split.
const addresses = (value) => {
  const text = decodeWords(value ?? '');
  const parts = [];
  let cur = ''; let quoted = false; let depth = 0; let angle = false;
  for (const ch of text) {
    if (ch === '"' && depth === 0) quoted = !quoted;
    else if (!quoted && ch === '(') depth += 1;
    else if (!quoted && ch === ')' && depth > 0) depth -= 1;
    else if (!quoted && depth === 0 && ch === '<') angle = true;
    else if (!quoted && depth === 0 && ch === '>') angle = false;
    if (ch === ',' && !quoted && depth === 0 && !angle) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((a) => { const m = a.match(/<([^>]+)>/); return (m ? m[1] : a.replace(/\([^)]*\)/g, '')).trim(); }).filter(Boolean);
};

// { from, to: [], cc: [], bcc: [], subject, body, attachments: [] }. A Bcc is
// who got the mail without standing in To or Cc: from the envelope (RCPT TO),
// from the X-Receiver lines of a .NET pickup folder, or from a Bcc header (PHP
// hands it to sendmail as written). It counts as To when the header has none.
export function parseMail(raw, { envelopeTo = [] } = {}) {
  unknown = new Set();
  const { headers, body, receivers } = splitHead(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8'));
  const { text, attachments } = partText(headers, body);
  const to = addresses(headers.to);
  const cc = addresses(headers.cc);
  const listed = new Set([...to, ...cc].map((a) => a.toLowerCase()));
  const bcc = [];
  for (const a of [...envelopeTo, ...receivers.flatMap(addresses), ...addresses(headers.bcc)]) {
    const key = String(a).toLowerCase();
    if (!listed.has(key)) { listed.add(key); bcc.push(a); }
  }
  // Their order says nothing, and each way of sending has its own.
  bcc.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  return {
    from: addresses(headers.from)[0] ?? '',
    to: to.length ? to : bcc,
    cc,
    ...(to.length && bcc.length ? { bcc } : {}),
    subject: decodeWords(headers.subject ?? ''),
    body: text.replace(/\r\n/g, '\n').replace(/\n+$/, ''),
    attachments,
    // How it was written, for a person to read (not compared: the text is).
    ...(param(headers['content-type'], 'charset') ? { charset: param(headers['content-type'], 'charset').toLowerCase() } : {}),
    ...(unknown.size ? { warnings: [...unknown].map((c) => `charset ${c} is not known; read as UTF-8`) } : {}),
  };
}
