(() => {
  const meta = JSON.parse(document.getElementById('meta').textContent);
  const shots = JSON.parse(document.getElementById('shots').textContent);
  const KEY = `spec-relay-review:${meta.store || meta.feature}`;
  const LABEL = { keep: 'このままでよい', change: '変えたい', unused: '使っていない', unsure: '分からない' };
  const NEEDS_COMMENT = ['change', 'unsure'];
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const byId = Object.fromEntries(meta.scenarios.map((s) => [s.id, s]));
  const asked = meta.scenarios.filter((s) => s.ask);

  // Screenshots: each picture is in the page once, however often it is shown.
  for (const img of $$('img[data-shot]')) img.src = shots[img.dataset.shot] || '';

  let state = { reviewer: '', answers: {}, missing: '' };
  try { state = { ...state, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { /* storage may be off */ }
  // What the reviewer saw when answering: the tests the evidence came from, and
  // whether the page was a draft.
  const SEEN = `${meta.lock ?? ''}${meta.draft ? ' draft' : ''}`;
  // An answer to an earlier text of a scenario does not count for the text now.
  // An answer given on a draft page, or before the scenario was run again with
  // other tests, was to other evidence: its comment stays, the choice is asked again.
  for (const [id, a] of Object.entries(state.answers)) {
    if (!byId[id] || a.hash !== byId[id].hash) delete state.answers[id];
    else if (a.choice && a.seen !== SEEN) delete a.choice;
  }
  let warned = false;
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {
      if (!warned) { warned = true; toast('このブラウザーでは途中の保存ができません。閉じる前に必ず「回答を書き出す」を押してください'); }
    }
  };
  const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 7000); };

  $('#reviewer').value = state.reviewer || '';
  $('#missing').value = state.missing || '';
  for (const [id, a] of Object.entries(state.answers)) {
    const r = $(`input[name="a-${CSS.escape(id)}"][value="${a.choice}"]`);
    if (r) r.checked = true;
    const c = $(`[data-comment="${CSS.escape(id)}"]`);
    if (c) c.value = a.comment || '';
  }

  const answered = (id) => Boolean(state.answers[id]?.choice);
  function refresh() {
    for (const s of meta.scenarios) {
      const a = state.answers[s.id];
      const done = answered(s.id);
      const art = document.getElementById(`sc-${s.id}`);
      $('.mark', art).textContent = done ? LABEL[a.choice] : '';
      for (const l of $$('.choice', art)) l.classList.toggle('is-checked', $('input', l).checked);
      $('.ans', art).classList.toggle('need', done && NEEDS_COMMENT.includes(a.choice) && !(a.comment || '').trim());
      const finished = done || !s.ask;
      for (const el of $$(`[data-toc="${CSS.escape(s.id)}"], [data-cell="${CSS.escape(s.id)}"]`)) { el.classList.toggle('is-done', done); el.classList.toggle('is-settled', !s.ask && !done); }
      art.dataset.finished = finished ? '1' : '';
    }
    const n = asked.filter((s) => answered(s.id)).length;
    $('#done-n').textContent = n;
    $('#left').textContent = `のこり ${asked.length - n} 件`;
  }
  // Hiding answered scenarios happens only when the box is ticked, never while answering.
  function filter() {
    const only = $('#only-open').checked;
    for (const s of meta.scenarios) document.getElementById(`sc-${s.id}`).hidden = only && document.getElementById(`sc-${s.id}`).dataset.finished === '1';
  }

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('.ans input[type=radio]')) {
      const id = t.closest('.ans').dataset.id;
      state.answers[id] = { ...(state.answers[id] || {}), choice: t.value, hash: byId[id].hash, seen: SEEN };
      save(); refresh();
      if (NEEDS_COMMENT.includes(t.value)) $(`[data-comment="${CSS.escape(id)}"]`).focus();
    }
    if (t.id === 'only-open') { refresh(); filter(); }
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.comment) {
      const id = t.dataset.comment;
      state.answers[id] = { ...(state.answers[id] || {}), comment: t.value, hash: byId[id].hash };
      save(); refresh();
    }
    if (t.id === 'reviewer') { state.reviewer = t.value; save(); }
    if (t.id === 'missing') { state.missing = t.value; save(); }
  });

  const dlg = $('#zoom');
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.shot');
    if (!b) return;
    const img = $('img', b);
    $('img', dlg).src = img.src;
    $('img', dlg).alt = img.alt;
    dlg.showModal();
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  $('#next').addEventListener('click', () => {
    const s = asked.find((x) => !answered(x.id));
    if (!s) { toast('すべてお答えいただきました。「回答を書き出す」で保存して返送してください'); return; }
    const art = document.getElementById(`sc-${s.id}`);
    art.hidden = false;
    art.scrollIntoView({ block: 'start' });
    $(`input[name="a-${CSS.escape(s.id)}"]`, art).focus({ preventScroll: true });
  });

  function payload() {
    return {
      kind: 'spec-relay-review-answers', version: 1,
      feature: meta.feature, name: meta.name,
      reviewer: state.reviewer.trim(), exportedAt: new Date().toISOString(), lock: meta.lock,
      answers: meta.scenarios.filter((s) => answered(s.id)).map((s) => ({ id: s.id, hash: s.hash, text: s.text, choice: state.answers[s.id].choice, comment: (state.answers[s.id].comment || '').trim() })),
      missing: state.missing.trim(),
    };
  }
  function ready() {
    if (!state.reviewer.trim()) { $('#reviewer').scrollIntoView({ block: 'center' }); $('#reviewer').focus(); toast('ページの上の「お名前」を入れてください'); return false; }
    const open = asked.filter((s) => !answered(s.id)).length;
    const noComment = meta.scenarios.filter((s) => answered(s.id) && NEEDS_COMMENT.includes(state.answers[s.id].choice) && !(state.answers[s.id].comment || '').trim()).length;
    const notes = [];
    if (open) notes.push(`まだ答えていないシナリオが ${open} 件あります`);
    if (noComment) notes.push(`「変えたい」「分からない」でコメントのないものが ${noComment} 件あります`);
    if (notes.length) toast(`${notes.join('。')}。このまま書き出し、あとで続きを答えてもう一度送ることもできます`);
    return true;
  }
  // FNV-1a of the UTF-8 bytes: bdd.mjs import checks that a copied block arrived whole.
  const fnv = (text) => { let h = 0x811c9dc5; for (const b of new TextEncoder().encode(text)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
  const base64 = (text) => { const bytes = new TextEncoder().encode(text); let bin = ''; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); };
  const stamp = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };
  const ascii = (text) => text.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'feature';

  $('#export').addEventListener('click', () => {
    if (!ready()) return;
    const data = payload();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `review-answers-${ascii(meta.feature)}-${stamp()}.json`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if (!$('#toast').classList.contains('on')) toast('回答ファイルを保存しました。メールや共有フォルダーで返送してください');
  });
  $('#copy').addEventListener('click', async () => {
    if (!ready()) return;
    const data = payload();
    const json = JSON.stringify(data);
    const lines = [`【業務レビューの回答】${meta.name}`, `回答者：${data.reviewer}`, ''];
    for (const a of data.answers) lines.push(`・${byId[a.id].name}：${LABEL[a.choice]}${a.comment ? `\n  ${a.comment}` : ''}`);
    if (data.missing) lines.push('', '書かれていない動き：', data.missing);
    lines.push('', '（以下は取り込み用です。消さずにそのままお送りください）', '-----BEGIN SPEC-RELAY ANSWERS-----', ...base64(json).match(/.{1,64}/g), `-----END SPEC-RELAY ANSWERS ${fnv(json)}-----`);
    try { await navigator.clipboard.writeText(lines.join('\n')); toast('回答をコピーしました。メール本文に貼り付けて返送してください'); } catch { toast('コピーできませんでした。「回答を書き出す」をお使いください'); }
  });
  refresh();
})();
