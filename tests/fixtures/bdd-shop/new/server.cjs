// The stand-in for the migrated system in the kit's own tests: the same shop,
// written again with other paths, ids and storage (state.json).
// node server.cjs <port> <data dir> [flavor]
// broken: 5,000 yen still pays shipping. short-holiday: holidays end on January 2.
// hide-number: no order number on screen. keep-cart: checkout leaves the cart full.
// warehouse-plus-one: only the shipment total is one yen too high.
const http = require('http'); const fs = require('fs'); const path = require('path'); const net = require('net');
const [port, dir, flavor] = process.argv.slice(2);
const file = path.join(dir, 'state.json');
const state = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { cart: [], stock: {}, orders: [] }; } };
const save = (s) => fs.writeFileSync(file, JSON.stringify(s));
const yen = (n) => `${n.toLocaleString('en-US')}円`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const shipping = (sub) => (flavor === 'broken' ? (sub > 5000 ? 0 : 500) : (sub >= 5000 ? 0 : 500));
const page = (res, title, body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${title}</title></head><body><header>受注管理</header><main><h1>${title}</h1>${body}</main></body></html>`); };
const list = (cart) => `<table class="items"><thead><tr><th>商品名</th><th>単価</th><th>数量</th><th>金額</th></tr></thead><tbody>${cart.map((i) => `<tr><td>${esc(i.name)}</td><td>${yen(i.price)}</td><td>${i.qty}</td><td>${yen(i.price * i.qty)}</td></tr>`).join('')}</tbody></table>`;
// The date: clock.txt in the data folder when a test set one, else now.
const now = () => { try { return new Date(fs.readFileSync(path.join(dir, 'clock.txt'), 'utf8').trim()); } catch { return new Date(); } };
const deliveryNote = (d) => { const md = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit' }).format(d).replace('-', ''); return md >= '1229' || md <= (flavor === 'short-holiday' ? '0102' : '0103') ? 'お届けは1月4日以降です' : 'お届けは3日後です'; };
// The warehouse, another system, over HTTP.
const tellWarehouse = (no, total) => new Promise((resolve) => {
  const base = process.env.SHOP_WAREHOUSE_URL;
  if (!base) return resolve();
  const body = JSON.stringify({ total, order: no });
  const r = http.request(`${base}/shipments`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (a) => { a.resume(); a.on('end', resolve); });
  r.on('error', () => resolve()); r.end(body);
});
// Mail over SMTP, UTF-8 and base64 (the old one sends ISO-2022-JP through sendmail).
const sendMail = ({ from, to, subject, body }) => new Promise((resolve) => {
  const port = Number(process.env.SHOP_SMTP_PORT);
  if (!port) return resolve();
  const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
  const message = [`From: ${from}`, `To: ${to}`, `Subject: =?UTF-8?B?${b64(subject)}?=`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', ...b64(body).match(/.{1,76}/g)].join('\r\n');
  const steps = ['EHLO shop', `MAIL FROM:<${from}>`, `RCPT TO:<${to}>`, 'DATA', `${message}\r\n.`, 'QUIT'];
  const s = net.connect(port, '127.0.0.1'); let buf = '';
  s.on('data', (d) => { buf += d.toString('latin1'); let m; while ((m = buf.match(/^\d{3} .*\r\n/m))) { buf = buf.slice(m.index + m[0].length); const next = steps.shift(); if (next === undefined) { s.end(); return; } s.write(`${next}\r\n`); } });
  s.on('close', resolve); s.on('error', () => resolve());
});
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const s = state();
  const sub = s.cart.reduce((a, i) => a + i.price * i.qty, 0);
  if (u.pathname === '/cart') {
    const err = u.searchParams.get('short') ? `<p role="alert">在庫が不足しています（${esc(u.searchParams.get('short'))}：残り ${Number(u.searchParams.get('left'))}）</p>` : '';
    return page(res, 'カート', `${err}${list(s.cart)}<form action="/orders/confirm"><button>注文確認へ</button></form>`);
  }
  if (u.pathname === '/orders/confirm') {
    const short = s.cart.find((i) => s.stock[i.name] !== undefined && s.stock[i.name] < i.qty);
    if (short) { res.writeHead(302, { location: `/cart?short=${encodeURIComponent(short.name)}&left=${s.stock[short.name]}` }); return res.end(); }
    const ship = shipping(sub);
    return page(res, '注文確認', `${list(s.cart)}<dl><dt>小計</dt><dd>${yen(sub)}</dd><dt>送料</dt><dd>${yen(ship)}</dd><dt>合計</dt><dd>${yen(sub + ship)}</dd></dl><form method="post" action="/orders"><button>注文を確定する</button></form>`);
  }
  if (u.pathname === '/orders' && req.method === 'POST') {
    const total = sub + shipping(sub); const no = `A-${String(s.orders.length + 1).padStart(6, '0')}`;
    s.orders.push({ no, total, status: '受付' });
    if (flavor !== 'keep-cart') s.cart = [];
    save(s);
    await tellWarehouse(no, flavor === 'warehouse-plus-one' ? total + 1 : total);
    await sendMail({ from: 'shop@example.com', to: 'member@example.com', subject: 'ご注文ありがとうございます', body: `注文番号：${no}\nお支払い金額：${yen(total)}` });
    const number = flavor === 'hide-number' ? '' : `<p>注文番号：${no}</p>`;
    return page(res, '注文完了', `<p>ご注文ありがとうございました。</p>${number}<p>お支払い金額：${yen(total)}</p><p>${deliveryNote(now())}</p>`);
  }
  res.writeHead(404); res.end('not found');
}).listen(Number(port), '127.0.0.1');
