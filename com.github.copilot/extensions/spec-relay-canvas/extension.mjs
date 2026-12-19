// spec-relay canvas: the questions for the person (hearing.md, design.md,
// questions.md / questions.json) and the progress, next to the chat. The person answers the
// questions there; the answers reach the chat as one "[canvas]" message, and the
// orchestrator writes them into their files. Neither the canvas nor its actions write a file.
//
// The only file that touches the Copilot SDK (the canvas API is experimental and
// may change). Everything else is in the kit's scripts/canvas.mjs, which runs and
// is tested without Copilot.
import path from 'node:path';

// The SDK was renamed (@github/copilot-sdk -> @microsoft/copilot-sdk, SDK 2); the host provides one of them.
// Only a missing new name falls back; any other error of the new SDK is shown as it is.
const sdk = await import('@microsoft/copilot-sdk/extension').catch((error) => {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !String(error.message).includes('@microsoft/copilot-sdk')) throw error;
  return import('@github/copilot-sdk/extension').catch((old) => { throw new AggregateError([error, old], 'spec-relay canvas: neither @microsoft/copilot-sdk nor @github/copilot-sdk is available from this Copilot'); });
});
const { joinSession, createCanvas, CanvasError } = sdk;
const { startServer, state, VIEWS } = await import(new URL('../../../scripts/canvas.mjs', import.meta.url));
const { findRoot } = await import(new URL('../../../scripts/config.mjs', import.meta.url));

// One server per repository, shared by the canvases open on it: root key -> { root, starting, instances }.
const servers = new Map();
// Canvas instance -> root key.
const instances = new Map();

// The repository set up with spec-relay at or above the session's folder (a session may start in a subfolder).
const rootOf = (ctx) => { const wd = path.resolve(ctx?.workingDirectory || ctx?.session?.workingDirectory || process.cwd()); return findRoot(wd) ?? wd; };
// Windows paths differ only in case for the same folder.
const keyOf = (root) => (process.platform === 'win32' ? root.toLowerCase() : root);

function serverFor(root, session) {
  const key = keyOf(root);
  let entry = servers.get(key);
  if (!entry) {
    entry = {
      root,
      instances: new Set(),
      // Answers sent from the canvas go to the chat, queued after the current turn.
      starting: startServer({ root, ask: async ({ prompt, displayPrompt }) => { await entry.session.send({ prompt, displayPrompt, mode: 'enqueue' }); } }),
    };
    servers.set(key, entry);
    entry.starting.catch(() => { if (servers.get(key) === entry) servers.delete(key); });
  }
  entry.session = session;
  return entry;
}

async function release(key, instanceId) {
  const entry = servers.get(key);
  if (!entry) return;
  entry.instances.delete(instanceId);
  if (entry.instances.size > 0) return;
  servers.delete(key);
  try { await (await entry.starting).close(); } catch { /* already gone */ }
}

async function serverOf(ctx) {
  const key = instances.get(ctx.instanceId) ?? keyOf(rootOf(ctx));
  const entry = servers.get(key);
  if (!entry || entry.instances.size === 0) throw new CanvasError('not_open', 'Open the spec-relay canvas first (open_canvas with canvasId "spec-relay").');
  return entry.starting;
}

const show = (view) => async (ctx) => { (await serverOf(ctx)).go(view); return { ok: true, shown: view }; };

await joinSession({
  canvases: [
    createCanvas({
      id: 'spec-relay',
      displayName: 'spec-relay の質問と進み具合',
      description: 'Shows the spec-relay questions for the person (Q: migration/survey/hearing.md, D: migration/design.md 設計の質問, R: migration/questions.md 進行中の質問 or migration/questions.json when migrated; each with evidence and recommendation) and the migration progress next to the chat. This is where the person answers them, many at once, instead of one question tool call each. The answers arrive in the chat as one message starting with "[canvas]", in the person\'s words; write each into its file as an answer typed in the chat. It writes no file and cannot approve anything.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { view: { type: 'string', enum: VIEWS, description: 'questions (default) or progress.' } } },
      actions: [
        {
          name: 'get_questions',
          description: 'The questions (Q, D and R) as the canvas shows them (open ones have no answer yet), plus any problems reading questions.json.',
          handler: (ctx) => { const s = state(servers.get(instances.get(ctx.instanceId))?.root ?? rootOf(ctx)); return { questions: s.questions, next: s.next, problems: s.questionProblems }; },
        },
        { name: 'open_questions', description: 'Show the questions page in the open canvas.', handler: show('questions') },
        { name: 'open_progress', description: 'Show the progress page in the open canvas.', handler: show('progress') },
      ],
      open: async (ctx) => {
        const root = rootOf(ctx);
        const view = VIEWS.includes(ctx.input?.view) ? ctx.input.view : 'questions';
        const entry = serverFor(root, ctx.session);
        const server = await entry.starting;
        const before = instances.get(ctx.instanceId);
        entry.instances.add(ctx.instanceId);
        instances.set(ctx.instanceId, keyOf(root));
        if (before && before !== keyOf(root)) await release(before, ctx.instanceId);
        // Opening a canvas that is already open may only focus it: move it when a page was asked for.
        if (before === keyOf(root) && ctx.input?.view) server.go(view);
        return { url: server.url(view), title: 'spec-relay の質問と進み具合', status: path.basename(root) };
      },
      onClose: async (ctx) => {
        const key = instances.get(ctx.instanceId);
        instances.delete(ctx.instanceId);
        if (key) await release(key, ctx.instanceId);
      },
    }),
  ],
});

// When the session's connection ends, end too (Windows does not stop child processes with their parent).
// (The kit's tests load this file with a stand-in SDK and set SPEC_RELAY_CANVAS_TEST.)
if (!process.env.SPEC_RELAY_CANVAS_TEST) {
  const quit = () => process.exit(0);
  process.stdin.on('end', quit);
  process.stdin.on('close', quit);
}
