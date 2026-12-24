#!/usr/bin/env node
// Checks, before a migration starts and at the start of every session, that
// this machine and the repository being migrated have what the spec-relay
// steps need, so that a migration does not stop halfway on something the
// environment lacks. Every problem comes with what the person should do.
//
//   node doctor.mjs [--target DIR] [--client cli|vscode|app] [--json] [--lang ja|en]
//       the environment checks
//   node doctor.mjs --trial [--target DIR]
//       after setup: the tasks of the subagent trial (JSON). The orchestrator
//       gives each to its subagent in one wave; each writes one small file
//       (the implementer's in the target root, where it writes during a port).
//   node doctor.mjs --trial-check [--target DIR] [--client cli|vscode|app] [--json] [--lang ja|en]
//       after that wave: checks what the trial subagents wrote, cleans up and
//       records a passed trial in migration/.local/trial.json
//
// Exit code 0: nothing blocks (warnings may remain), 1: something must be fixed
// first, 2: bad usage. --json prints ASCII-only JSON (\uXXXX escapes), so a
// Windows console code page cannot garble it.
//
// The checks change nothing in the repository. They write and remove one
// temporary file to test write access. --trial removes what an earlier trial
// left (migration/.work/trial/ and <target root>/spec-relay-trial.md);
// --trial-check removes them again and records a passed trial in
// migration/.local/trial.json (git-ignored).
//
// This file uses only syntax Node.js 14 can read, and loads the other kit
// modules after the Node.js check, so an old Node.js gets that check's message
// instead of a SyntaxError.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Node.js 20 is out of support (April 2026); playwright-bdd and @playwright/test need 20 or later.
// 22.0.0 ships npm 10.5.1, whose npm.ps1 runs a global npm that is not there:
// `npm` fails in PowerShell, the users' shell. 22.1.0 (npm 10.7.0) checks first.
export const NODE_MIN = '22.1.0';
// Recommended client versions: fixes for parallel subagents and their permission
// prompts (Copilot CLI 1.0.106-1.0.109); the Copilot harness is the VS Code default from 1.143.
export const CLIENT_MIN = { cli: '1.0.109', vscode: '1.143.0' };
export const TRIAL_DIR = 'migration/.work/trial';
// Per machine and client, so it stays out of git (migration/.gitignore lists .local/).
export const TRIAL_RECORD = 'migration/.local/trial.json';
const TRIAL_FILE = 'spec-relay-trial.md';
// The subagent roles, as in config.mjs (repeated here: this file loads no kit module before the Node.js check).
export const ROLES = ['analyst', 'checker', 'reviewer', 'implementer'];
// The reasoning effort a role runs on when kit.json does not say (config.mjs DEFAULTS; a test keeps them equal).
export const DEFAULT_EFFORT = { analyst: 'session', checker: 'session', reviewer: 'high', implementer: 'session' };
const CLIENTS = ['cli', 'vscode', 'app'];
// Paths under migration/features/, tests/bdd/.features-gen/ and test-results/
// repeat the feature's name; past this many characters in the repository path,
// Windows' 260-character limit is near.
const LONG_TARGET = 100;

// "1.2.3" or "v1.2.3 (extra)" -> [1, 2, 3], or null.
export function parseVersion(text) {
  const m = String(text || '').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
}

export function compareVersions(a, b) {
  const x = typeof a === 'string' ? parseVersion(a) : a;
  const y = typeof b === 'string' ? parseVersion(b) : b;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

const showVersion = (v) => v.join('.');

// Windows environment names are case-insensitive.
function envValue(env, name) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? '' : (env[key] || '');
}

// Which toolchain a target language needs from step 6 on (building the new system). Commands are tried
// in order; the first that runs counts.
const TOOLCHAINS = [
  { match: /\bjava\b|kotlin|scala|spring/i, name: 'JDK', commands: [['java', ['-version']], ['javac', ['-version']]], all: true, install: 'winget install Microsoft.OpenJDK.21' },
  { match: /typescript|javascript|node/i, name: 'npm', commands: [['npm', ['--version'], 'npm/bin/npm-cli.js']], install: 'winget install OpenJS.NodeJS.LTS' },
  { match: /python/i, name: 'Python', commands: [['py', ['-3', '--version']], ['python', ['--version']], ['python3', ['--version']]], install: 'winget install Python.Python.3.13' },
  { match: /c#|csharp|\.net|dotnet|f#|vb/i, name: '.NET SDK', commands: [['dotnet', ['--version']]], install: 'winget install Microsoft.DotNet.SDK.9' },
  { match: /php/i, name: 'PHP', commands: [['php', ['--version']]], install: 'winget install PHP.PHP.8.4' },
  { match: /^go\b|golang/i, name: 'Go', commands: [['go', ['version']]], install: 'winget install GoLang.Go' },
  { match: /rust/i, name: 'Rust', commands: [['cargo', ['--version']]], install: 'winget install Rustlang.Rustup' },
];

export function toolchainFor(language) {
  return TOOLCHAINS.find((t) => t.match.test(language || '')) || null;
}

// --- the checks ------------------------------------------------------------
// Each returns { id, level: 'ok' | 'info' | 'warn' | 'fail', message, fix? }.
// `ctx.t(ja, en)` picks the person's language.

export function checkNode(ctx) {
  const v = parseVersion(ctx.nodeVersion);
  if (v && compareVersions(v, NODE_MIN) >= 0) return { id: 'node', level: 'ok', message: `Node.js ${showVersion(v)}` };
  return {
    id: 'node', level: 'fail',
    message: ctx.t(`Node.js ${ctx.nodeVersion} は古すぎます。${NODE_MIN} 以上が必要です（20 系はサポートが終わっています）。`, `Node.js ${ctx.nodeVersion} is too old: ${NODE_MIN} or later is required (20.x is out of support).`),
    fix: ctx.t('`winget install OpenJS.NodeJS.LTS` で新しい版を入れ、新しいターミナルを開いてからもう一度確かめてください（macOS・Linux は https://nodejs.org/ から）。',
      'Install a current version (Windows: `winget install OpenJS.NodeJS.LTS`; macOS and Linux: https://nodejs.org/), open a new terminal and check again.'),
  };
}

export function checkKit(ctx) {
  const needed = [
    ...['index', 'parse', 'tree', 'effects', 'identity', 'coverage', 'references'].map((s) => `scripts/inventory/${s}.mjs`),
    ...['php', 'java', 'csharp', 'javascript', 'typescript', 'python', 'go', 'ruby'].map((s) => `scripts/inventory/languages/${s}.mjs`),
    'templates/analysis/package.json', 'templates/analysis/package-lock.json',
    ...['setup', 'config', 'command', 'system', 'run', 'hook', 'doctor', 'bdd', 'bdd-cli', 'bdd-run', 'bdd-model', 'bdd-state', 'bdd-context', 'bdd-decisions', 'bdd-review', 'bdd-trail', 'bdd-compare', 'ddl', 'schema-compare', 'outside', 'mail', 'canvas', 'questions', 'util'].map((s) => `scripts/${s}.mjs`),
    'scripts/bdd-review/review.css', 'scripts/bdd-review/review.js',
    'com.github.copilot/hooks/hooks.json', 'com.github.copilot/extensions/spec-relay-canvas/extension.mjs',
    ...['orchestrator', ...ROLES].map((a) => `com.github.copilot/agents/spec-relay-${a}.agent.md`),
    'skills/spec-relay/SKILL.md', 'skills/spec-relay/recommendations.md',
    // The step procedures the core skill routes to (progressive disclosure):
    // a missing one leaves the orchestrator without that step's procedure.
    ...['setup', 'asking', 'parallel', 'models', 'reviews', 'survey', 'design', 'scenarios', 'old-run', 'business-review', 'build', 'finish', 'lessons-and-status']
      .map((s) => `skills/spec-relay/references/${s}.md`),
    ...['plan.md', 'design.md', 'questions.md', 'survey/context-map.md', 'survey/database.md', 'survey/dependencies.md', 'survey/glossary.md', 'survey/hearing.md', 'survey/inventory.md', 'survey/runtime.md'].map((f) => `templates/migration/${f}`),
    ...['package.json', 'package-lock.json', 'playwright.config.mjs', 'support.mjs', 'sendmail.cjs', 'adapters/old.mjs', 'adapters/new.mjs', 'steps/README.md'].map((f) => `templates/bdd/${f}`),
    ...['db-common.ps1', 'create-old-db.ps1', 'reset-old.ps1'].map((f) => `templates/test-db/postgresql/${f}`),
    ...['db-common.ps1', 'create-old-db.ps1', 'reset-old.ps1', 'export-schema.ps1'].map((f) => `templates/test-db/sqlserver/${f}`),
    ...['db-common.ps1', 'create-old-db.ps1', 'reset-old.ps1'].map((f) => `templates/test-db/mysql/${f}`),
  ];
  const missing = needed.filter((rel) => !ctx.exists(path.join(ctx.kitRoot, rel)));
  if (!missing.length) return { id: 'kit', level: 'ok', message: `spec-relay ${ctx.kitVersion} (${ctx.kitRoot})` };
  return {
    id: 'kit', level: 'fail',
    message: ctx.t(`キットのファイルが欠けています: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` ほか ${missing.length - 5} 件` : ''}`,
      `kit files are missing: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}`),
    fix: ctx.t('キットを入れ直してください（Copilot CLI: `copilot plugin uninstall spec-relay` のあと `copilot plugin install spec-relay@spec-relay-marketplace`。VS Code・Copilot app: プラグインを削除して入れ直す）。',
      'Reinstall the kit (Copilot CLI: `copilot plugin uninstall spec-relay`, then `copilot plugin install spec-relay@spec-relay-marketplace`; VS Code and the Copilot app: remove and add the plugin again).'),
  };
}

// Stay self-contained so doctor can still report an incomplete kit.
export const analysisInstall = 'npm.cmd ci --prefix migration/.local/analysis --ignore-scripts --no-audit --no-fund';
export function analysisTools(root, kitRoot, tracked) {
  const local = 'migration/.local/analysis';
  const problems = [];
  const fixes = [];
  if (tracked.length) {
    problems.push(`git tracks ${local}/node_modules`);
    fixes.push(`git rm -r --cached ${local}/node_modules`);
  }
  const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  for (const name of ['package.json', 'package-lock.json']) {
    const file = path.join(root, local, name);
    try {
      if (digest(file) === digest(path.join(kitRoot, 'templates/analysis', name))) continue;
    } catch { /* missing or unreadable */ }
    problems.push(`missing or different ${local}/${name}`);
    if (fs.existsSync(file)) fixes.push(`move aside ${local}/${name}`);
  }
  if (problems.length) fixes.push('bdd.mjs inventory init');
  const pkg = `${local}/node_modules/@vscode/tree-sitter-wasm`;
  let version;
  try { version = JSON.parse(fs.readFileSync(path.join(root, pkg, 'package.json'), 'utf8')).version; } catch { /* not installed */ }
  if (version !== '0.3.1' || !['tree-sitter.js', 'tree-sitter.wasm'].every((name) => fs.existsSync(path.join(root, pkg, 'wasm', name)))) {
    problems.push(`missing ${pkg} 0.3.1`);
  }
  if (!problems.length) return null;
  return { id: 'analysis-tools', level: 'fail', message: problems.join(', '), fix: fixes.concat(analysisInstall).join(' then ') };
}

function checkAnalysis(ctx) {
  if (!ctx.exists(path.join(ctx.target, 'migration/analysis/config.json'))) return null;
  const tracked = ctx.trackedModules ? ctx.trackedModules(ctx.target, 'migration/.local/analysis/node_modules') : [];
  if (tracked === null) {
    return { id: 'analysis-tools', level: 'fail', message: 'cannot check whether git tracks migration/.local/analysis/node_modules', fix: 'make git work in this repository, then run doctor again' };
  }
  return analysisTools(ctx.target, ctx.kitRoot, tracked);
}

// The scenario tools (playwright-bdd and @playwright/test) are pinned per
// repository in tests/bdd (installed by setup with npm ci). Before setup, only
// npm is needed; after it, they must be installed there.
export function checkTools(ctx) {
  const rerun = ctx.t('リポジトリで `node "<キットのフォルダー>/scripts/setup.mjs" --target . --apply` をもう一度実行してください（tests/bdd で `npm ci` を実行します）。',
    'Run setup again (`node "<kit>/scripts/setup.mjs" --target . --apply`; it runs `npm ci` in tests/bdd).');
  if (!ctx.setUp) {
    const npm = ctx.exec('npm', ['--version'], { cwd: ctx.target, npmScript: 'npm/bin/npm-cli.js' });
    if (!npm.found || npm.status !== 0) {
      return {
        id: 'bdd-tools', level: 'fail',
        message: npm.found ? ctx.t('npm が動きません（`npm --version` が失敗します）。導入スクリプトは npm でシナリオの道具（playwright-bdd と Playwright）をこのリポジトリに入れます。', 'npm does not run (`npm --version` fails); setup installs the scenario tools (playwright-bdd and Playwright) into this repository with npm.')
          : ctx.t('npm が見つかりません。導入スクリプトは npm でシナリオの道具（playwright-bdd と Playwright）をこのリポジトリに入れます。', 'npm was not found; setup installs the scenario tools (playwright-bdd and Playwright) into this repository with npm.'),
        fix: ctx.t('Node.js を入れ直してください（`winget install OpenJS.NodeJS.LTS`）。npm は Node.js に含まれます。', 'Reinstall Node.js (Windows: `winget install OpenJS.NodeJS.LTS`); npm comes with it.'),
      };
    }
    return { id: 'bdd-tools', level: 'ok', message: ctx.t(`シナリオの道具は、導入のときにこのリポジトリ（tests/bdd）へ入れます（npm ${(npm.stdout || '').trim()}）。`, `setup installs the scenario tools into this repository (tests/bdd) with npm ${(npm.stdout || '').trim()}.`) };
  }
  const tracked = ctx.trackedModules ? ctx.trackedModules(ctx.target) : [];
  if (tracked === null) {
    return {
      id: 'bdd-tools', level: 'fail',
      message: ctx.t('git が tests/bdd/node_modules を管理しているか確かめられません。', 'cannot check whether git tracks tests/bdd/node_modules.'),
      fix: ctx.t('このリポジトリで git が動くようにして、もう一度確かめてください。', 'Make git work in this repository, then check again.'),
    };
  }
  if (tracked.length) {
    return {
      id: 'bdd-tools', level: 'fail',
      message: ctx.t(`git が tests/bdd/node_modules の中のファイルを管理しています（${tracked.length} 件）。キットはここから Playwright を起動するので、リポジトリに含まれたコードは実行しません。`, `git tracks ${tracked.length} file(s) under tests/bdd/node_modules; the kit runs Playwright from there, so it does not run code that came with the repository.`),
      fix: ctx.t('`git rm -r --cached tests/bdd/node_modules` でリポジトリから外し、導入スクリプトをもう一度実行してください。', 'Remove them from the repository (`git rm -r --cached tests/bdd/node_modules`), then run setup again.'),
    };
  }
  const missing = ['playwright-bdd', '@playwright/test', '@cucumber/gherkin']
    .filter((name) => !ctx.exists(path.join(ctx.target, 'tests/bdd/node_modules', name, 'package.json')));
  if (missing.length) {
    return {
      id: 'bdd-tools', level: 'fail',
      message: ctx.t(`tests/bdd にシナリオの道具が入っていません（${missing.join(', ')}。clone した直後によく起きます）。`, `the scenario tools are not installed in tests/bdd (${missing.join(', ')}; common right after a clone).`),
      fix: rerun,
    };
  }
  return { id: 'bdd-tools', level: 'ok', message: ctx.t('シナリオの道具（playwright-bdd・Playwright）が tests/bdd に入っています。', 'the scenario tools (playwright-bdd, Playwright) are installed in tests/bdd.') };
}

export function checkPowershell(ctx) {
  if (ctx.platform !== 'win32') return null;
  const shim = ctx.findInPath('npm.ps1');
  if (!shim) return null;
  // Windows PowerShell 5.1 and PowerShell 7 keep separate policies; the agent's shell may be either.
  const blocked = (ctx.executionPolicy() || []).filter((p) => /^(restricted|allsigned|undefined)$/i.test(p.policy));
  if (!blocked.length) return null;
  const which = blocked.map((p) => `${p.shell} ${p.policy}`).join(', ');
  return {
    id: 'powershell', level: 'info',
    message: ctx.t(`PowerShell の実行ポリシー（${which}）のため、そこで \`npm\` と打つと「スクリプトの実行が無効」で止まります。`, `the PowerShell execution policy (${which}) stops a typed \`npm\` there with "running scripts is disabled".`),
    fix: ctx.t('`npm.cmd` と打てば動きます（キットのスクリプトは影響を受けません）。ポリシーを変えるかはご自身で判断してください（`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`）。',
      'Type `npm.cmd` instead (the kit\'s scripts are not affected). Whether to change the policy is your decision (`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`).'),
  };
}

export function checkGit(ctx) {
  const git = ctx.exec('git', ['--version'], { cwd: ctx.target });
  if (!git.found || git.status !== 0) {
    return [{
      id: 'git', level: 'warn', message: git.found ? ctx.t('git が動きません（`git --version` が失敗します）。', 'git does not run (`git --version` fails).') : ctx.t('git が見つかりません。', 'git was not found.'),
      fix: ctx.t('`winget install Git.Git` で入れてください。git がなくても動きますが、元ファイルの一覧にビルドの出力（bin/・obj/ など）が混ざり、サブエージェントが割り当て外のファイルを変えたことも見つけにくくなります。',
        'Install it (`winget install Git.Git`). The kit runs without git, but the source file list then includes build output (bin/, obj/) and edits outside a subagent\'s assignment are harder to see.'),
    }];
  }
  const results = [{ id: 'git', level: 'ok', message: (git.stdout || '').trim() || 'git' }];
  const top = ctx.exec('git', ['rev-parse', '--show-toplevel'], { cwd: ctx.target });
  const stderr = top.stderr || '';
  if (/dubious ownership|safe\.directory/i.test(stderr)) {
    // Git prints the exact command, including the %(prefix)/// form network folders need.
    const suggested = stderr.match(/git config --global --add safe\.directory\s+(.+?)\s*$/m);
    const command = suggested ? `git config --global --add safe.directory ${suggested[1]}` : `git config --global --add safe.directory "${ctx.target.replace(/\\/g, '/')}"`;
    results.push({
      id: 'git-repo', level: 'warn',
      message: ctx.t('git がこのフォルダーを「所有者が違う」として拒否しています（別のドライブや別のユーザーが作ったフォルダーでよく起きます）。このままでは git を使う確認が働きません。', 'git refuses this folder as owned by someone else (common on another drive or a folder another user created); the kit\'s git checks cannot work.'),
      fix: ctx.t(`\`${command}\` を実行してください（git の全体設定を変えるので、ご自身で判断してください）。`, `Run \`${command}\` (it changes git's global config, so it is your decision).`),
    });
  } else if (top.status !== 0) {
    results.push({
      id: 'git-repo', level: 'warn',
      message: ctx.t('このフォルダーは git リポジトリではありません。', 'this folder is not a git repository.'),
      fix: ctx.t('移行前の状態に戻せるよう、`git init` のあと今のファイルをコミットしてから始めることを勧めます。git がないと、元ファイルの一覧にビルドの出力が混ざります。',
        'Run `git init` and commit the current files first, so you can always go back. Without it, the source file list includes build output.'),
    });
  } else {
    const same = ctx.samePath((top.stdout || '').trim(), ctx.target);
    if (!same) {
      results.push({
        id: 'git-repo', level: 'warn',
        message: ctx.t(`リポジトリの一番上（${(top.stdout || '').trim()}）ではなく、その中のフォルダーで実行しています。`, `this is a folder inside the repository, not its top (${(top.stdout || '').trim()}).`),
        fix: ctx.t('リポジトリの一番上のフォルダーを開いて始めてください。中のフォルダーだと、元ファイルの一覧に git が無視するファイルまで入ります。', 'Open the repository\'s top folder instead; from a subfolder the source file list also includes files git ignores.'),
      });
    } else {
      // Uncommitted changes matter before setup only: during a migration there always are some.
      const dirty = ctx.setUp ? null : ctx.exec('git', ['status', '--porcelain'], { cwd: ctx.target });
      if (dirty && dirty.status === 0 && (dirty.stdout || '').trim()) {
        results.push({
          id: 'git-repo', level: 'info',
          message: ctx.t('コミットしていない変更があります。', 'there are uncommitted changes.'),
          fix: ctx.t('導入の前にコミットしておくと、キットが加えたものだけを見分けて戻せます。', 'Commit them before setup, so the kit\'s changes stay separate and easy to undo.'),
        });
      } else {
        results.push({ id: 'git-repo', level: 'ok', message: ctx.t('git リポジトリの一番上です。', 'the top of a git repository.') });
      }
    }
  }
  if (ctx.platform === 'win32' && ctx.target.length > LONG_TARGET) {
    const longpaths = ctx.exec('git', ['config', '--get', 'core.longpaths'], { cwd: ctx.target });
    if ((longpaths.stdout || '').trim().toLowerCase() !== 'true') {
      results.push({
        id: 'long-paths', level: 'warn',
        message: ctx.t(`フォルダーのパスが ${ctx.target.length} 文字あります。シナリオやテスト結果のフォルダーではパスが長くなり、Windows の 260 文字の制限に当たることがあります。`, `the folder path is ${ctx.target.length} characters long; paths under migration/features/ and the test results grow and may hit Windows' 260-character limit.`),
        fix: ctx.t('`C:\\work\\proj` のような短い場所に移すか、`git config --global core.longpaths true` で git の長いパスを有効にしてください。', 'Move the repository to a short path such as `C:\\work\\proj`, or let git use long paths: `git config --global core.longpaths true`.'),
      });
    }
  }
  return results;
}

export function checkTarget(ctx) {
  const results = [];
  if (!ctx.isDir(ctx.target)) {
    return [{ id: 'target', level: 'fail', message: ctx.t(`フォルダーがありません: ${ctx.target}`, `not a folder: ${ctx.target}`), fix: ctx.t('移行するリポジトリのフォルダーを開いて（または --target で指定して）実行してください。', 'Run it in (or pass --target) the folder of the repository to migrate.') }];
  }
  const error = ctx.tryWrite(ctx.target);
  if (error) {
    results.push({
      id: 'target', level: 'fail',
      message: ctx.t(`このフォルダーに書き込めません（${error}）。`, `cannot write to this folder (${error}).`),
      fix: ctx.t('読み取り専用でないか、Program Files の下でないかを確かめてください。Windows のセキュリティの「コントロールされたフォルダー アクセス」が有効だと、ドキュメントやデスクトップの下に Node.js が書き込めません。その場合は `C:\\work\\proj` のような場所に移すか、node.exe を許可してください。',
        'Check that the folder is not read-only or under Program Files. Windows Security\'s "Controlled folder access" blocks Node.js from writing under Documents and Desktop: move the repository to a folder such as `C:\\work\\proj`, or allow node.exe.'),
    });
  } else {
    results.push({ id: 'target', level: 'ok', message: ctx.t(`書き込めます: ${ctx.target}`, `writable: ${ctx.target}`) });
  }
  if (ctx.platform === 'win32' && /^\\\\/.test(ctx.target)) {
    results.push({
      id: 'network-folder', level: 'warn',
      message: ctx.t('ネットワーク上のフォルダー（\\\\ で始まるパス）です。cmd.exe はここを作業フォルダーにできないため、`npm.cmd` などを使うコマンドが止まります。ファイルの移動も遅く、ロックで失敗しやすくなります。', 'this is a network folder (a \\\\ path). cmd.exe cannot work in it, so commands through `npm.cmd` and similar shims stop, and folder moves are slow and fail on locks more often.'),
      fix: ctx.t('リポジトリを手元のドライブ（`C:\\work\\proj` など）に置いて使ってください。', 'Work on a local copy of the repository (for example `C:\\work\\proj`).'),
    });
  }
  const synced = syncedFolder(ctx);
  if (synced) {
    results.push({
      id: 'sync-folder', level: 'warn',
      message: ctx.t(`${synced} で同期しているフォルダーの中です。同期中のファイルはロックされ、テストの結果や記録の書き込みが EPERM や EBUSY で失敗することがあります。`, `the folder is synchronised by ${synced}. Files being uploaded are locked, and writing test results and records can fail with EPERM or EBUSY.`),
      fix: ctx.t('同期しない場所（`C:\\work\\proj` など）にリポジトリを置くか、移行の間は同期を一時停止してください。', 'Keep the repository outside the synchronised folder (for example `C:\\work\\proj`), or pause synchronisation during the migration.'),
    });
  }
  return results;
}

function syncedFolder(ctx) {
  const here = ctx.target.replace(/\\/g, '/').toLowerCase();
  for (const name of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']) {
    const dir = envValue(ctx.env, name).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
    if (dir && (here === dir || here.startsWith(`${dir}/`))) return 'OneDrive';
  }
  // Box Drive's folder has a common name, so only the one directly in the home folder counts.
  const home = (ctx.home || '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  if (home && (here === `${home}/box` || here.startsWith(`${home}/box/`))) return 'Box';
  const parts = ctx.target.split(/[\\/]+/);
  const hit = parts.find((p) => /^(onedrive( - .*)?|dropbox|google drive|icloud ?drive)$/i.test(p));
  return hit ? hit.replace(/ - .*/, '') : null;
}

// What setup left in the repository, and whether it still matches this kit.
export function checkSetup(ctx) {
  const results = [];
  if (ctx.exists(path.join(ctx.target, 'openspec/config.yaml')) || ctx.exists(path.join(ctx.target, 'openspec/spec-relay'))) {
    results.push({
      id: 'openspec-leftover', level: 'info',
      message: ctx.t('openspec/ があります。spec-relay 0.x（OpenSpec を使う版）の成果物です。この版のキットは使いません。', 'openspec/ exists: files of spec-relay 0.x (the OpenSpec version). This kit does not use them.'),
      fix: ctx.t('途中の移行を続けるなら、0.x のキットのままにしてください。新しく始めるなら、仕様は元のコードを読む助けとして残しても、消してもかまいません（docs/UPGRADING.md）。', 'To finish a migration in progress, keep the 0.x kit. To start over, keep the old specs as reading help or delete them (docs/UPGRADING.md).'),
    });
  }
  if (ctx.configProblem) {
    results.push({
      id: 'setup', level: 'fail',
      message: ctx.t(`migration/kit.json（このリポジトリの設定）を読めません：${ctx.configProblem}`, `the settings of this repository cannot be read: ${ctx.configProblem}`),
      fix: ctx.t('自分でファイルを直すか、git で前の中身に戻してください（フォルダーの区切りは `/` で書きます）。直すまで導入スクリプトは何も変えません。', 'Correct the file yourself, or restore it from git (write folders with `/`). Until then setup changes nothing.'),
    });
    return results;
  }
  if (!ctx.setUp) {
    results.push({ id: 'setup', level: 'info', message: ctx.t('まだ導入していません。', 'spec-relay is not set up in this repository yet.'), fix: ctx.t('次は導入です（オーケストレーターが setup.mjs を実行します）。', 'Next: setup (the orchestrator runs setup.mjs).') });
    return results;
  }
  const config = ctx.config || {};
  if (typeof config.kit === 'string' && parseVersion(config.kit) && parseVersion(ctx.kitVersion) && compareVersions(config.kit, ctx.kitVersion) > 0) {
    results.push({
      id: 'kit-version', level: 'warn',
      message: ctx.t(`このリポジトリは spec-relay ${config.kit} で導入されていて、このキット（${ctx.kitVersion}）より新しい版です。ほかの人がキットを更新しています。`, `spec-relay ${config.kit} set up this repository, newer than this kit (${ctx.kitVersion}); someone else updated the kit.`),
      fix: ctx.t('キットを更新してください（プラグインの更新）。古いキットのまま導入スクリプトを実行しないでください。', 'Update the kit (update the plugin). Do not run setup with the older kit.'),
    });
  }
  // tests/bdd/support.mjs records what the kit's commands read: an older copy
  // leaves out what this kit's gaps and compare need.
  const support = ctx.readFile?.(path.join(ctx.target, 'tests', 'bdd', 'support.mjs'));
  const kitSupport = ctx.readFile?.(path.join(KIT_ROOT, 'templates', 'bdd', 'support.mjs'));
  if (support && kitSupport && support.replace(/\r\n/g, '\n') !== kitSupport.replace(/\r\n/g, '\n')) {
    results.push({
      id: 'bdd-support', level: 'warn',
      message: ctx.t('tests/bdd/support.mjs が、このキットの版のものと違います。', 'tests/bdd/support.mjs differs from the one of this kit version.'),
      fix: ctx.t(`差分を見てから、キットの templates/bdd/support.mjs で置き換えてください。テストが変わるので、どの機能も元のシステムで実行し直します（docs/UPGRADING.md）。`, 'Look at the difference, then replace it with the kit\'s templates/bdd/support.mjs. The tests change, so every feature runs on the old system again (docs/UPGRADING.md).'),
    });
  }
  // Windows PowerShell 5.1 reads a script without a BOM in the ANSI code page: Japanese in it breaks the quotes.
  const scripts = path.join(ctx.target, 'migration', 'scripts');
  const noBom = (ctx.listFiles?.(scripts) ?? []).filter((rel) => /\.ps1$/i.test(rel)).filter((rel) => {
    const text = ctx.readFile?.(path.join(scripts, rel)) ?? '';
    // biome-ignore lint/suspicious/noControlCharactersInRegex: any character outside ASCII.
    return !text.startsWith('\uFEFF') && /[^\u0000-\u007f]/.test(text);
  }).map((rel) => `migration/scripts/${rel.replace(/\\/g, '/')}`);
  if (noBom.length) {
    results.push({
      id: 'script-bom', level: 'warn',
      message: ctx.t(`日本語を含む PowerShell のスクリプトに BOM がありません（${noBom.join('、')}）。Windows PowerShell 5.1 では文字化けし、動かないことがあります。`, `PowerShell scripts with Japanese and no BOM (${noBom.join(', ')}): Windows PowerShell 5.1 garbles them, and they may not run.`),
      fix: ctx.t('「BOM 付き UTF-8」で保存し直してください。', 'Save them again as UTF-8 with BOM.'),
    });
  }
  // A mail folder in tests/bdd/stubs.json is filled by sendmail.cjs for PHP;
  // a repository set up before 0.92.0 has no copy until init runs again.
  let stubs = null;
  try { stubs = JSON.parse(ctx.readFile?.(path.join(ctx.target, 'tests', 'bdd', 'stubs.json')) ?? 'null'); } catch { stubs = null; }
  const mailFolder = stubs && typeof stubs === 'object' && Object.values(stubs).some((d) => d && d.kind === 'mail' && d.folder);
  if (mailFolder && !ctx.exists(path.join(ctx.target, 'tests', 'bdd', 'sendmail.cjs'))) {
    results.push({
      id: 'bdd-sendmail', level: 'warn',
      message: ctx.t('tests/bdd/stubs.json にメールのフォルダーがありますが、tests/bdd/sendmail.cjs がありません。', 'tests/bdd/stubs.json has a mail folder, but tests/bdd/sendmail.cjs is missing.'),
      fix: ctx.t('`node <キット>/scripts/bdd.mjs init` で足してください（今のファイルは変えません）。PHP の sendmail_path がこれを使います。', 'Run `node <kit>/scripts/bdd.mjs init` to add it (it leaves the files there as they are); PHP\'s sendmail_path uses it.'),
    });
  }
  const sourceRoot = String(config.sourceRoot || '.');
  if (!ctx.isDir(path.resolve(ctx.target, sourceRoot))) {
    results.push({
      id: 'source-root', level: 'fail',
      message: ctx.t(`migration/kit.json の元コードのフォルダー「${sourceRoot}」がありません。`, `the source root "${sourceRoot}" in migration/kit.json does not exist.`),
      fix: ctx.t('フォルダーの名前を変えたり移したりした場合は、導入スクリプトを `--source-root <今のフォルダー>` を付けてもう一度実行してください。', 'If the folder was renamed or moved, run setup again with `--source-root <the folder now>`.'),
    });
  }
  const tool = toolchainFor(String(config.targetLanguage || ''));
  if (tool) results.push(checkToolchain(ctx, tool));
  const efforts = checkEfforts(ctx);
  if (efforts) results.push(efforts);
  results.push(checkTrialRecord(ctx));
  return results;
}

function checkToolchain(ctx, tool) {
  const found = [];
  for (const [name, args, npmScript] of tool.commands) {
    const r = ctx.exec(name, args, { cwd: ctx.target, npmScript });
    if (r.found && r.status === 0) {
      const first = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/)[0];
      found.push(first.toLowerCase().startsWith(name) ? first : `${name} ${first}`);
      if (!tool.all) break;
    } else if (tool.all) {
      found.length = 0;
      break;
    }
  }
  if (found.length) return { id: 'toolchain', level: 'ok', message: found.join('; ') };
  return {
    id: 'toolchain', level: 'warn',
    message: ctx.t(`移行先の言語に使う ${tool.name} が見つかりません。工程 6（新しいシステムを作る）のビルドとテストで必要になります。`, `${tool.name} for the target language was not found; step 6 (building the new system) needs it to build and test.`),
    fix: ctx.t(`実装を始める前に入れてください（例: \`${tool.install}\`。版は移行先の設計 migration/design.md の「規約」に合わせます）。入れたら新しいターミナルを開きます。`, `Install it before implementation starts (for example \`${tool.install}\`; match the version in 規約 of migration/design.md), then open a new terminal.`),
  };
}

// The trial proves, once per client and machine, that the four subagents start
// with the model and effort of their role in the call and may write files. A host
// may run a model it cannot honor on the session's instead, without an error:
// the orchestrator compares the model each trial subagent ran on
// (skills/spec-relay/references/setup.md, item 5).
// Changed since -> run it again.
export function trialRun(ctx) {
  const runs = readJson(ctx.readFile(path.join(ctx.target, TRIAL_RECORD)))?.runs || {};
  const mine = Object.keys(runs).filter((key) => key.split('/')[0] === ctx.machine).map((key) => runs[key]);
  if (ctx.client) return mine.find((run) => run.client === ctx.client) || (mine.length ? { otherClient: mine[0].client } : null);
  return mine[0] || null;
}

// Efforts Copilot knows (config.mjs EFFORTS). setup.mjs refuses others; this
// catches a hand-edited kit.json before the value goes to every call.
const EFFORT_NAMES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'session'];

export function checkEfforts(ctx) {
  const { efforts } = configModels(ctx);
  const odd = ROLES.filter((r) => EFFORT_NAMES.indexOf(efforts[r]) < 0);
  if (!odd.length) return null;
  return {
    id: 'efforts', level: 'warn',
    message: ctx.t(`migration/kit.json の effort に Copilot が知らない値があります（${odd.map((r) => `${r}: ${efforts[r]}`).join(', ')}）。`, `migration/kit.json has an effort Copilot does not know (${odd.map((r) => `${r}: ${efforts[r]}`).join(', ')}).`),
    fix: ctx.t(`導入スクリプトを \`--${odd[0]}-effort high\`（または ${EFFORT_NAMES.join('・')}）を付けて実行し直してください。`, `Run setup again with \`--${odd[0]}-effort high\` (or one of ${EFFORT_NAMES.join(', ')}).`),
  };
}

function checkTrialRecord(ctx) {
  const record = trialRun(ctx);
  const { models, efforts } = configModels(ctx);
  const again = (why) => ({
    id: 'trial', level: 'warn',
    message: why,
    fix: ctx.t(`オーケストレーターがサブエージェントの試運転（${ROLES.length}つの小さな作業）を1回行います。各サブエージェントがファイルを1つ書くので、許可の確認が出たら許可してください。`, `The orchestrator runs the subagent trial once (${ROLES.length} tiny tasks). Each subagent writes one file: allow it when asked.`),
  });
  if (trialLeftovers(ctx).length) return again(ctx.t('終わっていない試運転のファイルが残っています。', 'an unfinished trial left its files.'));
  if (record?.otherClient) return again(ctx.t(`この PC では別のアプリ（${record.otherClient}）でしか試運転していません。`, `on this machine the trial ran only in another client (${record.otherClient}).`));
  if (!record) return again(ctx.t('この PC ではサブエージェントの試運転をまだしていません。', 'the subagent trial has not run on this machine yet.'));
  const saved = record.models && typeof record.models === 'object' ? record.models : {};
  const fresh = ROLES.filter((r) => !(r in saved));
  if (fresh.length) return again(ctx.t(`新しいサブエージェント（${fresh.join(', ')}）をまだ試運転していません。`, `the new subagent role (${fresh.join(', ')}) has not run the trial yet.`));
  // A record made before 0.98.0 has no efforts: they were not chosen then (session).
  const changed = ROLES.filter((r) => saved[r] !== models[r] || (record.efforts?.[r] || 'session') !== efforts[r]);
  if (changed.length) return again(ctx.t(`試運転のあとでモデルか effort の設定が変わりました（${changed.join(', ')}）。`, `the model or effort settings changed since the trial (${changed.join(', ')}).`));
  return { id: 'trial', level: 'ok', message: ctx.t(`サブエージェントの試運転は済んでいます（${record.date}、${record.client || 'アプリ不明'}）。`, `the subagent trial passed (${record.date}, ${record.client || 'client unknown'}).`) };
}

export function checkClient(ctx) {
  let client = ctx.client;
  const vscodeVersion = envValue(ctx.env, 'TERM_PROGRAM').toLowerCase() === 'vscode' ? envValue(ctx.env, 'TERM_PROGRAM_VERSION') : '';
  if (!client && vscodeVersion) client = 'vscode';
  if (!client) {
    return { id: 'client', level: 'info', message: ctx.t('Copilot のアプリを指定していないので、アプリの版は確かめていません。', 'no client given, so the Copilot client version is not checked.'), fix: ctx.t('`--client cli`、`--client vscode`、`--client app` のどれかを付けると確かめます。', 'Pass `--client cli`, `--client vscode` or `--client app` to check it.') };
  }
  if (client === 'cli') {
    const r = ctx.exec('copilot', ['--version'], { cwd: ctx.target, npmScript: '@github/copilot/npm-loader.js' });
    const v = r.found && r.status === 0 ? parseVersion(r.stdout) : null;
    if (!v) {
      return { id: 'client', level: 'info', message: ctx.t('copilot コマンドの版を読めませんでした。', 'could not read the copilot command\'s version.'), fix: ctx.t(`\`copilot --version\` が ${CLIENT_MIN.cli} 以上か確かめてください。古ければ \`copilot update\` で更新します。`, `Check that \`copilot --version\` is ${CLIENT_MIN.cli} or later; update with \`copilot update\`.`) };
    }
    if (compareVersions(v, CLIENT_MIN.cli) >= 0) return { id: 'client', level: 'ok', message: `Copilot CLI ${showVersion(v)}` };
    return {
      id: 'client', level: 'warn',
      message: ctx.t(`Copilot CLI ${showVersion(v)} は古い版です。並列のサブエージェントと許可の確認の修正が ${CLIENT_MIN.cli} までに入っています。`, `Copilot CLI ${showVersion(v)} is older than ${CLIENT_MIN.cli}, which has fixes for parallel subagents and their permission prompts.`),
      fix: ctx.t('`copilot update` で更新してください（npm で入れた場合は `npm install -g @github/copilot`、winget なら `winget upgrade GitHub.Copilot`）。', 'Update with `copilot update` (npm: `npm install -g @github/copilot`; winget: `winget upgrade GitHub.Copilot`).'),
    };
  }
  if (client === 'vscode') {
    const v = parseVersion(vscodeVersion);
    if (!v) return { id: 'client', level: 'info', message: ctx.t('VS Code の版を読めませんでした。', 'could not read the VS Code version.'), fix: ctx.t(`ヘルプ → バージョン情報で ${CLIENT_MIN.vscode} 以上か、チャットが Copilot ハーネスで動いているかを確かめてください。`, `Check Help > About for ${CLIENT_MIN.vscode} or later, and that chat runs on the Copilot harness.`) };
    if (compareVersions(v, CLIENT_MIN.vscode) >= 0) return { id: 'client', level: 'ok', message: `VS Code ${showVersion(v)}` };
    return {
      id: 'client', level: 'warn',
      message: ctx.t(`VS Code ${showVersion(v)} は古い版です。キットは ${CLIENT_MIN.vscode} から既定になった Copilot ハーネスを前提にしています。`, `VS Code ${showVersion(v)} is older than ${CLIENT_MIN.vscode}, where the Copilot harness the kit expects became the default.`),
      fix: ctx.t('ヘルプ → 更新の確認 で更新し、チャットを Copilot ハーネスで使ってください。', 'Update with Help > Check for Updates and use chat on the Copilot harness.'),
    };
  }
  return { id: 'client', level: 'info', message: ctx.t('Copilot app の版はスクリプトから確かめられません。', 'the Copilot app\'s version cannot be checked from a script.'), fix: ctx.t('アプリを最新にしておいてください。サブエージェントが使えるかは試運転で確かめます。', 'Keep the app up to date; the subagent trial checks that subagents work.') };
}

function readJson(text) {
  if (text === null || text === undefined) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// The model and the reasoning effort of each role in kit.json ("session" where it names none).
export function configModels(ctx) {
  const pick = (saved, role, fallback) => {
    const value = saved && typeof saved === 'object' && typeof saved[role] === 'string' ? saved[role].trim() : '';
    return !value ? fallback : value.toLowerCase() === 'session' ? 'session' : value;
  };
  const models = {};
  const efforts = {};
  for (const role of ROLES) {
    models[role] = pick(ctx.config?.models, role, 'session');
    efforts[role] = pick(ctx.config?.efforts, role, DEFAULT_EFFORT[role] || 'session').toLowerCase();
  }
  return { models, efforts };
}

export function runChecks(ctx) {
  const target = checkTarget(ctx);
  // Without the folder, the checks that run commands in it would only add confusing errors.
  if (!ctx.isDir(ctx.target)) return [checkNode(ctx), checkKit(ctx), ...target];
  return [checkNode(ctx), checkKit(ctx), checkTools(ctx), checkAnalysis(ctx), checkPowershell(ctx), checkClient(ctx)]
    .concat(checkGit(ctx), target, checkSetup(ctx))
    .filter(Boolean);
}

// --- the subagent trial ----------------------------------------------------

// The analyst, the checker and the reviewer write in the work folder, the
// implementer in the target root, where it writes during a port: the trial meets
// the same permission prompts (and VS Code auto-approve patterns) as the real work.
// Each task goes with the role's model and effort, so that the trial runs as the
// work will.
export function trialTasks(ctx) {
  const { models, efforts } = configModels(ctx);
  const targetRoot = String((ctx.config?.targetRoot) || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/^\.$/, '');
  return ROLES.map((role) => {
    const file = role === 'implementer' && targetRoot ? `${targetRoot}/${TRIAL_FILE}` : `${TRIAL_DIR}/${role}.md`;
    const line = `spec-relay trial: ${role}`;
    // The implementer also runs a command: a port runs builds and tests, and shell commands have their own permission prompt.
    const task = role === 'implementer'
      ? `spec-relay environment trial. Run the command \`node --version\`, then create the file ${file} with two lines: first the text between the quotes, "${line}", then the command's output. Do not read, create or change anything else. Reply with one word: done.`
      : `spec-relay environment trial. Create the file ${file} whose only line is the text between the quotes: "${line}". Do not read, create or change anything else. Reply with one word: done.`;
    return { role, agent: `spec-relay-${role}`, model: models[role], effort: efforts[role], file, line, task };
  });
}

// A line of a trial file without the wrapping a model may add: a heading or
// list mark, quotes or backticks, a closing period. The trial proves that the
// subagent started and could write there, not how exactly it copies text.
export function trialLine(line) {
  let l = String(line).trim().replace(/^(?:#+|[-*>]|\d+\.)\s+/, '').trim();
  for (let before; before !== l;) {
    before = l;
    l = l.replace(/[.。]$/, '').trim();
    const m = /^(["'`「“])(.*)(["'`」”])$/.exec(l);
    if (m) l = m[2].trim();
  }
  return l;
}

export function checkTrial(ctx) {
  const results = trialTasks(ctx).map((task) => {
    const text = ctx.readFile(path.join(ctx.target, task.file));
    const lines = text === null ? [] : ctx.normalizeText(text).split('\n').map(trialLine);
    const ran = task.role !== 'implementer' || lines.some((l) => /^(?:node(?:\.js)?:?\s*)?v\d+\.\d+\.\d+$/i.test(l));
    if (lines.includes(task.line) && ran) {
      return { id: `trial-${task.role}`, level: 'ok', message: ctx.t(`${task.agent} が起動し、ファイルを書けました（モデル: ${task.model}、effort: ${task.effort}）。`, `${task.agent} started and wrote its file (model: ${task.model}, effort: ${task.effort}).`) };
    }
    const why = text === null ? ctx.t('ファイルがありません', 'no file')
      : !lines.includes(task.line) ? ctx.t('中身が違います（UTF-8 で書かれていないか、別の内容）', 'unexpected content (not UTF-8, or other text)')
        : ctx.t('`node --version` の結果がありません（コマンドの実行が許可されなかった可能性があります）', 'no `node --version` output (running the command may have been declined)');
    return {
      id: `trial-${task.role}`, level: 'fail',
      message: ctx.t(`${task.agent} の試運転が通りませんでした（${why}: ${task.file}）。`, `the trial of ${task.agent} failed (${why}: ${task.file}).`),
      fix: ctx.t(
        `その呼び出しの返事を確かめてください。(1) エージェントが見つからない: キットのプラグインが入っているか、VS Code では Copilot ハーネスで使っているか。Copilot CLI では \`/subagents\` でサブエージェントが無効になっていないか。(2) モデルか effort のエラー: 導入スクリプトを \`--${task.role}-model session\`（または契約で使えるモデル名）や \`--${task.role}-effort session\` を付けてもう一度実行する。(3) 許可を断った: ファイル編集（実装担当はコマンドの実行も）を許可して試運転をやり直す。直したらもう一度試運転します。`,
        `Read that call's reply. (1) Agent not found: is the kit plugin installed, and in VS Code is chat on the Copilot harness? In Copilot CLI, are subagents turned on in \`/subagents\`? (2) A model or effort error: run setup again with \`--${task.role}-model session\` (or a model your plan offers) or \`--${task.role}-effort session\`. (3) A permission was declined: allow file edits (and, for the implementer, running commands) and run the trial again. Then run the trial again.`),
    };
  });
  return results;
}

// What a trial may have left: its folder and the implementer's file.
function trialLeftovers(ctx) {
  return [TRIAL_DIR, ...trialTasks(ctx).filter((t) => !t.file.startsWith(`${TRIAL_DIR}/`)).map((t) => t.file)]
    .filter((rel) => ctx.exists(path.join(ctx.target, rel)));
}

const CREATED = `${TRIAL_DIR}/created.json`;

// Before a trial: removes an earlier trial's files and notes the folders the
// implementer's file will create, so that cleaning up removes only those.
function startTrial(ctx) {
  cleanTrial(ctx);
  const created = [];
  for (const task of trialTasks(ctx).filter((t) => !t.file.startsWith(`${TRIAL_DIR}/`))) {
    let dir = path.dirname(task.file);
    while (dir && dir !== '.' && !ctx.exists(path.join(ctx.target, dir))) { created.push(dir); dir = path.dirname(dir); }
  }
  fs.mkdirSync(path.join(ctx.target, TRIAL_DIR), { recursive: true });
  fs.writeFileSync(path.join(ctx.target, CREATED), `${JSON.stringify(created)}\n`);
}

// Removes what a trial wrote, and only the folders it created (deepest first).
// A file a scanner or a sync client still holds is retried, and a failure only warns.
function cleanTrial(ctx) {
  const created = readJson(ctx.readFile(path.join(ctx.target, CREATED))) || [];
  const retry = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
  try {
    for (const task of trialTasks(ctx).filter((t) => !t.file.startsWith(`${TRIAL_DIR}/`))) fs.rmSync(path.join(ctx.target, task.file), retry);
    fs.rmSync(path.join(ctx.target, TRIAL_DIR), retry);
    for (const dir of created.slice().sort((a, b) => b.length - a.length)) {
      try { fs.rmdirSync(path.join(ctx.target, dir)); } catch { /* not empty: the person's files */ }
    }
    return null;
  } catch (error) {
    return error.code || error.message;
  }
}

function saveTrial(ctx) {
  const file = path.join(ctx.target, TRIAL_RECORD);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // setup lists .local/ in migration/.gitignore; this covers a repository set up by hand.
  const ignore = path.join(path.dirname(file), '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# spec-relay: results that belong to one machine; never committed.\n*\n');
  const saved = readJson(ctx.readFile(file)) || {};
  const runs = saved.runs || {};
  runs[`${ctx.machine}/${ctx.client || 'unknown'}`] = { date: new Date().toISOString().slice(0, 10), kit: ctx.kitVersion, client: ctx.client || null, ...configModels(ctx) };
  fs.writeFileSync(file, `${JSON.stringify({ runs }, null, 2)}\n`);
}

// --- running it --------------------------------------------------------------

class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { target: process.cwd(), json: false, mode: 'check' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--trial') opts.mode = 'trial';
    else if (arg === '--trial-check') opts.mode = 'trial-check';
    else if (arg === '--help' || arg === '-h') opts.mode = 'help';
    else if (arg === '--target' || arg === '--client' || arg === '--lang') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      opts[arg.slice(2)] = value;
    } else throw new UsageError(`unknown option: ${arg}`);
  }
  if (opts.client !== undefined) {
    opts.client = opts.client.toLowerCase();
    if (!CLIENTS.includes(opts.client)) throw new UsageError('--client must be cli, vscode or app');
  }
  if (opts.lang !== undefined && !['ja', 'en'].includes(opts.lang)) throw new UsageError('--lang must be ja or en');
  opts.target = path.resolve(opts.target);
  return opts;
}

const USAGE = `Usage: node scripts/doctor.mjs [--target DIR] [--client cli|vscode|app] [--json] [--lang ja|en]
       node scripts/doctor.mjs --trial [--target DIR]
       node scripts/doctor.mjs --trial-check [--target DIR] [--client cli|vscode|app] [--json] [--lang ja|en]

  Checks that this machine and the repository have what spec-relay needs, and
  says what to do about anything missing. Exit 0: nothing blocks; 1: fix the
  FAIL lines first; 2: bad usage. --trial prints the subagent trial tasks and
  --trial-check checks what they wrote (after setup).`;

// The person's language: --lang, else the artifact language of an existing
// setup, else the system locale.
function pickLanguage(opts, readFile) {
  if (opts.lang) return opts.lang;
  const config = readJson(readFile(path.join(opts.target, 'migration/kit.json')));
  if (config && (config.language === 'ja' || config.language === 'en')) return config.language;
  let locale = '';
  try { locale = Intl.DateTimeFormat().resolvedOptions().locale || ''; } catch { /* no Intl */ }
  if (!locale) locale = envValue(process.env, 'LANG');
  return /^ja/i.test(locale) ? 'ja' : 'en';
}

const ascii = (json) => json.replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

function readFileOrNull(file) {
  try {
    if (!fs.statSync(file).isFile()) return null;
    const buffer = fs.readFileSync(file);
    if ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff)) return '';
    return buffer.toString('utf8');
  } catch { return null; }
}

// The real machine. Tests replace any of these.
async function machineContext(opts, overrides = {}) {
  const launcher = await import(pathToFileURL(path.join(KIT_ROOT, 'scripts/command.mjs')).href);
  const settings = await import(pathToFileURL(path.join(KIT_ROOT, 'scripts/config.mjs')).href);
  const platform = process.platform;
  const env = process.env;
  const pathDirs = () => envValue(env, 'PATH').split(path.delimiter).map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => d && path.isAbsolute(d));
  const ctx = {
    target: opts.target, client: opts.client, platform, env,
    nodeVersion: process.version,
    kitRoot: KIT_ROOT,
    kitVersion: readJson(readFileOrNull(path.join(KIT_ROOT, 'package.json')))?.version || '?',
    config: settings.readConfig(opts.target),
    configProblem: settings.configProblem(opts.target),
    normalizeText: (text) => String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'),
    machine: machineId(),
    exists: (file) => fs.existsSync(file),
    isDir: (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } },
    readFile: readFileOrNull,
    listFiles: (dir) => listFiles(dir),
    samePath: (a, b) => {
      const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
      const fold = (p) => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);
      return fold(path.resolve(real(a))) === fold(path.resolve(real(b)));
    },
    tryWrite: (dir) => {
      const file = path.join(dir, `.spec-relay-doctor-${process.pid}.tmp`);
      try { fs.writeFileSync(file, 'spec-relay doctor write test\n'); } catch (error) { return error.code || error.message; }
      // Only the write is the test; a scanner may hold the new file for a moment.
      try { fs.rmSync(file, { force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left behind; harmless */ }
      return null;
    },
    home: os.homedir(),
    findInPath: (name) => pathDirs().map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) || null,
    executionPolicy: () => {
      // A child of PowerShell 7 inherits its PSModulePath, on which Windows PowerShell 5.1 cannot load its modules.
      const clean = Object.assign({}, env);
      for (const key of Object.keys(clean)) if (key.toUpperCase() === 'PSMODULEPATH') delete clean[key];
      const shells = [
        ['PowerShell 7', launcher.findCommand('pwsh', {})],
        ['Windows PowerShell', { command: path.join(envValue(env, 'SystemRoot') || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), prefixArgs: [] }],
      ];
      const found = [];
      for (const [shell, launch] of shells) {
        if (!launch || launch.batch) continue;
        const r = launcher.runCommand(launch, ['-NoProfile', '-NonInteractive', '-Command', 'Get-ExecutionPolicy'], { timeout: 15000, env: clean });
        if (r.status === 0 && (r.stdout || '').trim()) found.push({ shell, policy: r.stdout.trim() });
      }
      return found;
    },
    exec: (name, args, { cwd, npmScript } = {}) => {
      const launch = launcher.findCommand(name, { npmScript });
      const r = launcher.runCommand(launch, args, { cwd, timeout: 20000, maxBuffer: 64 * 1024 * 1024 });
      // 9009: the Microsoft Store's "python" alias when Python is not installed.
      const found = !r.notFound && !(r.error && r.error.code === 'ENOENT') && r.status !== 9009;
      // A timeout or a full buffer is "could not tell", never a result.
      return { found, status: r.error ? null : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    },
    // Files under tests/bdd/node_modules that git tracks (a commit that included them).
    // null when git cannot answer (missing, not a repository, dubious
    // ownership): that is "unknown", never "nothing tracked".
    trackedModules: (root, folder = 'tests/bdd/node_modules') => {
      const r = launcher.runCommand(launcher.findCommand('git', {}), ['ls-files', '--', folder], { cwd: root, timeout: 20000 });
      if (r.notFound || /not a git repository/i.test(r.stderr ?? '')) return fs.existsSync(path.join(root, '.git')) ? null : [];
      return r.status === 0 ? String(r.stdout || '').split(/\r?\n/).filter(Boolean) : null;
    },
  };
  Object.assign(ctx, overrides);
  ctx.lang = ctx.lang || pickLanguage(opts, ctx.readFile);
  if (ctx.setUp === undefined) ctx.setUp = Boolean(ctx.config);
  ctx.t = (ja, en) => (ctx.lang === 'ja' ? ja : en);
  return ctx;
}

// A short, anonymous id of this machine and user for the trial record.
function machineId() {
  let user = '';
  try { user = os.userInfo().username; } catch { /* no user database */ }
  return crypto.createHash('sha256').update(`${os.hostname()}\n${user}`).digest('hex').slice(0, 12);
}

function listFiles(dir, base = dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full)];
  });
}

const LABEL = { ok: 'OK  ', info: 'INFO', warn: 'WARN', fail: 'FAIL' };

export function report(checks, ctx, title) {
  const lines = [title, ''];
  for (const c of checks) {
    lines.push(`${LABEL[c.level]}  ${c.message}`);
    if (c.fix && c.level !== 'ok') lines.push(`      -> ${c.fix}`);
  }
  const fails = checks.filter((c) => c.level === 'fail').length;
  const warns = checks.filter((c) => c.level === 'warn').length;
  lines.push('');
  if (fails) lines.push(ctx.t(`止まります: FAIL の ${fails} 件を直してから、もう一度実行してください。`, `Stopped: fix the ${fails} FAIL line(s), then run this again.`));
  else if (warns) lines.push(ctx.t(`始められます。WARN の ${warns} 件は、移行の途中で問題になる可能性があります。`, `Ready to start. The ${warns} WARN line(s) may cause trouble later in the migration.`));
  else lines.push(ctx.t('始められます。', 'Ready to start.'));
  return lines.join('\n');
}

function print(checks, ctx, opts, extra = {}) {
  const ok = !checks.some((c) => c.level === 'fail');
  if (opts.json) {
    console.log(ascii(JSON.stringify(Object.assign({ ok, kit: ctx.kitVersion, target: ctx.target, client: ctx.client || null, language: ctx.lang, checks }, extra), null, 2)));
  } else {
    console.log(report(checks, ctx, `spec-relay doctor ${ctx.kitVersion}  ${ctx.target}`));
  }
  return ok ? 0 : 1;
}

export async function main(argv, overrides = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`doctor: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (opts.mode === 'help') { console.log(USAGE); return 0; }
  // Before loading modules that need a current Node.js.
  const early = { nodeVersion: overrides.nodeVersion || process.version, lang: opts.lang || pickLanguage(opts, readFileOrNull) };
  early.t = (ja, en) => (early.lang === 'ja' ? ja : en);
  const node = checkNode(early);
  if (node.level === 'fail') {
    if (opts.json) console.log(ascii(JSON.stringify({ ok: false, target: opts.target, language: early.lang, checks: [node] }, null, 2)));
    else console.log(`${LABEL.fail}  ${node.message}\n      -> ${node.fix}`);
    return 1;
  }
  const ctx = await machineContext(opts, overrides);
  if (opts.mode === 'trial' || opts.mode === 'trial-check') {
    if (!ctx.setUp) {
      console.error(ctx.t('doctor: まだ導入していません。試運転は導入のあとに行います。', 'doctor: spec-relay is not set up here yet; run the trial after setup.'));
      return 1;
    }
    if (opts.mode === 'trial') {
      startTrial(ctx);
      const tasks = trialTasks(ctx);
      console.log(ascii(JSON.stringify({ folder: TRIAL_DIR, wave: tasks.length, tasks }, null, 2)));
      return 0;
    }
    // Run twice (after a compaction, say): a passed trial whose files are gone still counts.
    if (!trialLeftovers(ctx).length) {
      const done = checkTrialRecord(ctx);
      if (done.level === 'ok') return print([done], ctx, opts);
    }
    const checks = checkTrial(ctx);
    if (!checks.some((c) => c.level === 'fail')) saveTrial(ctx);
    // Cleaned up either way: a failed trial is started again with --trial.
    const left = cleanTrial(ctx);
    if (left) checks.push({ id: 'trial-cleanup', level: 'warn', message: ctx.t(`試運転のファイルを消せませんでした（${left}）。`, `could not remove the trial files (${left}).`), fix: ctx.t(`${TRIAL_DIR}/ と移行先のフォルダーの ${TRIAL_FILE} を消してください。`, `Delete ${TRIAL_DIR}/ and ${TRIAL_FILE} in the target root.`) });
    return print(checks, ctx, opts);
  }
  return print(runChecks(ctx), ctx, opts);
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(`doctor: ${error?.message ? error.message : error}`);
    process.exitCode = 2;
  });
}
