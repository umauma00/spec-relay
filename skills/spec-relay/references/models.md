> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## Models of the subagents

The person picks the model of this session in the host. The model and the
reasoning effort of each subagent role are in `migration/kit.json`
(`models` and `efforts`: `analyst`, `checker`, `reviewer`, `implementer`).

- **Pass them on every call.** When you start a subagent, set the subagent
  tool's model to the role's `models` value and its reasoning effort to the
  role's `efforts` value, where the tool takes them. `session` means name
  none: Copilot then uses its own setting for that agent (Copilot CLI
  `/subagents`), else this session's model and effort. A value named in the
  call wins over `/subagents`.
- **Never swap one silently.** When the tool refuses a model or an effort,
  or the subagent's row shows another model than the one asked for (Copilot
  CLI shows it in the task list and `/tasks`), tell the person once, run the
  task on `session` only if they agree, and suggest setting the role to a
  model their plan offers. When this session's model is Auto, Copilot CLI
  runs the subagents on the model Auto picked, whatever their role's model
  says (the setup question warns about it).
- **Where it works.** Copilot CLI documents the model and the effort named
  in the call. In VS Code (Copilot harness) and the Copilot app a model or
  effort named in the call is not documented, so it may be ignored: compare
  what the host shows, as above. There `session` means the model of this
  conversation.
- **Changing them later.** When the person asks to change a role's model or
  effort (「レビューは別のモデルで」), run `node "<kit>/scripts/setup.mjs"
  --target . --<role>-model "<model>" --<role>-effort <effort>` (or
  `--subagent-model` and `--subagent-effort` for every role) without
  `--apply`, show the line it prints for the subagents, and run it with
  `--apply`; setup keeps every other setting. Never edit kit.json yourself.
  The environment check then reports `trial` as `warn`: run the trial
  again before the next task, so that the new model is known to start.
- Efforts are `none`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`;
  a model without the one asked for runs on its own default (Copilot CLI
  shows which).
