// The commands a run starts (the new system with --start; support.mjs runs
// --reset): stopping them with everything they started, Ctrl+C, and the one-
// command rule. On Windows they run in `powershell.exe -NoProfile
// -NonInteractive -ExecutionPolicy Bypass -Command <windowsScript>`; the Bypass
// applies to that one process only, so `npm start` works where the execution
// policy blocks npm.ps1, and changes no setting.
import { spawnSync } from 'node:child_process';

// Stops a command and everything it started: a test runner's own children
// (dotnet, java, node) would otherwise keep running and hold files open.
export function killTree(child, platform) {
  if (platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } }
}

const running = new Set();

// The PowerShell script that runs a command and exits with its status. The
// command ends its own line, so a trailing # comment cannot hide the status.
export const windowsScript = (command) => `[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::InputEncoding = [Text.Encoding]::UTF8; ${command}\n$ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }`;

// Adds a process another script started (a server under test) to the ones
// Ctrl+C stops; returns the function that forgets it again.
export function track(child) {
  running.add(child);
  return () => { running.delete(child); };
}

// Ctrl+C stops the command that is running too (on POSIX the command runs in
// its own process group, which the terminal does not signal).
export function stopAllOnSignal() {
  const stop = (signal) => {
    for (const child of running) killTree(child, process.platform);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

// Why a command line would hide a failure, or null. Windows PowerShell reports
// only the last statement of `a; b`, and a pipe only its last part, so the
// commands the kit runs (--start, --reset) must be one command each.
export function chainProblem(command, platform = process.platform) {
  const refuse = (what) => `"${command}" ${what}; a failure before the last part would not fail the run, so write one command (a script or a build tool task can run several steps)`;
  if (/^\s*(?:cmd(?:\.exe)?\s+\/[ck]|(?:ba|z)?sh\s+-c|pwsh(?:\.exe)?\b|powershell(?:\.exe)?\b)/i.test(command)) return refuse('starts another shell');
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null;
      else if ((c === '`' || c === '\\') && quote === '"') i += 1;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    // PowerShell escapes with a backtick, sh with a backslash.
    if (c === '`' || (c === '\\' && /[;&|]/.test(command[i + 1] ?? ''))) { i += 1; continue; }
    // A comment ends the command line.
    if (c === '#' && (i === 0 || /\s/.test(command[i - 1]))) break;
    if (c === ';' || c === '|') return refuse(`chains commands (${command[i + 1] === c ? c + c : c})`);
    // PowerShell, which runs the command on Windows, has no input redirection.
    if (c === '<' && command[i + 1] !== '#' && platform === 'win32') return `"${command}" reads a file with <, which PowerShell (it runs the command on Windows) does not have; put the steps in a .ps1 script, run as \`& ./migration/scripts/reset-old.ps1\`, where the client reads the SQL file itself (psql -f, sqlcmd -i, Start-Process -RedirectStandardInput for mysql)`;
    if (c === '&') {
      if (command[i + 1] === '&') return refuse('chains commands (&&)');
      // A redirection (2>&1, >&2, &>file) is part of the one command.
      if (command[i - 1] === '>' || command[i + 1] === '>') continue;
      // `& "tool.exe" args` (PowerShell's call operator) is one command; a later & runs the part before it in the background.
      if (command.slice(0, i).trim() !== '') return refuse('runs a part in the background (&)');
    }
  }
  return null;
}
