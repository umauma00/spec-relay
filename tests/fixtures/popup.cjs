// A system that approves an order in a pop-up window and then sends the same
// mail subject to two people. "double" saves twice, as a broken new system might.
const http = require('node:http');
const net = require('node:net');

const [port, flavor] = process.argv.slice(2);
const mail = (to) => new Promise((resolve) => {
  const lines = ['EHLO shop', 'MAIL FROM:<shop@example.com>', `RCPT TO:<${to}>`, 'DATA', `From: shop@example.com\r\nTo: ${to}\r\nSubject: approved\r\n\r\nfor ${to}\r\n.`, 'QUIT'];
  const socket = net.connect(Number(process.env.SHOP_SMTP_PORT), '127.0.0.1');
  let got = '';
  socket.on('data', (d) => {
    got += d;
    for (let m = got.match(/^\d{3} .*\r\n/m); m; m = got.match(/^\d{3} .*\r\n/m)) {
      got = got.slice(m.index + m[0].length);
      const next = lines.shift();
      if (next === undefined) { socket.end(); return; }
      socket.write(`${next}\r\n`);
    }
  });
  socket.on('close', resolve);
  socket.on('error', resolve);
});
const html = (res, title, body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><title>${title}</title>${body}`); };

http.createServer(async (req, res) => {
  if (req.url === '/top') { html(res, '一覧', '<a href="/approve" target="_blank">承認する</a>'); return; }
  if (req.url === '/approve') {
    html(res, '承認', `<form method="post" action="/approve/save" id="f"><button>承認</button></form>${flavor === 'double' ? '<script>f.addEventListener("submit", () => navigator.sendBeacon("/approve/save", "x"))</script>' : ''}`);
    return;
  }
  if (req.url === '/approve/save') {
    // The second save sends nothing: only the count of the requests differs.
    if (!/text\/plain/.test(req.headers['content-type'] ?? '')) { await mail('customer@example.com'); await mail('admin@example.com'); }
    html(res, '済み', '<p>承認済み</p>');
    return;
  }
  res.writeHead(404); res.end();
}).listen(Number(port), '127.0.0.1');
