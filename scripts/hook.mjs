#!/usr/bin/env node
// preToolUse hook of the spec-relay plugin (com.github.copilot/hooks/hooks.json).
// Copilot CLI, VS Code (Copilot harness) and the Copilot app run it before every
// shell command and file edit, also inside subagents, with the call as JSON on stdin.
//
// It acts only in a repository that spec-relay set up and whose
// migration/kit.json says "hooks": "on" (off by default). There it denies:
//   - file edits under the source root (with source root ".", everything outside
//     migration/, tests/bdd/ and the target root), and inside the kit itself;
//   - any agent edit of what the kit's scripts write: migration/kit.json,
//     migration/approvals.json, migration/runs/ and migration/review/
//     (the answers, the agreements, the review pages);
//   - a subagent's edit or shell write of migration/questions.json,
//     migration/questions.md or migration/schema-exceptions.json (only the
//     orchestrator edits questions.json and runs `bdd.mjs questions sync`);
//   - edits of an agreed feature's folder under migration/features/ (bdd.mjs
//     reopen sets the agreement aside first, and the reviewers are asked again);
//   - a subagent's run of bdd.mjs approve, import, agree or reopen, which record
//     the person's decisions, and shell commands that write those records.
// Shell commands that write files some other way are not parsed. What they
// cannot do quietly is change a record the kit wrote: every record carries a
// seal (scripts/bdd-model.mjs), and status, check and finish name a record
// whose seal no longer matches instead of trusting it. That is evidence, not
// a boundary: a writer who recomputes the seal, or deletes it so the record
// looks like one from before seals, is not caught here (docs/SAFEGUARDS.md).
//
// A deny is printed as {"permissionDecision":"deny",...}; anything else prints
// nothing. The script always exits 0, and hooks.json exits 0 when node itself is
// missing, so a broken install falls through to the normal permission prompt
// instead of blocking every tool (Copilot denies on a non-zero exit).
import fs from 'node:fs';
import path from 'node:path';
import { KIT_ROOT, configProblem, findRoot, folder, hooksOn, readConfig } from './config.mjs';
import { featureDirs, safeName } from './bdd-model.mjs';
import { invokedDirectly } from './util.mjs';

// Tool names of the Copilot runtime (CLI hooks reference; VS Code's Copilot
// harness and the Copilot app run the same runtime). hooks.json's matcher is
// built from the same two lists (a test keeps them equal).
export const SHELL_TOOLS = ['bash', 'powershell', 'write_bash', 'write_powershell'];
export const EDIT_TOOLS = ['edit', 'create', 'str_replace_editor', 'apply_patch'];
const PATH_KEYS = ['path', 'file_path', 'filePath', 'new_path', 'newPath', 'old_path', 'oldPath'];
const FOLD = process.platform === 'win32' || process.platform === 'darwin';
// What the kit's scripts write, as a shell command could name it.
const RECORDS = String.raw`migration[\\/]+(?:kit\.json|analysis(?:[\\/]+(?:(?:config|manifest)\.json|features(?:[\\/]|\b))|(?:[\\/]|\b))|approvals\.json|runs(?:[\\/]|\b)|review(?:[\\/]|\b))`;
// Only the orchestrator records questions and schema exceptions.
const ORCHESTRATOR_ONLY = 'only the orchestrator writes migration/questions.json, migration/questions.md and migration/schema-exceptions.json';
const QUESTIONS_FILES = String.raw`migration[\\/]+(?:questions\.(?:json|md)|schema-exceptions\.json)(?![\w.-])`;
const WRITE_VERBS = '(?:set-content|add-content|out-file|clear-content|new-item|ni|copy-item|cp|copy|move-item|mv|move|rename-item|ren|remove-item|rm|del|erase|tee|tee-object|truncate|dd|sed|perl)';
const writePatternsFor = (rawTarget) => { const target = `(?:${rawTarget})`; return [
  new RegExp(String.raw`(?:^|[\s;&|(])${WRITE_VERBS}\b[^;|&]*${target}`, 'i'),
  new RegExp(String.raw`>>?\s*["']?[^\s;|&]*${target}`, 'i'),
  new RegExp(String.raw`\[(?:system\.)?io\.file\]::\w+\([^)]*${target}`, 'i'),
  new RegExp(String.raw`(?:^|[\s;&|(])(?:node|python3?|py|perl|ruby|php)(?:\.exe)?\b[^;|&]*\s-(?:e|p|c|r)\b[^;|&]*${target}`, 'i'),
  // git can put back an older record too.
  new RegExp(String.raw`(?:^|[\s;&|(])git(?:\.exe)?\s+(?:checkout|restore|reset|mv|rm|apply|stash)\b[^;|&]*${target}`, 'i'),
]; };
const RECORD_WRITES = writePatternsFor(RECORDS);
const QUESTION_WRITES = writePatternsFor(QUESTIONS_FILES);
export const writesRecord = (command) => RECORD_WRITES.some((pattern) => pattern.test(command));
export const writesQuestions = (command) => QUESTION_WRITES.some((pattern) => pattern.test(command));
// The bdd.mjs commands that record the person's decisions.
// Options may come before the command (bdd.mjs --root . approve survey).
const OPTION = String.raw`--[\w-]+(?:=\S+|\s+(?!--)(?:"[^"]*"|'[^']*'|\S+))?`;
const DECISION = new RegExp(String.raw`bdd\.mjs["']?(?:\s+${OPTION})*\s+["']?(?:approve|import|resolution|decision|accept|agree|reopen)\b`, 'i');
export const recordsDecision = (command) => DECISION.test(command);

export const enforced = (root) => {
  const broken = configProblem(root);
  if (broken) throw new Error(`${broken}; the hook is off until it is corrected`);
  return hooksOn(readConfig(root));
};

function parsedArgs(raw) {
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : {};
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : { input: raw }; } catch { return { input: raw }; }
}

// The paths an edit call writes: the usual argument names, and the file headers
// of a patch: `*** Add/Update/Delete File:` and `*** Move to:` in the apply_patch
// format, or `--- a/x` directly followed by `+++ b/x` in a unified diff.
export function editPaths(args) {
  const found = [];
  for (const key of PATH_KEYS) if (typeof args[key] === 'string' && args[key].trim()) found.push(args[key].trim());
  const patch = ['input', 'patch', 'diff'].map((k) => args[k]).find((v) => typeof v === 'string') ?? '';
  const lines = patch.split(/\r?\n/);
  const applyPatch = lines.some((line) => /^\*\*\* (?:Begin Patch|(?:Add|Update|Delete) File:)/.test(line));
  lines.forEach((line, i) => {
    let m;
    if (applyPatch) m = line.match(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/) || line.match(/^\*\*\* Move to:\s*(.+?)\s*$/);
    else if (/^--- /.test(line) && /^\+\+\+ /.test(lines[i + 1] ?? '')) {
      for (const header of [line, lines[i + 1]]) {
        const h = header.match(/^(?:---|\+\+\+) (?:[ab]\/)?(.+?)(?:\t.*)?\s*$/);
        if (h && h[1] !== '/dev/null') found.push(h[1]);
      }
    }
    if (m) found.push(m[1]);
  });
  return [...new Set(found)];
}


const fold = (s) => (FOLD ? s.toLowerCase() : s);
const relTo = (root, file) => path.relative(root, file).split(path.sep).join('/');
const under = (rel, dir) => dir === '' || fold(rel) === fold(dir) || fold(rel).startsWith(`${fold(dir)}/`);
const inside = (rel) => rel !== '' && !rel.startsWith('../') && rel !== '..' && !path.isAbsolute(rel);

// The folder of each agreed feature under migration/features/ (relative to the repository).
function agreedFolders(root) {
  const dir = path.join(root, 'migration', 'review');
  let ids = [];
  try { ids = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'agreed.json'))).map((n) => n.toLowerCase()); } catch { return []; }
  if (!ids.length) return [];
  return featureDirs(root).filter((f) => ids.includes(safeName(f.id).toLowerCase())).map((f) => f.dir);
}

// Why an agent may not write this path, or null.
export function protectedPath(root, file, { pluginRoot = KIT_ROOT, subagent = false } = {}) {
  for (const kit of new Set([pluginRoot, KIT_ROOT].filter(Boolean))) {
    const k = relTo(path.resolve(kit), file);
    if (k === '' || inside(k)) return 'it is part of the spec-relay kit, which agents never change';
  }
  const rel = relTo(root, file);
  if (!inside(rel)) return null;
  const config = readConfig(root);
  const source = folder(config.sourceRoot);
  const target = folder(config.targetRoot);
  if (under(rel, 'migration/analysis/features')) return 'only the person changes inventory decisions';
  if (fold(rel) === 'migration/analysis/config.json') return 'only the person changes analysis settings';
  if (fold(rel) === 'migration/analysis/manifest.json') return 'only bdd.mjs inventory scan writes the analysis manifest';
  if (fold(rel) === 'migration/kit.json') return 'migration/kit.json holds the person\'s settings; ask the person to change it themselves';
  if (fold(rel) === 'migration/approvals.json') return 'only bdd.mjs approve writes approvals.json, after the person approved in the chat';
  if (subagent && ['migration/questions.json', 'migration/questions.md', 'migration/schema-exceptions.json'].includes(fold(rel))) return ORCHESTRATOR_ONLY;
  if (under(rel, 'migration/runs')) return 'only bdd.mjs run writes the run records; run the scenarios again instead';
  if (under(rel, 'migration/review')) return 'only bdd.mjs writes the review pages, answers, agreements and resolutions (review, import, agree, resolution)';
  for (const dir of agreedFolders(root)) {
    if (under(rel, dir)) return `${dir} is agreed: the reviewers said yes to these scenarios as they are. If they must change, the person decides, then bdd.mjs reopen sets the agreement aside and the reviewers are asked again`;
  }
  const own = ['migration', 'tests/bdd', ...(target ? [target] : [])];
  if (!source) {
    if (!own.some((dir) => under(rel, dir))) return `with the source root ".", agents change only migration/, tests/bdd/ and the target root (${target || 'not set'})`;
  } else if (under(rel, source) && !(target && under(rel, target))) return `it is under the source root ${source}, which is read-only`;
  return null;
}

// The folders a shell command runs in: its cwd, and every `cd`/`Set-Location`
// target in it, so `cd repo; Set-Content migration/kit.json x` is checked in repo.
function shellDirs(cwd, command) {
  const dirs = [cwd];
  for (const m of command.matchAll(/(?:^|[;&|(]\s*)(?:cd|chdir|set-location|sl|push-location|pushd)\s+(?:-(?:literal)?path\s+)?("[^"]+"|'[^']+'|[^\s;&|)]+)/gi)) {
    dirs.push(path.resolve(cwd, m[1].replace(/^["']|["']$/g, '')));
  }
  return dirs;
}

// The orchestrator may itself run as a subagent of the default agent; it keeps
// its rights. Every other subagent (the kit's analyst, checker, reviewer and implementer,
// or any other) does not.
const isSubagent = (payload) => {
  const type = String(payload.agentType ?? payload.agent_type ?? payload.agentName ?? payload.agent_name ?? '');
  if (/spec-relay-orchestrator$/i.test(type)) return false;
  return Boolean(payload.agentId ?? payload.agent_id ?? type);
};

// Why the call is denied, or null. `payload` is the hook input (camelCase, or the
// VS Code compatible snake_case form).
export function decide(payload, { pluginRoot = process.env.PLUGIN_ROOT || process.env.COPILOT_PLUGIN_ROOT || KIT_ROOT } = {}) {
  const cwd = path.resolve(payload.cwd ?? process.cwd());
  const tool = String(payload.toolName ?? payload.tool_name ?? '').toLowerCase();
  const args = parsedArgs(payload.toolArgs ?? payload.tool_input);
  const subagent = isSubagent(payload);
  if (SHELL_TOOLS.includes(tool)) {
    const command = String(args.command ?? args.input ?? '');
    for (const dir of shellDirs(cwd, command)) {
      const root = findRoot(dir);
      if (!root || !enforced(root)) continue;
      if (writesRecord(command)) return 'only the person changes analysis settings and decisions. migration/kit.json, the analysis manifest, approvals.json, runs/ and review/ are written only by the kit\'s scripts (setup.mjs and bdd.mjs); run the script instead';
      // cd migration/analysis; rm config.json names no migration/ path.
      // The same write spelled from migration/ or from inside features/
      // is the same write.
      const relDir = fold(relTo(root, dir));
      const relativeTargets = relDir === 'migration'
        ? String.raw`analysis(?:[\\/]+(?:(?:config|manifest)\.json|features(?:[\\/]|\b))|(?:[\\/]|\b))`
        : relDir === 'migration/analysis'
          ? String.raw`(?:config|manifest)\.json|features(?:[\\/]|\b)|\.\.?\b`
          : under(relDir, 'migration/analysis/features') ? String.raw`\S+` : null;
      if (relativeTargets && writePatternsFor(relativeTargets).some((pattern) => pattern.test(command))) {
        return 'analysis settings, decisions and manifest are written only by the person and bdd.mjs inventory scan; run the script instead';
      }
      if (subagent && writesQuestions(command)) return ORCHESTRATOR_ONLY;
      if (subagent && recordsDecision(command)) return 'only the orchestrator runs bdd.mjs approve, import, resolution, decision, accept, agree and reopen: they record the person\'s decisions';
    }
    return null;
  }
  if (!EDIT_TOOLS.includes(tool)) return null;
  if (tool === 'str_replace_editor' && /^view$/i.test(String(args.command ?? ''))) return null;
  for (const p of editPaths(args)) {
    const file = path.resolve(cwd, p);
    const root = findRoot(path.dirname(file)) ?? findRoot(cwd);
    if (!root || !enforced(root)) continue;
    const why = protectedPath(root, file, { pluginRoot, subagent });
    if (why) return `spec-relay does not let agents write ${relTo(root, file) || p}: ${why}.`;
  }
  return null;
}

// JSON with every non-ASCII character escaped, so a console code page (CP932 in
// Japanese Windows PowerShell) cannot garble the decision into unreadable output.
const ascii = (value) => JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

export function main(input, options) {
  let payload;
  try { payload = JSON.parse(String(input || '{}').replace(/^\uFEFF/, '')); } catch { return ''; }
  if (!payload || typeof payload !== 'object') return '';
  const why = decide(payload, options);
  return why ? ascii({ permissionDecision: 'deny', permissionDecisionReason: `spec-relay: ${why}` }) : '';
}

if (invokedDirectly(import.meta.url)) {
  try {
    const out = main(fs.readFileSync(0, 'utf8'));
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`spec-relay hook: ${error.message}; the tool call goes through the normal permission flow\n`);
  }
  process.exitCode = 0;
}
