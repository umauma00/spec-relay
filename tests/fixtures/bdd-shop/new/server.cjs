// The stand-in for the migrated system in the kit's own tests: the same shop,
// written again with other paths, ids and storage (state.json).
// node server.cjs <port> <data dir> [broken]  (broken: 5,000 yen still pays shipping)
const http = require('http'); const fs = require('fs'); const path = require('path');
const [port, dir, flavor] = process.argv.slice(2);
const file = path.join(dir, 'state.json');
const state = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { cart: [], stock: {}, orders: [] }; } };
const save = (s) => fs.writeFileSync(file, JSON.stringify(s));
const yen = (n) => `${n.toLocaleString('en-US')}円`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const shipping = (sub) => (flavor === 'broken' ? (sub > 5000 ? 0 : 500) : (sub >= 5000 ? 0 : 500));
const page = (res, title, body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${title}</title></head><body><header>受注管理</header><main><h1>${title}</h1>${body}</main></body></html>`); };
const list = (cart) => `<table class="items"><thead><tr><th>商品名</th><th>単価</th><th>数量</th><th>金額</th></tr></thead><tbody>${cart.map((i) => `<tr><td>${esc(i.name)}</td><td>${yen(i.price)}</td><td>${i.qty}</td><td>${yen(i.price * i.qty)}</td></tr>`).join('')}</tbody></table>`;
http.createServer((req, res) => {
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
    s.orders.push({ no, total, status: '受付' }); s.cart = []; save(s);
    return page(res, '注文完了', `<p>ご注文ありがとうございました。</p><p>注文番号：${no}</p><p>お支払い金額：${yen(total)}</p>`);
  }
  res.writeHead(404); res.end('not found');
}).listen(Number(port), '127.0.0.1');
