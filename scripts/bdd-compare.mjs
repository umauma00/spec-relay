// The old and the new system side by side, scenario by scenario: one HTML
// file for the people who build the new system (not for the business review).
// For each scenario it shows what the steps do not check on their own: the
// screens each system went through, the requests the browser sent, what
// changed in the data (when the adapters have snapshot()), what each sent to
// the outside systems (calls and mails, tests/bdd/stubs.json), and the last
// screen of each, with the pixels that differ marked in the browser.
//
// Every current example is shown, including exclusions and missing evidence.
import fs from 'node:fs';
import path from 'node:path';
import { RUNS_DIR, openFiles, createProjectContext, readRun, recordState, runImages, safeName, testsLock } from './bdd-model.mjs';
import { comparisonText, issueText, noticeText, summarizeComparison } from './bdd-trail.mjs';
import { esc } from './util.mjs';

// The page loads nothing from elsewhere. Because script-src allows
// 'unsafe-inline' for the bundled script, this policy does not block inline
// scripts; it blocks external resource loads, fetch/XHR (connect-src), form
// submissions (form-action), and <base> rewrites (base-uri).
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
const stamp = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16).replace('T', ' '); };
export const compareFile = (root, id) => path.join(root, RUNS_DIR, 'compare', `${safeName(id)}.html`);

const CSS = `:root{--paper:#fff;--desk:#f1f2f4;--ink:#15171c;--ink2:#4b505b;--shu:#b5301a;--shu-bg:#fbeeeb;--ai:#1b4f93;--ai-bg:#eaf0f8;--ok:#1d6b3a;--hair:#d9dce1;--code:#f4f5f7;font:15px/1.6 "BIZ UDPGothic","Yu Gothic UI","Meiryo","Hiragino Sans","Noto Sans JP",system-ui,sans-serif}
@media (prefers-color-scheme:dark){:root{--paper:#17191d;--desk:#0f1114;--ink:#e9eaed;--ink2:#a6abb6;--shu:#ff8f73;--shu-bg:#3a201a;--ai:#8fbaf7;--ai-bg:#1b2636;--ok:#6fd39a;--hair:#30343d;--code:#1f2228}}
*{box-sizing:border-box}body{margin:0;background:var(--desk);color:var(--ink);padding:20px clamp(10px,3vw,40px)}
h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:0}code,.mono{font-family:"BIZ UDGothic",Menlo,ui-monospace,monospace;font-size:13px}
.lead{color:var(--ink2);max-width:60em}.sum{display:flex;gap:18px;flex-wrap:wrap;margin:12px 0 20px;padding:8px 0;border-top:1px solid var(--ink2);border-bottom:1px solid var(--ink2)}
.sum b{font:700 20px monospace;display:block}.sc{background:var(--paper);border-top:3px solid var(--ink);margin:0 0 20px;padding:14px clamp(10px,2vw,22px)}
.sc.differs{border-top-color:var(--shu)}.tag{font:600 12px sans-serif;padding:1px 8px;border-radius:9px;margin-left:8px;vertical-align:2px}
.tag.ok{background:var(--ai-bg);color:var(--ai)}.tag.ng{background:var(--shu-bg);color:var(--shu)}
.pk{border-top:1px solid var(--hair);margin-top:12px;padding-top:10px}.vals{font-weight:600;margin-bottom:6px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media (max-width:760px){.two{grid-template-columns:1fr}}
.side h3{font-size:13px;margin:0 0 4px;color:var(--ink2);letter-spacing:.06em}
.flow{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:0 0 6px}.flow span{background:var(--code);padding:1px 8px;border:1px solid var(--hair)}
.flow i{font-style:normal;color:var(--ink2)}.diff{background:var(--shu-bg);border-left:3px solid var(--shu);padding:6px 10px;margin:6px 0}
.item{background:#fff;border:1px solid var(--hair);padding:4px 8px;margin:4px 0}.item pre{white-space:pre-wrap;margin:4px 0 0;font-size:13px}
table{border-collapse:collapse;font-size:13px;margin:4px 0}td,th{border:1px solid var(--hair);padding:2px 6px;text-align:left;vertical-align:top}
.shots{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-top:8px}@media (max-width:760px){.shots{grid-template-columns:1fr}}
.shots figure{margin:0}.shots img,.shots canvas{width:100%;border:1px solid var(--hair);display:block}.shots figcaption{font-size:12px;color:var(--ink2)}
.none{color:var(--ink2)}`;

// Puts each screenshot in once (the file holds each image one time), and
// compares the pixels of the two last screens in the browser when the pair
// comes into view (nothing to install, no work for pairs nobody looks at).
const JS = `const shots = JSON.parse(document.getElementById('shots').textContent);
for (const img of document.querySelectorAll('img[data-shot]')) img.src = shots[img.dataset.shot];
const compare = (fig) => {
  const [a, b] = fig.querySelectorAll('img');
  const canvas = fig.querySelector('canvas'); const note = fig.querySelector('.px');
  const go = () => {
    if (!a.complete || !b.complete || !a.naturalWidth || !b.naturalWidth) return;
    const w = a.naturalWidth; const h = a.naturalHeight;
    const draw = (img) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.drawImage(img, 0, 0, w, h); return x.getImageData(0, 0, w, h).data; };
    const p = draw(a); const q = draw(b);
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'); ctx.drawImage(b, 0, 0, w, h);
    const out = ctx.getImageData(0, 0, w, h); let n = 0;
    for (let i = 0; i < p.length; i += 4) {
      const d = Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]);
      if (d > 60) { n += 1; out.data[i] = 230; out.data[i + 1] = 40; out.data[i + 2] = 40; out.data[i + 3] = 255; }
      else { out.data[i + 3] = 70; }
    }
    ctx.putImageData(out, 0, 0);
    note.textContent = '違う画素 ' + (100 * n / (w * h)).toFixed(1) + '%' + (a.naturalWidth !== b.naturalWidth || a.naturalHeight !== b.naturalHeight ? '（大きさが違います）' : '');
  };
  a.addEventListener('load', go); b.addEventListener('load', go); go();
};
const pairs = document.querySelectorAll('[data-pair]');
if ('IntersectionObserver' in window) {
  const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) { seen.unobserve(e.target); compare(e.target); } }, { rootMargin: '400px' });
  for (const fig of pairs) seen.observe(fig);
} else for (const fig of pairs) compare(fig);`;

// The new system's own path where paths.json maps it, the old path beside it.
const flowLine = (flow) => (flow.length ? `<div class="flow">${flow.map((f, i) => `${i ? '<i>→</i>' : ''}<span title="${esc(f.path)}">${esc(f.title || f.path)} <code>${esc(f.actual ?? f.path)}</code>${f.actual ? ` <small>（元の <code>${esc(f.path)}</code>）</small>` : ''}</span>`).join('')}</div>` : '<div class="none">画面なし</div>');
const STATUS = { passed: '通過', failed: '失敗', timedOut: '時間切れ', 'not-run': '未実行', interrupted: '中断' };
const rowsTable = (rows) => {
  if (!rows.length) return '<div class="none">なし</div>';
  const cols = [...new Set(rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : ['値'])))];
  return `<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows.slice(0, 50).map((r) => `<tr>${cols.map((c) => `<td>${esc(r && typeof r === 'object' ? JSON.stringify(r[c] ?? '') : JSON.stringify(r))}</td>`).join('')}</tr>`).join('')}</table>`;
};

// Writes the comparison page: { code, file, lines, problems }.
export function renderCompare(root, id, { out } = {}) {
  const context = createProjectContext(root, { featureId: id, keepImages: true });
  const { features, problems } = context.parsed;
  if (problems.length) return { code: 2, problems };
  const feature = features.find((f) => f.id === id);
  if (!feature) return { code: 2, problems: [`no feature has the id ${id}`] };
  // A run record (or a screenshot it kept) changed after the kit wrote it is
  // not compared: the page would judge the new system by evidence nobody saw.
  const recordProblems = recordState(root, id, true, context).problems.filter((p) => p.startsWith(`${RUNS_DIR}/old/`) || p.startsWith(`${RUNS_DIR}/new/`));
  if (recordProblems.length) return { code: 1, problems: recordProblems };
  const oldRun = readRun(root, 'old', id, context); const newRun = readRun(root, 'new', id, context);
  const lock = testsLock(root, feature, context);
  if (lock.problems.length) return { code: 2, problems: lock.problems };
  const { scenarios: compared, ...comparison } = summarizeComparison(feature, oldRun, newRun, lock.hash, openFiles(root, context, feature));
  const images = { old: runImages(root, 'old', id), new: runImages(root, 'new', id) };
  const shotKeys = new Map();
  const img = (side, file) => {
    if (!file) return null;
    const id = `${side}/${path.basename(file)}`;
    if (!shotKeys.has(id)) {
      const image = path.join(images[side], path.basename(file));
      let bytes;
      try { bytes = context.images.get(image) ?? fs.readFileSync(image); } catch { return null; }
      shotKeys.set(id, { key: `s${shotKeys.size + 1}`, uri: `data:image/jpeg;base64,${bytes.toString('base64')}` });
    }
    return shotKeys.get(id).key;
  };
  const status = (r) => (!r ? '<span class="tag ng">未実行</span>' : r.status === 'passed' ? '<span class="tag ok">通過</span>' : `<span class="tag ng">${esc(STATUS[r.status] ?? r.status)}</span>`);
  let differing = 0;
  const cards = compared.map((c) => {
    const differs = c.pickles.some((p) => p.differs);
    if (differs) differing += 1;
    const pickles = c.pickles.map((p) => {
      const note = p.excluded ? `比較対象外（${p.excluded}）` : [...p.issues.map(issueText), ...p.notices.map(noticeText)].join('／');
      const vals = p.values ? `<div class="vals">${Object.entries(p.values).map(([k, v]) => `${esc(k)} ${esc(v)}`).join('・')}</div>` : '';
      const flowNote = p.flow.paths ? '<div class="diff">画面の流れが違います</div>' : p.flow.titles ? '<div class="diff">画面のタイトルが違います</div>' : '';
      const failed = !p.compared && p.old && p.new && (p.old.status !== 'passed' || p.new.status !== 'passed') ? '<div class="none">どちらかが通らなかったので、画面の流れ・書き込み・データ・外部への送信は比べていません。</div>' : '';
      const req = p.requests.counts.length ? `<div class="diff">${p.requests.counts.map(x => esc(x)).join('／')}</div>`
        : p.requests.onlyOld.length || p.requests.onlyNew.length ? `<div class="diff">書き込みのリクエスト（GET・HEAD・OPTIONS を除く）が違います。元だけ：${p.requests.onlyOld.map((x) => `<code>${esc(x)}</code>`).join(' ') || 'なし'}／新だけ：${p.requests.onlyNew.map((x) => `<code>${esc(x)}</code>`).join(' ') || 'なし'}</div>` : '';
      const state = p.stateAfter.map(d => `<div class="diff">${esc(d.table)} 実行後　旧${esc(d.old)}件・新${esc(d.new)}件</div>`).join('');
      const data = p.data.map(d => `<div class="diff">データ <code>${esc(d.table)}</code> の${d.what === 'added' ? '増えた行' : '消えた行'}が違います（旧${esc(d.oldCount ?? d.old.length)}件・新${esc(d.newCount ?? d.new.length)}件、表示は各200件まで）<div class="two"><div class="side"><h3>元</h3>${rowsTable(d.old)}</div><div class="side"><h3>新</h3>${rowsTable(d.new)}</div></div></div>`).join('');
      const sent = (items) => (items.length ? items.map((x) => ('subject' in x
        ? `<div class="item"><div>宛先 ${esc((x.to ?? []).join(', '))}</div><div>件名 ${esc(x.subject)}</div><pre>${esc(x.body)}</pre></div>`
        : `<div class="item"><code>${esc(`${x.method} ${x.path}${x.query ?? ''}`)}</code>${x.body ? `<pre>${esc(x.body)}</pre>` : ''}</div>`)).join('') : '<div class="none">なし</div>');
      const out = (p.outside ?? []).map((d) => (d.oldCount !== undefined
        ? `<div class="diff">${esc(d.name)} の外部送信に差があります（旧${esc(d.oldCount)}件・新${esc(d.newCount)}件）。全件集計で比較しました。</div>`
        : `<div class="diff">${d.kind === 'mails' ? 'メール' : '外部への呼び出し'} <code>${esc(d.name)}</code> が違います<div class="two"><div class="side"><h3>元だけ</h3>${sent(d.old)}</div><div class="side"><h3>新だけ</h3>${sent(d.new)}</div></div></div>`)).join('');
      const a = img('old', p.old?.last); const b = img('new', p.new?.last);
      const shot = (key, caption) => (key ? `<figure><img data-shot="${key}" alt="${caption}"><figcaption>${caption}</figcaption></figure>` : `<figure><div class="none">${caption}はありません</div></figure>`);
      const shots = a || b ? `<div class="shots"${a && b ? ' data-pair' : ''}>${shot(a, '元の最後の画面')}${shot(b, '新の最後の画面')}${a && b ? '<figure><canvas></canvas><figcaption class="px">表示すると違う画素を計算します</figcaption></figure>' : ''}</div>` : '';
      return `<div class="pk">${vals}${note ? `<div class="none">${esc(note)}</div>` : ''}<div class="two"><div class="side"><h3>元 ${status(p.old)}</h3>${flowLine(p.oldFlow)}</div><div class="side"><h3>新 ${status(p.new)}</h3>${flowLine(p.newFlow)}</div></div>${failed}${flowNote}${req}${state}${data}${out}${shots}</div>`;
    }).join('');
    return `<section class="sc${differs ? ' differs' : ''}" id="sc-${esc(c.s.id)}"><h2><code>${esc(c.s.id)}</code> ${esc(c.s.name)}${differs ? '<span class="tag ng">差あり</span>' : ''}</h2>${pickles}</section>`;
  }).join('');
  const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${CSP}<title>新旧の比較：${esc(feature.name)}</title><style>${CSS}</style></head>
<body><h1>新旧の比較：${esc(feature.name)} <code>${esc(feature.id)}</code></h1>
<p class="lead">同じシナリオを元と新のシステムで動かしたときの、ステップが確かめていない所の違いです。画面の流れ、ブラウザーが送った書き込みのリクエスト（GET・HEAD・OPTIONS を除く）、データの変化（アダプターに snapshot() があるとき）、最後の画面。違いがあっても、それだけでは誤りとは限りません。わざとの違いか、ステップの見落としかを人が判断します。</p>
<div class="sum"><div><b>${compared.length}</b>シナリオ</div><div>${esc(comparisonText(comparison))}</div><div>元 ${esc(stamp(oldRun?.at) || '未実行')}<br>新 ${esc(stamp(newRun?.at) || '未実行')}</div></div>
${cards}
<script type="application/json" id="shots">${JSON.stringify(Object.fromEntries([...shotKeys.values()].map((v) => [v.key, v.uri]))).replace(/</g, '\\u003c')}</script>
<script>${JS}</script></body></html>
`;
  const file = out ? path.resolve(root, out) : compareFile(root, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  return { code: 0, file, compared, differing, comparison };
}
