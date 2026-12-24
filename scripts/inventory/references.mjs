// @ts-check
// Which conditions and possible writes of the scan (index.mjs) the scenarios
// name in their 「# 元:」 comments. It needs no tool per language and no running
// old system, but it is a claim, not evidence: a comment that names a line does
// not prove a run went through it. So nothing here blocks a step.
import fs from 'node:fs';
import path from 'node:path';
import { TAG } from '../bdd-state.mjs';
import { posix } from '../config.mjs';

/**
 * @typedef {{id:string,path:string,scope?:string,line:number,kind:string,tag?:string,category?:string,confidence?:string}} Candidate
 * @typedef {{text:string,path:string,from?:number,to?:number,name?:string}} Reference
 * @typedef {{id:string,scenarios:{id:string,tags:string[],sources?:string[]}[]}} Feature
 * @typedef {{path:string,line:number,scope:string,kind:string,category?:string,confidence?:string,state:'untouched'|'broad',by?:string[]}} Item
 * @typedef {{scenario:string,text:string,reason:string}} BadReference
 */

// A reference that takes in more than this says where to look, not which
// condition the scenario is about: a whole file, a class, a 500-line function.
export const BROAD = 10;
const MAX_READ = 16 * 1024 * 1024;

// How a person or an AI writes a place, read left to right. What is not
// understood is reported: taken for the whole file, or for the file before it,
// it would hide the very condition nobody covered.
const NUMBER = String.raw`L?(\d+)\s*(?:行目?)?(?:\s*[-‐–—−ー~〜]\s*L?(\d+)\s*(?:行目?)?)?(?![\d\w.]|,0\d\d)`;
const NAME = String.raw`\\?[\p{L}_$][\p{L}\p{N}_$]*(?:(?:::|->|\.|#|\\)[\p{L}_$][\p{L}\p{N}_$]*)*[?!]?`;
const FILE = /^([^、,，;；:：#]*?\.[A-Za-z0-9]+)(?=$|[:：#\s（(、,，;；])/u;
const LINES_AT = new RegExp(`^\\s*[:#]\\s*${NUMBER}`, 'iu');
// 「old/a.php 5行目」「old/a.php（5-10）」: without a colon, only what can be nothing else.
const LINES_LOOSE = new RegExp(`^(?:\\s*\\(\\s*${NUMBER}\\s*\\)|(?:\\s*の\\s*|\\s+)${NUMBER}(?=\\s*(?:$|[、,;])))`, 'iu');
// 「5、20」, but not 「5、3件以上の場合」: a further number stands alone.
const LINES_MORE = new RegExp(`^${NUMBER}(?:(?=\\s*(?:$|[、,;(]))|(?<=行目?))`, 'iu');
const NAME_AT = new RegExp(`^\\s*[:#]\\s*(${NAME})(\\([^()]*\\))?(?:\\s*:\\s*${NUMBER})?`, 'iu');
const NAME_MORE = new RegExp(`^(${NAME})(\\([^()]*\\))`, 'iu');
const NOTE = /^\s*(?:（[^（）]*）|\([^()]*\))/;

/** @param {string|undefined} a @param {string|undefined} b */
const range = (a, b) => {
  const [x, y] = [Number(a), Number(b ?? a)];
  return { from: Math.min(x, y), to: Math.max(x, y) };
};
/** Full-width digits and signs as half-width, one character for one. @param {string} text */
const narrow = (text) => text.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/**
 * The place at the start of `text`, after a path or (with `more`) after 「、」.
 * @param {string} text @param {boolean} more
 * @returns {{at:{from?:number,to?:number,name?:string},length:number}|null}
 */
function placeAt(text, more) {
  const t = narrow(text);
  const line = more ? t.match(LINES_MORE) : t.match(LINES_AT) ?? t.match(LINES_LOOSE);
  if (line) return { at: range(line[1] ?? line[3], line[2] ?? line[4]), length: line[0].length };
  const m = t.match(more ? NAME_MORE : NAME_AT);
  // A Japanese word after a colon is a note, unless it is written as a call.
  if (!m || (!m[2] && !/^[\x20-\x7e]+$/.test(m[1]))) return null;
  // 「5、lib.php（10-12）」 is a file and a note, not a call.
  if (more && (text[m[1].length] !== '(' || /\d/.test(m[2]))) return null;
  if (m[3]) return { at: range(m[3], m[4]), length: m[0].length };
  return { at: { name: m[1].replace(/::|->|#|\\/g, '.').replace(/^\./, '') }, length: m[0].length };
}

/**
 * Reads 「元: old/a.php:5-10、20、old/lib.php:shipping()」. A place without a path
 * goes on with the path before it. A note after a place is ignored, unless it
 * may be a place written in another way (a line, a path, a name): that is reported.
 * @param {string[]} sources the comment lines, without the 「元:」
 * @returns {{refs:Reference[],unread:string[]}}
 */
export function parseSources(sources) {
  /** @type {Reference[]} */
  const refs = [];
  /** @type {string[]} */
  const unread = [];
  for (const source of sources) {
    let rest = source.replaceAll('`', '').trim();
    let current = '';
    let found = 0;
    let odd = false;
    while (rest) {
      const start = rest;
      const more = current ? placeAt(rest, true) : null;
      if (more) {
        rest = rest.slice(more.length);
        refs.push({ text: `${current}:${start.slice(0, more.length).trim()}`, path: current, ...more.at });
        found++;
      } else {
        const file = rest.match(FILE);
        if (file) {
          current = file[1].trim();
          rest = rest.slice(file[0].length);
          const place = placeAt(rest, false);
          if (place) rest = rest.slice(place.length);
          // The whole file, only when nothing but a note without a number follows;
          // 「old/a.php、5-10」 is a path and its lines.
          const after = rest.replace(/^\s*[（(][^（）()\d０-９]*[）)]/, '').trimStart();
          const next = after.replace(/^[、,，;；\s]+/, '');
          if (!place && next && next !== after && placeAt(next, true)) { rest = next; continue; }
          const whole = !place && (!next || (next !== after && FILE.test(next)));
          if (place || whole) {
            refs.push({ text: start.slice(0, start.length - rest.length).trim(), path: current, ...place?.at });
            found++;
          } else odd = true;
        }
      }
      for (let note = rest.match(NOTE); note; note = rest.match(NOTE)) {
        if (/[\d０-９]\s*行|行\s*[\d０-９]/.test(note[0])) odd = true;
        rest = rest.slice(note[0].length);
      }
      const tail = rest.match(/^[^、,，;；]*/)?.[0] ?? '';
      // 「a.php:total、tax」: the second may be a name too.
      if (/[\d０-９]|\.[A-Za-z]|^\s*[A-Za-z_$][\w$.:>\\-]*\s*$/.test(tail)) odd = true;
      rest = rest.slice(tail.length).replace(/^[、,，;；\s]+/, '');
    }
    if (odd || !found) unread.push(source.trim());
  }
  return { refs, unread };
}

/** @param {string} scope @param {string} name */
function inScope(scope, name) {
  return `.${scope}.`.toLowerCase().includes(`.${name}.`.toLowerCase());
}

/**
 * The candidates in a function or class. The scan knows no namespace or
 * package, so 「Shop.Order.Total」 is also tried as 「Order.Total」, but never as
 * 「Total」 alone: that could be another class's.
 * @param {Candidate[]} list @param {string} name
 */
function inName(list, name) {
  const parts = name.split('.');
  for (let i = 0; i === 0 || i < parts.length - 1; i++) {
    const hits = list.filter((c) => inScope(c.scope ?? '', parts.slice(i).join('.')));
    if (hits.length) return hits;
  }
  return [];
}

/**
 * @param {{root:string,source:string,files:string[],candidates:Candidate[],decided:Set<string>,features:Feature[],
 *   id?:string,entryFiles?:string[],verify?:boolean}} input `decided`: candidates a person already put in a mapping file.
 *   With `id`, `items` are those of the files that feature names, or its entry points are in.
 *   `verify` opens the files to check the lines and names exist; status, which polls, does not.
 */
export function evaluateReferences({ root, source, files, candidates, decided, features, id, entryFiles = [], verify = true }) {
  const known = new Set(files);
  const names = new Map(files.map((f) => [f.toLowerCase(), f]));
  /** @param {string} name the path as written, from the repository or from the source root */
  const resolve = (name) => {
    const clean = path.posix.normalize(posix(name)).replace(/^\/+/, '');
    const tries = source === '.' ? [clean] : [clean, path.posix.join(source, clean)];
    const scanned = tries.map((t) => (known.has(t) ? t : names.get(t.toLowerCase()))).find(Boolean);
    if (scanned) return { file: scanned, scanned: true };
    const other = tries.find((t) => {
      // A sentence taken for a path can be too long for the file system.
      try { return !t.startsWith('../') && fs.statSync(path.join(root, t)).isFile(); } catch { return false; }
    });
    return other ? { file: other, scanned: false } : null;
  };
  /** @type {Map<string,Candidate[]>} */
  const byFile = new Map();
  for (const c of candidates) {
    const list = byFile.get(c.path);
    if (list) list.push(c); else byFile.set(c.path, [c]);
  }
  /** @type {Map<string,{lines:number,text:string}|null>} */
  const read = new Map();
  // null: gone or unreadable. A dump too large to look into is taken as it is.
  /** @param {string} file */
  const content = (file) => {
    if (!read.has(file)) {
      let seen = null;
      try {
        if (fs.statSync(path.join(root, file)).size > MAX_READ) seen = { lines: Infinity, text: '' };
        else {
          const text = fs.readFileSync(path.join(root, file), 'latin1');
          seen = { lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0), text: text.toLowerCase() };
        }
      } catch { /* reported with the scenario */ }
      read.set(file, seen);
    }
    return read.get(file) ?? null;
  };

  /** @type {Set<Candidate>} */
  const named = new Set();
  /** @type {Map<Candidate,Set<string>>} */
  const broad = new Map();
  /** @type {BadReference[]} */
  const bad = [];
  /** @type {string[]} */
  const missing = [];
  /** @type {Set<string>} */
  const own = new Set();
  /** @type {Set<string>} files the scan did not read (.jsp, .ctp, an excluded folder): their conditions are in no count */
  const unscanned = new Set();
  for (const f of entryFiles) {
    const at = resolve(f);
    if (at) (at.scanned ? own : unscanned).add(at.file);
  }
  for (const f of features) {
    for (const s of f.scenarios) {
      const mine = !id || f.id === id;
      const { refs, unread } = parseSources(s.sources ?? []);
      if (mine) {
        // What a person decided to change need not come from the old code.
        if (!s.sources?.length && !s.tags.includes(TAG.change)) missing.push(s.id);
        for (const text of unread) bad.push({ scenario: s.id, text, reason: '読み取れない所がある' });
      }
      for (const ref of refs) {
        const at = resolve(ref.path);
        if (!at) {
          if (mine) bad.push({ scenario: s.id, text: ref.text, reason: 'ファイルがない' });
          continue;
        }
        if (mine && !at.scanned) unscanned.add(at.file);
        if (id && f.id === id && at.scanned) own.add(at.file);
        const list = byFile.get(at.file) ?? [];
        const hits = ref.from !== undefined ? list.filter((c) => c.line >= Number(ref.from) && c.line <= Number(ref.to))
          : ref.name ? inName(list, ref.name) : list;
        if (mine && verify) {
          const seen = content(at.file);
          const last = ref.name?.split('.').at(-1) ?? '';
          /** @param {string} reason */
          const doubt = (reason) => bad.push({ scenario: s.id, text: ref.text, reason });
          if (!seen) doubt('ファイルを開けない');
          else if (ref.from !== undefined && ref.from > seen.lines) doubt(`行がない（全 ${seen.lines}行）`);
          // Only ASCII names: the file may not be in UTF-8.
          else if (seen.text && /^[\w$?!]+$/.test(last) && !seen.text.includes(last.toLowerCase())) doubt('名前がファイルにない');
          // Another class's, a function the scan has no name for (exports.fee =), a Go receiver.
          else if (last && !hits.length && list.length) doubt('この名前では条件・書き込みを絞れない（行で書く）');
        }
        for (const c of hits) {
          if (hits.length <= BROAD) named.add(c);
          else broad.set(c, (broad.get(c) ?? new Set()).add(s.id));
        }
      }
    }
  }
  /** @type {Item[]} */
  const items = [];
  const counts = { candidates: 0, named: 0, decided: 0, broad: 0, untouched: 0 };
  for (const c of candidates) {
    if (id && !own.has(c.path)) continue;
    counts.candidates++;
    if (named.has(c)) { counts.named++; continue; }
    if (decided.has(c.id)) { counts.decided++; continue; }
    const by = broad.get(c);
    const state = by ? 'broad' : 'untouched';
    counts[state]++;
    items.push({ path: c.path, line: c.line, scope: c.scope ?? '', kind: c.kind, category: c.category, confidence: c.confidence, state, ...(by ? { by: [...by] } : {}) });
  }
  return { counts, items, bad, missing, unscanned: [...unscanned], files: id ? own.size : files.length };
}

/** @param {string[]} list @param {number} max */
const some = (list, max) => list.slice(0, max).join('、') + (list.length > max ? `、ほか ${list.length - max}件` : '');

/**
 * The lines gaps and inventory check print. Without an id (status, finish) the count only.
 * `current` is false when the scan is stale or could not read every file.
 * @param {ReturnType<typeof evaluateReferences>} result @param {string} [id] @param {boolean} [current]
 */
export function referenceNotices({ counts, items, bad, missing, unscanned, files: targets }, id, current = true) {
  const lines = [!targets && !unscanned.length ? 'inventory: 「元」との照合 対象のファイルが分かりません（シナリオの「元」か、survey/inventory.md の「元のファイル」に書いてください）' : `inventory: 「元」との照合 条件・書き込み ${counts.candidates}件 シナリオが指す ${counts.named}件 対応表で判断済み ${counts.decided}件 まとめて指しただけ ${counts.broad}件 どのシナリオも触れていない ${counts.untouched}件（書いてある場所の照合で、実行の証拠ではありません${current ? '' : '。解析が古いか不完全なので、件数と行番号は合わないことがあります'}）`];
  if (unscanned.length) lines.push(`inventory: 解析していないファイル ${id ? some(unscanned, 20) : `${unscanned.length}件`}（条件・書き込みは上の件数に入っていません。人か照合担当が読みます）`);
  if (id) {
    /** @type {Map<string,string[]>} */
    const files = new Map();
    for (const i of items) {
      const kind = i.kind === 'effect' ? ` ${i.category}` : '';
      files.set(i.path, [...(files.get(i.path) ?? []), `${i.line}行目${i.scope ? ` ${i.scope}` : ''}${kind}${i.state === 'broad' ? '（まとめて指しただけ）' : ''}`]);
    }
    const shown = [...files].slice(0, 20);
    for (const [file, list] of shown) lines.push(`inventory: 触れていない ${file}：${some(list, 20)}`);
    if (files.size > shown.length) lines.push(`inventory: 触れていない ほか ${files.size - shown.length}ファイル（inventory check ${id} --json）`);
  }
  if (missing.length) lines.push(`inventory: 「元」のないシナリオ ${id ? some(missing, 20) : `${missing.length}件`}`);
  if (bad.length) lines.push(...(id ? bad.slice(0, 20).map((b) => `inventory: 「元」を確かめられない ${b.scenario}「${b.text}」：${b.reason}`) : [`inventory: 確かめられない「元」 ${bad.length}件`]));
  if (id && bad.length > 20) lines.push(`inventory: 「元」を確かめられない ほか ${bad.length - 20}件（inventory check ${id} --json）`);
  return lines;
}
