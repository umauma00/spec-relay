> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 0. Environment check and setup

1. **Environment check** (at the start of every session, also on resume).
   Run `node "<kit>/scripts/doctor.mjs" --target . --client <client> --json`,
   where `<client>` is `cli` in Copilot CLI, `vscode` in VS Code and `app` in
   the Copilot app. If the shell does not know `node`, tell the person to
   install Node.js 22.1 or later (Windows: `winget install OpenJS.NodeJS.LTS`),
   open a new terminal, and stop. Otherwise report every `fail` and `warn` in
   `checks` with its `fix`, in the person's language, in one message (the JSON
   is ASCII with `\uXXXX` escapes; read it as JSON).
   - A `fail` blocks: stop, and check again after the person fixed it.
   - A `warn` may cause trouble later. Before setup, ask whether to fix it
     first or go on. Once set up, list the ids of warnings the person already
     accepted in one line and go on. A `trial` warning needs no question: run
     the trial (item 5).
   - An `info` needs no answer; mention it once. `openspec-leftover` means the
     repository has files of spec-relay 0.x: this kit does not continue those
     migrations (docs/UPGRADING.md); ask whether the person means to start
     over with scenarios.
   - Never install, update or change settings on your own to fix a check: ask
     first for installs, and leave the execution policy and git's global
     config to the person.
2. If `migration/kit.json` exists, setup is done: read it, run the trial if the
   check reported `trial` as `warn`, and go to the step `bdd.mjs status` names.
   When the check says `bdd-tools` is not installed (common right after a
   clone), run setup again as in item 4; it keeps the saved settings.
3. Otherwise ask **two questions only** at setup (three when the person has
   not named the target language), one at a time (see [Asking the person](asking.md)).
   Everything else (outside systems, sign-in and test accounts, code that
   cannot be read, unused features, the order) is asked after the survey,
   when the code gives the evidence and a recommendation (survey step 5):
   never ask it now, even when the code you glanced at suggests it.
   - **The settings, in one question.** First read the repository's top
     folders and build files to detect the source language and framework.
     Then show every setting with the value you recommend: the source
     language and framework (detected), the source root (detected), the
     target language (the person's words; when they have not named it, this
     is the one setting to ask on its own first), the target root (a new
     folder named after the target language, such as `java/`), the display
     language setting (`--language`, `ja` or `en`, recorded in
     `migration/kit.json` and used by `doctor`; templates, Gherkin scenarios,
     review pages, the canvas and `finish.md` stay Japanese), how many
     subagents may run at once, and the model and
     reasoning effort of each subagent role (see [Models of the subagents](models.md):
     recommend `session` for the analyst and the implementer, and for the
     reviewer and the checker a model of another family than this session's
     at effort `high`, for a second opinion; name the models the person's
     plan offers when they said which, else say what `session` means; when
     the model picker of this session shows Auto, say that the subagent
     models may then be ignored and recommend picking a model). For
     the number at once, recommend the limit of
     the person's Copilot plan when they said it (2 on Free, 4 on Pro or
     Pro+, 8 on Max, 16 on Business, 32 on Enterprise or usage-based
     billing), else 4 and the list. Say that setup then creates
     `migration/` and `tests/bdd/` and installs the test tools there
     (playwright-bdd and Playwright, with `npm ci`). Ask once:
     「この設定で進める（推奨）」 or 「変えたい所がある」 (they write what to
     change).
   - **Whether a test copy of the old system can run** (never production):
     `runs` (yes, or one can be made), `partly` (some screens or jobs only),
     `none` (it cannot run at all), `unknown`. Say why it comes first:
     getting a test copy ready often takes days, so they can start on it
     while the survey runs, and `unknown` is fine for now (the survey goes
     on; it must be settled before the survey is approved). Say what follows
     from `none`: every scenario is written from the code only
     (`@元で未確認`) and agreed on reading only, much weaker; recommend
     getting a copy running when there is any way (a VM or container, a
     copy of the database with personal data masked; the kit stands in for
     outside systems, the date and sign-in, so those do not block it).
4. Run `node "<kit>/scripts/setup.mjs" --target . --source-language "..."
   --target-language "..." --source-root "..." --target-root "..."
   --language ja --parallel <n> --old-system <runs|partly|none|unknown>`
   with every model and effort the person chose that differs from the
   defaults (`session` everywhere, except the reviewer's effort `high`):
   `--subagent-model`, `--reviewer-model "<model>"`, `--reviewer-effort
   session` and the like, without `--apply`
   and read its plan. The settings question already said what setup does
   (it creates `migration/` and `tests/bdd/` and installs the test tools), so
   when the plan holds no surprise (a `note`, a file it keeps), run it again
   with `--apply` without asking; otherwise show the surprise and ask. It
   writes `migration/kit.json`, the templates under `migration/`, and
   `tests/bdd/` with the pinned playwright-bdd and Playwright (`npm ci`). It
   never overwrites a file that is already there. If it stops with a newer
   kit, tell the person to update the kit. Then write what they said about
   running the old system into 「元のシステムを動かせるか」 of
   `migration/survey/hearing.md` yourself ("分からない" where they do not
   know; leave 「調査のあとの質問」 to the survey), and run the environment
   check again.
5. **Subagent trial** (once; again when the check reports `trial` as `warn`).
   Tell the person that four subagents will each write one small file, and
   that allowing file edits for `migration/`, `tests/bdd/` and the target root
   for this session keeps later waves from stopping at a permission prompt.
   Run `node "<kit>/scripts/doctor.mjs" --trial` and start every task in
   `tasks` (at most `parallel` at once): give its `task` text as it is (add,
   shorten or translate nothing) to its `agent`, with its `model` and
   `effort` as [Models of the subagents](models.md) says. When all have returned, run
   `node "<kit>/scripts/doctor.mjs" --trial-check --client <client> --json`.
   On a `fail`, tell the person what that subagent replied and the `fix`.
   Where the host shows the model a subagent ran on (Copilot CLI: its row
   and `/tasks`), compare it with the task's `model`: a host may run a model
   it cannot honor on this session's model without an error, and the trial
   file cannot tell. Tell the person about any difference
   ([Models of the subagents](models.md)); where the host does not show it, say that it could not be
   checked. If
   this host cannot start subagents at all, tell the person that the kit needs
   them (Copilot CLI: `/subagents`; VS Code: the Copilot harness) and stop.
6. Commit nothing on your own. Suggest a commit when setup and the trial are
   done.
7. The kit's hook is off unless `migration/kit.json` says `"hooks": "on"`.
   Tell the person once that they can turn it on with
   `setup.mjs --hooks on --apply` (docs/TROUBLESHOOTING.md); never do it yourself.
