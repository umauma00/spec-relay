// A mail as the scenarios compare it: who it went to, its subject and its
// text, from the raw message (RFC 5322 with MIME). Old systems in Japan often
// send ISO-2022-JP or Shift_JIS; the text comes out as JavaScript strings.

const decoderFor = (charset) => {
  const name = String(charset || 'utf-8').trim().replace(/^"|"$/g, '').toLowerCase();
  const alias = { 'x-sjis': 'shift_jis', sjis: 'shift_jis', 'shift-jis': 'shift_jis', cp932: 'shift_jis', 'windows-31j': 'shift_jis', 'x-euc-jp': 'euc-jp' };
  try { return new TextDecoder(alias[name] ?? name); } catch { return new TextDecoder('utf-8'); }
};

const latin1 = (buf) => Buffer.from(buf).toString('latin1');

// =?charset?B?...?= and =?charset?Q?...?= in a header; neighbours joined
// without the space between them.
export function decodeWords(text) {
  const word = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  return String(text)
    .replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?)/g, '$1')
    .replace(word, (_, charset, enc, data) => {
      const bytes = /b/i.test(enc)
        ? Buffer.from(data, 'base64')
        : Buffer.from(data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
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
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    if (!(key in headers)) headers[key] = line.slice(i + 1).trim();
  }
  return { headers, body };
}

const param = (value, name) => {
  const m = String(value ?? '').match(new RegExp(`;\\s*${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'i'));
  return m ? (m[2] ?? m[1]) : '';
};

function bodyBytes(body, encoding) {
  const enc = String(encoding ?? '').trim().toLowerCase();
  if (enc === 'base64') return Buffer.from(latin1(body).replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (enc === 'quoted-printable') {
    return Buffer.from(latin1(body).replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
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
    const pieces = latin1(body).split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`)).slice(1, -1);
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

const addresses = (value) => decodeWords(value ?? '').split(',').map((a) => { const m = a.match(/<([^>]+)>/); return (m ? m[1] : a).trim(); }).filter(Boolean);

// { from, to: [], cc: [], subject, body, attachments: [] }; envelope recipients
// (RCPT TO) count as To when the header has none (a Bcc).
export function parseMail(raw, { envelopeTo = [] } = {}) {
  const { headers, body } = splitHead(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8'));
  const { text, attachments } = partText(headers, body);
  const to = addresses(headers.to);
  const cc = addresses(headers.cc);
  const listed = new Set([...to, ...cc].map((a) => a.toLowerCase()));
  const bcc = envelopeTo.filter((a) => !listed.has(String(a).toLowerCase()));
  return {
    from: addresses(headers.from)[0] ?? '',
    to: to.length ? to : bcc,
    cc,
    ...(to.length && bcc.length ? { bcc } : {}),
    subject: decodeWords(headers.subject ?? ''),
    body: text.replace(/\r\n/g, '\n').replace(/\n+$/, ''),
    attachments,
  };
}
