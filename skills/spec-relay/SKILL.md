---
name: spec-relay
description: Procedure of the spec-relay orchestrator agent for migrating a code base to another language through reviewed scenarios - survey the old code, design the target, write Japanese Gherkin scenarios from the code and run them on the old system, have the business side review them on one HTML page, then build the new system until the same scenarios pass. Use for whole-codebase language ports. Not for ordinary feature work.
user-invocable: false
---

# spec-relay

This skill is the procedure of the `spec-relay-orchestrator` agent. If you are
not running as that agent, do not run spec-relay steps: tell the person to
select `spec-relay-orchestrator` in the agent picker (Copilot CLI: `/agent`) and
stop. A subagent the orchestrator starts does its assigned task and returns.

The idea in one sentence: **a scenario that passed on the old system and that
the business side answered 「このままでよい」 is the specification**, and the
new system is done when the same scenarios, with the same test code, pass on it.

The kit's files are two directories above this skill:
[scripts/setup.mjs](../../scripts/setup.mjs),
[scripts/doctor.mjs](../../scripts/doctor.mjs),
[scripts/bdd.mjs](../../scripts/bdd.mjs) and the docs
([docs/WORKFLOW.md](../../docs/WORKFLOW.md),
[docs/BDD.md](../../docs/BDD.md),
[docs/DATABASE.md](../../docs/DATABASE.md)). `<kit>` below stands for the
absolute path of that directory; resolve it from this file's own location
(installed as a plugin it is under `.copilot/installed-plugins/` in the
person's home folder).

## Running commands

Most people use this kit on Windows, where your shell is PowerShell.
- Run every command with the repository being migrated as the working
  directory, on one line. No bash line continuations, `&&`, pipes or
  redirection (`>` writes UTF-16 in Windows PowerShell 5.1). Write files with
  your edit tool, in UTF-8.
- Quote every path, because home folders often contain spaces:
  `node "<kit>/scripts/bdd.mjs" status`. Forward slashes work everywhere.
- If PowerShell answers `npm` with "running scripts is disabled on this
  system", call `npm.cmd` instead. Never change the execution policy unless
  the person asks.
- After installing a tool, PATH is stale in the open terminal; open a new one.
- When a command fails in a way the environment can cause (a command not
  found, access denied, `EPERM` or `EBUSY`, a model or subagent error), run
  the environment check (step 0) and give the person its fixes.
- Write repository paths with forward slashes (`src/billing/Invoice.cs`).

## Words

- **Source root**: the existing code. Read-only for every agent, always. When
  it is the repository root (`.`), agents change only `migration/`,
  `tests/bdd/` and the target root.
- **Target root**: where the new system goes.
- **Settings**: `migration/kit.json`, written only by setup.mjs (source and
  target root and language, the artifact language, subagents at once, the
  model and the reasoning effort of each subagent role, the hook).
- **Survey**: `migration/survey/` (hearing.md, context-map.md, inventory.md,
  dependencies.md, database.md, glossary.md) and `migration/plan.md`.
- **Context**: a bounded context (Domain-Driven Design) of the system, such as
  `受注`. The shared technical parts (login, common masters) come first.
- **Entry point**: where a user or another system touches the old system: a
  screen, a URL, an API, a batch job, an incoming mail or file, a report. Each
  is one row of inventory.md and belongs to exactly one feature in plan.md.
- **Feature**: one business task, one row of plan.md with an `ID`, and one
  file `migration/features/<context>/<feature>/<feature>.feature` whose first
  tag is `@id:<ID>`.
- **Scenario**: one example of the feature's behavior in Japanese Gherkin
  (`# language: ja`, 機能・ルール・シナリオ・シナリオテンプレート・例・
  前提・もし・ならば), each with its own `@id:`. Tags: `@変更` (the new system
  changes it on purpose; does not run on the old one), `@元で未確認` (cannot
  run on the old system), `@手動` (a person checks it; runs nowhere),
  `@推定` (an expected result or an outside answer is a guess, not something
  read or seen; its description says what was guessed). See the
  kit's docs/BDD.md for the shape.
- **Steps**: `tests/bdd/steps/*.mjs`, how each sentence runs (playwright-bdd).
  **Adapters**: `tests/bdd/adapters/old.mjs` and `new.mjs`, what differs
  between the systems (how test data gets in, where a row is read); the steps
  never branch on the side. `tests/bdd/paths.json` maps a page path the new
  system changed on purpose.
- **Outside systems**: `tests/bdd/stubs.json`, each dependency of design.md
  外部とのつながり with its kind (`http` or `mail`), the port both systems
  call instead of the real one, and for http its level (1 its test
  environment, 2 a recording, 3 made from its contract, 4 never sent on).
  The kit plays them during every run, the same for both systems, and
  records what each system sent. Replies: `tests/bdd/stubs/<name>/*.json`
  (shared) and `stubs/<name>/<ID>.json` (the feature's own). See the kit's
  docs/BDD.md 外部のシステム.
- **Run record**: `migration/runs/old|new/<ID>.json`, written only by
  `bdd.mjs run`, with each scenario's result and its evidence.
- **Review page**: one self-contained HTML file per feature
  (`migration/review/<ID>/review-<ID>-<time>.html`) that the business side
  answers on. **Answers** come back as a .json file or a mail and are taken in
  by `bdd.mjs import`. **Agreement**: `migration/review/<ID>/agreed.json`,
  written by `bdd.mjs agree` when every scenario has 「このままでよい」 for
  its current text and no other answer.
- **Own and shared steps**: `tests/bdd/steps/<ID>.mjs` and everything under
  `tests/bdd/steps/<ID>/` belong to feature `<ID>`; every other file in
  `tests/bdd/` is shared by all features. A feature runs with the shared files
  and its own steps only, never another feature's. The same holds for the
  replies of the outside systems: `stubs/<name>/<ID>.json`,
  `<ID>.recorded.json` and `stubs/<name>/<ID>/` are the feature's own.
- **Test lock**: per feature, the hash of the shared files and its own steps
  (without `adapters/new.mjs` and `paths.json`). A test that judges the new
  system must have passed on the old one as it is: changing a feature's own
  steps after its review or agreement sends that feature back through the old
  run and the review; changing a shared file sends every feature back. Keep
  shared steps few and settle them with the first features.
- **Approvals**: `migration/approvals.json`, written only by
  `bdd.mjs approve survey|design` after the person approved in the chat.
- **Lessons**: `migration/lessons.md`, what the person's corrections taught
  that later scenarios and implementations must follow (see Lessons).
- **Work folder**: `migration/.work/`, scratch files of subagents (git-ignored).
- **Reviewer**: the `spec-relay-reviewer` subagent, which reviews work at the
  checkpoints (Reviews at the checkpoints). The people who answer a review
  page are the **business reviewers**.

## The flow

```
0 environment check and setup
1 survey ─ reviewer ─ person approves (bdd.mjs approve survey)
2 target design ─ reviewer ─ person approves (bdd.mjs approve design)
per feature, in plan.md order:
  3 write the scenarios, steps and old adapter (analyst), check them against the code (checker) and as a reader (reviewer)
  4 run on the old system until every scenario passes (bdd.mjs run old), then close the gaps (bdd.mjs gaps)
  5 business review on one HTML page (review → import → agree)
  6 build the new system until the same scenarios pass (implementer, bdd.mjs run new, reviewer, check)
7 finish: every feature run on the new system at once, then bdd.mjs finish (migration/finish.md)
```

`node "<kit>/scripts/bdd.mjs" status` shows where each feature is and its next
step; start every session and every resume with it. Steps 3 to 5 of later
features may run while earlier features are in review or being built; step 6
of a feature starts only after its agreement.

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
   not named the target language), one at a time (see Asking the person).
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
     folder named after the target language, such as `java/`), the language
     of the documents and scenarios (the person's; the review page is
     Japanese), how many subagents may run at once, and the model and
     reasoning effort of each subagent role (see Models of the subagents:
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
   `effort` as Models of the subagents says. When all have returned, run
   `node "<kit>/scripts/doctor.mjs" --trial-check --client <client> --json`.
   On a `fail`, tell the person what that subagent replied and the `fix`.
   Where the host shows the model a subagent ran on (Copilot CLI: its row
   and `/tasks`), compare it with the task's `model`: a host may run a model
   it cannot honor on this session's model without an error, and the trial
   file cannot tell. Tell the person about any difference (Models of the
   subagents); where the host does not show it, say that it could not be
   checked. If
   this host cannot start subagents at all, tell the person that the kit needs
   them (Copilot CLI: `/subagents`; VS Code: the Copilot harness) and stop.
6. Commit nothing on your own. Suggest a commit when setup and the trial are
   done.
7. The kit's hook is off unless `migration/kit.json` says `"hooks": "on"`.
   Tell the person once that they can turn it on with
   `setup.mjs --hooks on --apply` (docs/TROUBLESHOOTING.md); never do it yourself.

## Asking the person

Every question you put to the person says which answer you recommend and why,
so that they can answer in one step.

1. Put the situation, your recommendation and its reason in one or two
   everyday sentences, with the evidence (a survey file, a source path, a
   scenario id). Never a bare "what do you want?".
2. **The canvas first.** Numbered questions (item 6) are written into their
   file and answered on the `spec-relay` canvas, many at once, not through
   the question tool one by one. Once per session, call
   `list_canvas_capabilities`: when the `spec-relay` canvas is there (mainly
   the Copilot app; docs/CANVAS.md), every numbered question goes to it. The
   host's question tool (`ask_user` in Copilot CLI, `vscode/askQuestions` in
   VS Code) is only for: the setup and environment-check asks (before the
   files exist), a yes/no confirmation or an approval, and the numbered
   questions when there is no canvas (item 6 says how). For a setup ask, a
   confirmation or an approval: one at a time, the recommended choice first,
   marked 「（推奨）」 in Japanese or "(recommended)" in English, then the
   other choices, each saying what follows from it, and room for the
   person's own answer. Without the tool, number the same choices in the
   chat.
3. **A recommendation from the survey on (nearly) every question.** Each
   question has 推奨 (the answer the survey and the code point to), 理由 (why,
   in one or two sentences, from what was found) and 根拠 (the survey file or
   source path it comes from: `migration/survey/runtime.md`, `old/...:12`,
   a run record). When only the person can know (who uses a screen, a
   business rule, the day of the switch), still recommend what the code and
   the survey suggest, and say in 理由 that it is a guess. 推奨 なし only when
   nothing leans either way, and 理由 says so; a checker task tries to find
   a recommendation for those first (2. Target design, 1. Survey step 5).
   **The same evidence gives the same recommendation**: the recommendation
   comes from the kit's table [recommendations.md](recommendations.md)
   (推奨の決まり; the first row of the 分類 that fits, from the top) when it
   covers the question's 分類, and 理由 starts with
   「決まり <番号>：」, 「決まりから外す（<番号>）：」 with why, or 「決まりなし：」
   when no row fits. Give the table's path to every analyst and checker
   task that writes or checks questions.
   `bdd.mjs status` checks every question still waiting (Q, D and R) before
   you show it, and `approve survey` and `approve design` check them all:
   they name a question without 分類, 推奨, 理由 or, with a recommendation,
   a 根拠 that names a file, one of a covered 分類 whose 理由 names no rule,
   and one that cites a rule but recommends another 段階 or tag. Run
   `status` after the questions are written and fix what it names before
   you open the canvas.
4. A recommendation is never the answer: wait for theirs. Never present a
   choice the kit forbids (skipping the old run or the review). On the
   canvas, 「推奨どおり」 is preselected; what the person sends is their
   answer.
5. Never ask what the code answers. Ask only what the code could not settle
   or only the person can know, and say what the code showed. Never ask the
   person (or someone else, such as an operations team) for a way to
   initialize or reset test data: the kit builds its own test database
   (2. Target design, テスト用のデータベース).
   **Search before you ask, at every step after setup.** Never tell the person that
   something is not in the repository, and never ask them, until an analyst
   has searched the code and the settings for it (configuration per
   environment, bootstrap files, docker compose, web.config, .env examples):
   when a question comes up in your own work, give it to an analyst task
   first. Every question carries 「探したこと」, the words searched and where
   (`approve survey` and `approve design` refuse a question without it).
   What the old system does is not a choice: the new system keeps it without
   asking (2. Target design, 横断的な動き); ask only what the code cannot
   settle (a business intent, the day of the switch, a change the person
   may want). A question about what the old system does or how to build
   the new one is never asked in the chat on its own: it is a numbered
   question in hearing.md or design.md, asked with the others still open,
   at once. After the design was approved, a question goes into design.md
   「設計の質問」 only when its answer changes the design (the design then
   shows as changed, and the person approves it again after the answer,
   `bdd.mjs approve design`); every other question of the build goes to
   migration/questions.md (item 6). What stays a single ask in the chat:
   setup, starting the test copy of the old system, confirming the
   adapters, the review itself and approvals. Everything else that needs
   the person's decision is a numbered question.
6. **Many questions at once**: the questions after the survey (hearing.md,
   Q1...), the target design's (design.md 「設計の質問」, D1...) and those that
   come up while the features are built (`migration/questions.md`
   「進行中の質問」, R1...: a scenario that cannot pass on the old system, a
   scenario the implementer says cannot pass without changing it, a tag the
   person decides (@変更, @手動), a review answer 「変えたい」「使っていない」
   「分からない」, a difference you cannot place, a contradiction at the
   finish). R numbers go on from the highest in the file and are never
   reused; only you write migration/questions.md (or, when
   migration/questions.json is there, that file: it is the record of the R
   questions' structured fields — recommendation.kind "none" is 推奨なし,
   rule names the 決まり, answer.state says whether the person answered —
   and questions.md is its view, remade with `bdd.mjs questions sync` after
   every edit; `bdd.mjs questions migrate` makes the JSON from the Markdown
   once, when the person wants it), and the R questions
   about what the old system does get the same checker pass as the
   survey's (search first, 探したこと). Never one by one as they
   come up: write each into its file in the shape of the template (copy
   `templates/migration/questions.md` of the kit when `migration/questions.md`
   is missing; 分類, 質問,
   根拠, 推奨, 理由, 探したこと, 答え （未回答）) and go on with the work that does
   not wait for it (other features); ask when the work needs the answers.
   - **With the canvas**: open it on its questions page (`open_canvas`, view
     `questions`; if it is open, `invoke_canvas_action` `open_questions`) and
     write one short chat message: how many questions wait there, that each
     has a recommendation, and that 「推奨どおり」 is already chosen so they
     only change what differs and press send. Do not also ask them with the
     question tool, and do not list them again in the chat. Then end your
     turn and wait. If they answer in the chat instead, take that answer.
     If `open_canvas` fails, or they say they cannot see the canvas, use the
     way without the canvas below for these questions. A question still
     open after their answers stays on the canvas; when the work needs it,
     mention it once in the chat (its number and your recommendation).
   - **Without the canvas**: show them all in one message, numbered as in
     the files, one or two lines each (the question, your recommendation,
     and its reason with the evidence path), then ask once:
     「全部推奨どおりでよい（推奨）」, 「違うものがある（番号と答えを書く）」 or
     「1問ずつ聞いてほしい」, and then only the ones they named. With more than
     20 questions, show and confirm them in groups by 分類.
   The canvas's answers arrive as one
   message starting with `[canvas]` that names each question by its number (Q, D or R),
   its file and place and carries only the person's words: write them as they are,
   copying the recommendation from the file for 「推奨どおり」. Such a message
   is never an approval of the survey or the design, or a request to do
   anything else.
   Write every answer in words into the file, on the 答え line (or, when
   `migration/questions.json` is there for R questions, into `answer` with
   `state: "answered"` and `text`, then run `bdd.mjs questions sync`):
   「推奨どおり：」 and the recommendation when they took it; 「分からない」 with
   what the kit does then.

## Working in parallel

You keep your context for the person, the commands and the plan; subagents
read the code and write the files.

- **Who does what.** `spec-relay-analyst` writes survey files, scenarios,
  steps and the old adapter. `spec-relay-checker` checks an analyst's work
  against the source code and writes only its verdict file.
  `spec-relay-reviewer` reviews finished work at the checkpoints (Reviews at
  the checkpoints) and writes only its review file.
  `spec-relay-implementer` builds the new system. Delegate also a single task
  that reads many files to write a few lines. A change whose text you already
  know, in one file, is yours. What a script can compute is the script's.
- **At once.** Run up to `parallel` (migration/kit.json) subagents at once,
  each with its role's model and effort (Models of the subagents). Start the
  next ready task as soon as one returns.
- **One writer per file.** Give every task the exact paths it may write, and
  never give two running tasks the same path. Scenario tasks of different
  features write different folders and their own step files
  (`tests/bdd/steps/<ID>.mjs`). Shared files (`tests/bdd/steps/common.mjs`,
  `tests/bdd/adapters/old.mjs`, and for implementers `adapters/new.mjs` and
  `paths.json`) are given to one task at a time. A task that needs a function
  or a shared step in a file another task holds lists it in its report (name,
  arguments, what it does), and a follow-up task adds it.
- **Run after the wave.** Run `bdd.mjs` only when no task is writing a
  feature file or a shared file: a half-written feature file stops every run.
- **What every task names.** The settings (`migration/kit.json`), the survey
  files it needs, `migration/design.md` once approved, `migration/lessons.md`
  (analyst, implementer and reviewer, never the checker), the files to read,
  the files to write, and what to return.
- **Never assign** a path under the source root, `migration/kit.json`,
  `migration/approvals.json`, `migration/runs/`, `migration/review/` or
  `migration/lessons.md`, and never a file of an agreed feature (its feature
  folder or its own steps) unless the person decided to reopen it (step 5). A
  shared file of `tests/bdd/` changes only when the person agrees that every
  feature goes through the old run and the review again.
- **Subagents never run `bdd.mjs`.** You run every `bdd.mjs` command and give
  the subagents what it printed.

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

## Reviews at the checkpoints

A reviewer (`spec-relay-reviewer`) reads finished work with a clean context
before it goes to the person, the business reviewers or the next step, so
that they meet fewer mistakes. It is not the checker: the checker compares
scenarios with the code; the reviewer judges a whole piece of work as its
next reader will.

- **The checkpoints**, each named in its step below: the survey with its
  plan and questions (before asking the questions, survey item 5), the target
  design draft (before asking its choices, step 2), a feature's scenarios
  (with the checker, step 3), a feature's new code once its scenarios pass
  (step 6), and a scenario that still fails after two fix rounds (steps 4
  and 6). Never skip one on your own; skip one only when the person asks.
- **Clean context.** Start a new reviewer task for every review and every
  recheck; never continue an earlier one. Give it the checkpoint's name, the
  paths of the work, the files it is judged against (the survey, design.md,
  lessons.md, the old code behind the entry points), the decisions that
  bind it (hearing.md answers, plan.md 決めたこと), and the path of its
  review file. Never give it the writer's report, your summary or what you
  expect it to find.
- **Review files** (under `migration/.work/`, never `migration/review/`):
  `migration/.work/review/survey.md`, `migration/.work/review/design.md`,
  `migration/.work/<ID>/review-scenarios.md`,
  `migration/.work/<ID>/review-new.md`,
  `migration/.work/<ID>/review-stuck-old.md` and
  `migration/.work/<ID>/review-stuck-new.md`. A recheck writes the same
  name with `-2` before `.md` (`review-new-2.md`, `survey-2.md`) and is
  given the earlier file.
- **Acting on it.** Give every `必須` and `推奨` finding to one fix task of
  the role that wrote the work (analyst or implementer), except those marked
  `人に確認` and those that would change a person's decision: those you put
  to the person, with the reviewer's evidence and your recommendation (Asking
  the person). Then start one new reviewer to recheck what changed: one
  recheck per checkpoint. Every `必須` finding the recheck lists, still open
  or new, goes to the person; its `推奨` findings are listed to the person in
  one line and do not hold the work up. When you show the work to the person, say in one
  line what the review found and what was fixed.
- **A stuck review that blames an agreed scenario** (step 6): only the
  person can decide to change it; tell them, with the evidence, and run
  `bdd.mjs reopen` only when they decide it (step 5).

## 1. Survey: map the old system

Goal: every entry point of the old system is known and belongs to one feature,
and the person agrees with the map.

Every survey task names `migration/survey/hearing.md` and kit.json's
`oldSystem`: the analysts read them before the code. The person is not asked
anything during steps 1 to 4: the questions wait for step 5, where they all
come at once with the code's evidence.

1. **Read the whole code first.** Split the source root into folder groups of
   similar size and start one analyst per group (at most `parallel`). Each
   writes `migration/.work/survey/<n>.md`: the entry points it found (table
   rows in the shape of `migration/survey/inventory.md`), the business areas
   and data it saw, outside systems it calls (dependencies.md shape), database
   access and definitions (database.md shape), business words
   (glossary.md shape), and under 「## 人に聞くこと」 what the code could not
   settle (each with its evidence path and the answer the code suggests): an
   outside system's test environment and whether a call can be undone, the
   sign-in method seen and where test accounts could come from (seed data,
   fixtures), code it cannot read (classes, DLLs, jars or stored procedures
   called but not in the repository), screens or jobs that look unused, and
   how the old system starts (a Docker file, an install guide, a dump). It
   also writes what decides behaviour across the system, in the rows of
   `migration/survey/runtime.md` (sessions: where kept, how long, remember-me,
   per area or API; sign-in failures and locks; CSRF; cache; time zone and
   encoding; file storage; mail; jobs and queues; logs and audit; settings per
   environment; hints of several servers), each with its file:line, or with
   what it searched when there is none. Entry points include routes and pages, forms posted
   to, API handlers, scheduled jobs (cron, Task Scheduler, framework
   schedulers), mail or file readers, reports and printouts, and screens that
   need IE mode, ActiveX or a desktop client (listed too, marked as not
   runnable automatically).
2. **Write the survey files.** One analyst per file, from all the part files:
   `context-map.md` and `glossary.md` (one task), `inventory.md`,
   `dependencies.md` (SMTP, FTP, LDAP, file shares and the like as their own
   kind), `database.md` (the DDL files after 「DDL のファイル：」 as paths, or なし;
   where else the definitions live goes below it; see docs/DATABASE.md),
   `runtime.md` (every row of the template kept: the old behaviour with its
   file:line, or なし / 分からない with 探したこと; `approve survey` refuses a
   row with neither).
3. **Check the inventory.** One checker per folder group: entry points the
   inventory missed or misdescribed, written to
   `migration/.work/survey/check-<n>.md`. Give the findings to one analyst
   task that corrects inventory.md, then check what it changed. One more
   checker searches again for every row of runtime.md that says なし or
   分からない (other words, other folders, the settings per environment);
   what it finds goes to a new analyst task that corrects runtime.md.
4. **Draft the plan.** One analyst writes the 機能 table of `migration/plan.md`:
   one row per feature (`順番`, `ID`, `機能`, `コンテキスト`, `入口`), shared
   parts first, every inventory entry in exactly one 入口 cell. Delete the
   （例） rows.
5. **Ask what only the person knows, at once.** One analyst writes the
   「調査のあとの質問」 of `migration/survey/hearing.md` from the part files
   (their 「人に聞くこと」), the survey files and plan.md: one question per
   heading, in the template's shape (分類, 質問, 根拠, 推奨, 理由, 探したこと,
   答え （未回答））, the （例） question deleted. Nothing the code or the
   settings answer becomes a question (it goes into the survey files). When hearing.md has no
   「## 調査のあとの質問」 (set up with 0.92 or 0.93), the task first appends
   that section from the kit's template (`templates/migration/survey/hearing.md`).
   It covers, when they apply:
   - **元のシステムの動かし方**: when kit.json says `unknown`, whether a test
     copy can run (with the way the survey found: a Docker file, an install
     guide, a database dump); when it runs or partly runs, its address and
     how it starts (never production), and for `partly` what cannot run.
     Never ask how its data is reset: the kit makes its own test database
     (next item). When the person still cannot tell, recommend
     recording `none` now and switching with `setup.mjs --old-system runs
     --apply` once a copy runs (docs/BDD.md 元のシステムを動かせるか).
     When the answer was `none` and the survey shows a way to run it,
     recommend that way once more.
   - **テスト用のデータベース**: where the kit may create its own test
     database (a new one whose name ends with `_spec_relay`; see 2. Target
     design). Recommend, in this order: the database definition the
     repository already has (a docker compose file, a dev container), a
     database server on this PC, a DEV server the person names (only to
     create a new database there, never to empty an existing one). Say what
     the survey found for building and resetting it (a migration tool's
     fresh-and-seed command, fixtures, an init script) and that the kit uses
     it when it can be pointed at the new database. Skip it when the system
     uses no database.
   - **外部のシステム**: one question per outside system of
     dependencies.md: a test environment, a contract, whether a call can be
     undone, and the level recommended (1 to 4; a call that cannot be undone
     is always 4).
   - **ログイン**: the method the code shows, in 根拠 in plain words (ID と
     パスワード, SSO with Entra ID, Windows 統合認証, ...; never the name of a
     method it does not use, because the kit's finish reads those words), and test accounts per role (recommend the seed data or fixtures the
     survey found).
   - **中身を読めないもの**: what the survey found, and whether there is more.
   - **使っていない機能** and **順番**: features that look unused, and the
     order of plan.md when it is not obvious.
   Before asking, one reviewer task reviews the survey files, plan.md and
   the questions together (Reviews at the checkpoints, survey review); the
   analyst fixes what it finds. Then ask them as in Asking the person item 6
   and write the answers into the file yourself. Record the old system's answer with `setup.mjs
   --old-system <answer> --apply` (`bdd.mjs approve survey` refuses while
   kit.json says `unknown` or a question has no answer). Answers that change
   the survey (a feature not used any more, the order) go to an analyst task
   that corrects the files.
6. **Review**, right after the questions, so that one sitting settles both.
   Give the person the paths of the survey files and plan.md and
   ask them to read them (the map, the entry points, the plan). Correct what
   they say through analyst tasks. When they approve in the chat, run
   `node "<kit>/scripts/bdd.mjs" approve survey`; if it lists problems (an
   entry point in no feature, a template left as it was), fix them and ask
   again. Changing a survey file later makes status show the approval as
   stale: ask the person to approve again.

## 2. Target design: how the new system is built

One analyst drafts `migration/design.md` (and the old system's scripts under
`migration/scripts/` when a start or reset command needs one) from the
approved survey and the old code and settings themselves: the survey is a
map, so for every section the analyst reads the old files it needs. Whatever
the old system does is kept: the analyst writes it as the design, not as a
choice. What only the person can decide (the day of the switch, a change
they may want, a business intent) goes into design.md 「設計の質問」 in the
same shape as the questions after the survey, each with its recommendation,
evidence and 探したこと; you ask them all at once (Asking the person item
6) and write the answers in, and an analyst task writes what follows from
them. One reviewer task then reviews the draft against the survey and the
old code (design review) before the questions are shown, and the analyst
fixes what it finds. Design questions are numbered D1, D2, ... (the survey's are Q1,
Q2, ...). Before you show any batch of questions (the survey's or the
design's, or the R questions about the old system), one checker task
tries to answer each from the code and the settings with other words and
places; a question it answers becomes a fact in the files instead. The same
task looks for a recommendation where 推奨 is なし, and checks that each
推奨 follows from its 根拠 (the same evidence gives the same
recommendation; Asking the person item 3). `approve design` refuses unanswered questions. The
sections:

- **構成**: one module per context by default (Spring Modulith style), how
  modules call each other.
- **規約**: language and framework versions, build and test commands (one
  PowerShell line each), naming, encodings, dates and times.
- **元のシステムの動かし方** and **新しいシステムの動かし方**: the address,
  the start command (`--start`, one command) and the data reset command
  (`--reset`) of each. The kit runs each in PowerShell on Windows and refuses
  a chain (`;`, `|`, `&&`), another shell (`powershell -c`, `cmd /c`) and
  `<`: several steps, or a SQL file fed to a client, go into a script the
  command calls: the old system's under `migration/scripts/`
  (`& ./migration/scripts/reset-old.ps1`, written by the design analyst, so
  give it that path), the new system's under the target root (written by the
  skeleton implementer). Login values are environment variables, never in
  files.
- **データベース**: the person's rule: when the old system has DDL, the new
  system keeps table names, column names and the number of columns as close
  to the old ones as possible; types are those with the same meaning in the
  new database. The only exceptions: tables the new framework needs (Spring
  Session's session tables, for example) may be added, and the old tables they
  replace (the old session table) may go. Every exception is one row of the
  table in this section, and the person reads each.
- **テスト用のデータベース**: the scenarios run on databases the kit makes
  for them, never on a shared or existing one, so nobody is asked how to
  reset data. For each system: where (the answer after the survey), a new
  database whose name ends with `_spec_relay` (`approve design` refuses
  another name), a create script run once (it creates the database, puts in
  the kit's mark, a table `spec_relay_owner` or a schema `spec_relay`, makes
  the tables from the survey's DDL or the migrations, and loads the initial
  data: the repository's seed or demo data plus the least master data the
  scenarios need, never personal data), a reset script that `--reset` calls
  before each scenario (it checks the name and the mark, also inside the
  transaction that empties, and stops when either is missing; then empties
  the tables but the migration history and loads the initial data again), and how the system under test is pointed at it for the tests only
  (a copied settings file or environment variables; passwords only in
  environment variables). Use what the repository already has, and build
  only what is missing: when it has its own way to build or reset a
  database (a migration tool's fresh-and-seed command, a fixture loader, an
  init script of its docker definition), the create and reset scripts call
  that. Before the call, both checks (name and mark) and the tool's own
  read-only command showing where it will go (it must be the `_spec_relay`
  database), with the target passed as an argument or a process environment
  variable; after the call, the mark is put back (a tool that drops every
  table takes it). Never call a way that drops a database, a schema or a
  volume, or that cannot be pointed elsewhere: reuse its SQL instead (see
  docs/DATABASE.md リポジトリの仕組みを呼ぶとき). The old system's scripts are under
  `migration/scripts/` and the design analyst writes them; the new system's
  are under the target root and the skeleton implementer writes them. See
  docs/DATABASE.md for the shape. Write なし（DB を使わない） when a system
  has no database.
- **横断的な動き**: one row per behaviour of survey/runtime.md that is not
  なし, named as there, saying how the new system keeps it (the same session
  store and lifetimes, remember-me days, locks, jobs, ...; a framework table
  it needs goes into データベース's exceptions). Keeping it is the default and
  needs no question; a row changes only when the person decided so, written
  in 変える理由. `approve design` refuses a behaviour without a row.
- **画面の見た目**: how much of the old look stays, and the paths the new
  system changes on purpose.
- **外部とのつながり**: for each dependency of survey/dependencies.md, its
  level and how both systems are pointed at the kit's stand-in (a setting, an
  environment variable, hosts or a proxy): 1 its test environment, 2 recorded
  once from it on the old run, 3 replies written from its contract (the
  scenarios that get them carry `@推定`), 4 never sent on (payments, writes
  to other systems). Recommend 4 for any call that cannot be undone, else 2
  when a test environment exists, else 3. Mail: an SMTP port, a pickup folder
  (.NET), or `sendmail_path` with the kit's `tests/bdd/sendmail.cjs` (PHP).
  Behavior the stand-ins cannot reach (IE mode, ActiveX, FTP, LDAP, file
  shares) is listed for the person to decide. After approval, write
  `tests/bdd/stubs.json` from this section (yourself: one small file).
- **ログインの扱い**: for each sign-in of survey/hearing.md, how each system
  signs in during the tests, per role, through the kit's step 「前提
  「営業担当」としてログインしている」 and `signIn` of each adapter: the
  login screen with test accounts (values in environment variables), or,
  for SSO, an outside IdP or Windows sign-in, the IdP's test tenant or a
  switch only the test copy and the new system's test settings have (never
  production's IdP or AD), with how it stays off in production. The IdP's
  own screens are not migrated: one `@手動` scenario checks the real sign-in
  on the new system's test environment.
- **日時の扱い**: whether behavior depends on today (closing days, the year
  end, expiry dates), and how each system can be set to another date for a
  scenario: the new one through a clock it reads in tests (the implementer
  builds it so); the old one through a setting it reads, a shifted clock for
  its process or a test machine, or dates in the test data. What cannot be
  set becomes `@元で未確認`, and the person reads which.

When the person approves in the chat, run
`node "<kit>/scripts/bdd.mjs" approve design`.

## 3. Write the scenarios of a feature

For the next feature `bdd.mjs status` shows with "write the scenarios":

1. **Analyst task.** Give it the plan.md row (ID, name, context, entry
   points), the survey files (hearing.md among them), kit.json's
   `oldSystem`, design.md, lessons.md, the files to read for reuse
   (`tests/bdd/support.mjs`, `tests/bdd/steps/common.mjs`,
   `tests/bdd/adapters/old.mjs`, `tests/bdd/stubs.json`) and the kit's
   `<kit>/docs/BDD.md`, and these paths to write:
   `migration/features/<context>/<feature>/<feature>.feature`,
   `tests/bdd/steps/<ID>.mjs`, `tests/bdd/stubs/<name>/<ID>.json` for each
   level 3 or 4 dependency the feature calls, and `tests/bdd/adapters/old.mjs`
   or `tests/bdd/steps/common.mjs` only when this task holds them (Working in
   parallel). It reads the code behind every entry point and writes:
   - the feature in Japanese Gherkin, first tag `@id:<ID>`, one `ルール` per
     business rule, scenarios with their own `@id:<ID>-NNN`, boundary values
     as a `シナリオテンプレート` with `例` (4,999 and 5,000), a `# 元: path:line`
     comment above each scenario;
   - the steps, finding elements as a user does (`getByRole`, `getByLabel`,
     `getByText`), every ならば step checking with the `expect` of `../support.mjs` (the kit counts its calls), evidence with
     `evidence.shot` and friends, never branching on the side;
   - `@元で未確認` only where the old system cannot run that scenario (state
     it in the scenario's description), `@手動` only where no automatic
     check is possible;
   - for what the system sends outside: the replies of level 3 and 4
     dependencies in `tests/bdd/stubs/<name>/<ID>.json`, `@推定` on scenarios
     that get level 3 replies, and 結果 steps that check what was sent with
     `outside.calls(name)` and `outside.mails(name)` of `../support.mjs`;
   - for signing in: the kit's step 「前提 「営業担当」としてログインしている」
     and `signIn` in `adapters/old.mjs` as design.md ログインの扱い says;
   - `@推定` where an expected result rests on what cannot be read (an
     outside API's logic, a library without source), and a description under
     every `@推定` and `@元で未確認` scenario saying what was guessed or why
     it cannot run;
   - for behavior that depends on the date: the kit's step
     「前提 今日は 2026年12月29日 である」 (or 現在は … 23:59 である) and
     `setNow(date)` in `adapters/old.mjs` as design.md 日時の扱い says;
   - in its report: the questions only the business side can answer, and the
     behaviors it saw but could not turn into scenarios.
2. **Checker and reviewer tasks**, at the same time. Give the checker the
   feature folder, the step file and the entry points, never the analyst's
   report or lessons.md. It writes `migration/.work/<ID>/check.md`: branches
   and rules of the code with no scenario, scenarios the code does not
   support, steps that check nothing. Give the reviewer the feature folder,
   the step file, glossary.md and lessons.md for the scenario review
   (`migration/.work/<ID>/review-scenarios.md`). Give the findings of both
   to one analyst fix task, then have each recheck what changed (the
   reviewer once, `review-scenarios-2.md`). After two checker rounds on the
   same finding, put it to the person.

## 4. Run on the old system

Run `node "<kit>/scripts/bdd.mjs" run old --base <address> --reset "<reset
command>" --feature <ID>` with the values from design.md; add `--start "<start
command>"` when design.md gives one (the kit starts the old system, waits for
it and stops it). Without a start command, ask the person to start the test
copy in their own terminal first: never start a server in the background
yourself. It is a test copy, never production. Before the first run, run the
create script of design.md テスト用のデータベース once (it is safe to run
again); when it fails, give its output to the design analyst, not the
person, unless it needs something only the person has (a password, a
database server to be installed).

- When every scenario fails the same way before reaching the system (the
  browser does not start, the address does not answer, a reset command
  fails), that is the environment, not the scenarios: tell the person what
  the run printed, run the environment check, and do not give it to an
  analyst. A start that did not answer in time may need `--wait-seconds 180`
  (a first build downloads its dependencies).
- A failed scenario means **the scenario or its step is wrong**: the old
  system is the reference and is never changed. Give the failures (the
  printed lines and the record's messages) to one analyst fix task, then run
  again. Never weaken a ならば to make it pass: if the old system really does
  something else, the scenario must say what it does.
- If a scenario still fails after two rounds, start one reviewer task for
  the stuck review (the printed lines, the record, the scenario, its steps,
  `adapters/old.mjs` and the code behind it;
  `migration/.work/<ID>/review-stuck-old.md`) and give its finding to the
  third round. If it still fails after three rounds, ask the person (an R
  question in migration/questions.md, Asking the person item 6) whether it
  is `@元で未確認` (cannot run here, the review shows it as unchecked) or
  `@手動`.
- How far this goes depends on the hearing (kit.json `oldSystem`). With
  `partly`, the scenarios of what design.md lists as not runnable are
  `@元で未確認` from the start, without three rounds. With `none`, `run old`
  refuses, every scenario is `@元で未確認` with its reason, `gaps` checks
  only that, and the review page and finish.md say that everything was read
  from the code; the checker task matters most then, so give its findings
  full rounds. If a copy runs later, the person says so, record it with
  `setup.mjs --old-system runs --apply`, and run the features on it.

When the feature calls a level 2 dependency, run old once with `--record`
first: the kit sends those calls to the test environment and keeps the
answers in `tests/bdd/stubs/<name>/<ID>.recorded.json`; then run old again
without it, so that the scenarios pass on the recordings both systems get.
Recording is never done after the review.

When every scenario passes, run `node "<kit>/scripts/bdd.mjs" gaps <ID>`. The
kit records on every run, without the steps asking, the screens and requests
each scenario went through and the checks (`expect`) each step made. `gaps`
lists the feature's entry points from plan.md that no scenario reached on the
old system (by address and method), 結果 steps that checked nothing (they
pass on any system), calls to an outside system nothing answered, and
scenarios without `@推定` that got answers not from the real system (level 3
replies, or a reply file, a step or another call's recording for a level 1
or 2 one). Give them to one analyst fix task, run old again, and run
`gaps` until it is clean. An entry that is not an address (a batch, a mail
received) is listed with `?`: you or the checker confirm a scenario covers it.
So is an address the old system cannot run (IE mode, ActiveX) when an
`@元で未確認` or `@手動` scenario names it in its description.
An entry that truly belongs to another feature moves there in plan.md, which
the person approves again.

When design.md says how to read the data (a test database), the analyst also
writes `snapshot()` in `adapters/old.mjs`: an async function returning
`{ table: [rows] }` with only the columns both systems must keep the same (no
times, no generated numbers). The kit calls it after the reset and after each
scenario and records what changed, so that the new system can be compared on
data the steps do not check.

## 5. Business review

1. Run `node "<kit>/scripts/bdd.mjs" review <ID>` (it refuses while a
   scenario has not passed on the old system as it is now, and repeats what
   `gaps` still finds). The page draws the screens the scenarios went through
   on the old system, for the whole feature and for each scenario. Give the person
   the HTML path and tell them how to send it: a shared folder or Teams (mail
   often drops .html attachments); the reviewers save it, open it in Edge or
   Chrome, answer each scenario, and send back the exported .json or the
   copied text in a mail.
2. When answers come back, run `node "<kit>/scripts/bdd.mjs" import <files or
   folder>`, then `node "<kit>/scripts/bdd.mjs" agree <ID>`. It lists what
   stands in the way. For each scenario (each ask is an R question in
   migration/questions.md, asked together, Asking the person item 6):
   - 「変えたい」: ask the person, with the comment, whether the scenario
     misread the old system (an analyst corrects it, it runs on the old system
     again, and the reviewers see it again) or the business wants a change
     (the scenario gets `@変更`, its description keeps what the old system
     does, and the decision goes in plan.md 決めたこと).
   - 「使っていない」: ask the person whether to drop the scenario (write it
     in 決めたこと) or keep it.
   - 「分からない」: ask the person who else can answer.
   After any change, run the old system again and make a new page. Earlier
   「このままでよい」 answers on unchanged scenarios still count while the
   feature's tests are unchanged; when its steps or a shared file changed, the
   new page asks those scenarios again too (and says why).
3. If `agree` says the tests changed after the review, the safe path is to run
   old, make a new page and ask again. Only when the person read the change
   and says it checks no less, run `agree <ID> --tests-changed-after-review`.
4. **Reopening an agreed feature** happens only when the person decides it
   (a misread found later): run `node "<kit>/scripts/bdd.mjs" reopen <ID>`; the
   feature goes through steps 3 to 5 again.

## 6. Build the new system

Before the first feature: one implementer task, which says that it builds the
skeleton, builds the **skeleton** of the new system from design.md: the build files, the shared configuration, the
database schema (with the person's naming rule and the listed exceptions,
such as the framework's session tables), the start and reset commands of
design.md 新しいシステムの動かし方, and the create and reset scripts of
design.md テスト用のデータベース for the new system (its own `_spec_relay`
database with the mark; the reset script checks both). After the skeleton,
run that create script once before the first `run new`, as for the old
system. Then, for a feature whose status says "implement":

1. **Implementer task.** Give it the feature folder, the steps, the run
   record of the old run (`migration/runs/old/<ID>.json`), design.md,
   lessons.md, the code behind the entry points, and the paths it may write:
   its module under the target root, and `tests/bdd/adapters/new.mjs` and
   `tests/bdd/paths.json` when it holds them (one implementer at a time; see
   Working in parallel). `adapters/new.mjs` gets the twin of every function
   in `adapters/old.mjs`, `snapshot()` included, with the same table and column
   names; `paths.json` lists every path the new system changed, form targets
   and redirects too, so that the runs compare screen by screen. `setNow`
   gets its twin too, and the new system reads its clock through something a
   test can set; `signIn` gets its twin, with a test-only way in when
   design.md ログインの扱い says so; in its test settings it calls the outside systems at the
   addresses of tests/bdd/stubs.json. It never changes the feature files, the steps,
   `adapters/old.mjs` or anything else in `tests/bdd/`: they are what the
   business agreed to. A change the skeleton needs (a shared table, a build
   setting) goes in its report, and you give it to the task that holds the
   skeleton.
2. Run `node "<kit>/scripts/bdd.mjs" run new --base <address> --start "<start
   command>" --reset "<reset command>" --feature <ID>`. Give failures, and
   the system log the run names when there is one, to one implementer fix
   task, then run again. When the same scenario fails after two rounds, a
   reviewer's stuck review (`migration/.work/<ID>/review-stuck-new.md`)
   comes before the third. If the implementer
   reports that a scenario cannot pass without changing it, that is a
   question for the person (an R question in migration/questions.md, Asking
   the person item 6), not a change it may make.
   When every scenario passes, one reviewer task reviews the feature's new
   code (implementation review: the module, `adapters/new.mjs`,
   `paths.json`, design.md, lessons.md and the old code behind the entry
   points; `migration/.work/<ID>/review-new.md`). Give its findings to one
   implementer fix task, run new again until every scenario passes, then
   start one recheck reviewer (`review-new-2.md`) as Reviews at the
   checkpoints says.
3. Run `node "<kit>/scripts/bdd.mjs" check <ID>`. It names
   `adapters/new.mjs` and `paths.json` every time: show the person their
   current content in a few lines (an adapter only translates where data is;
   a function there that decides a result would let any system pass) and ask
   them to confirm.
4. `check` also lists where the new system went another way than the old one
   where the steps do not look: other screens, other requests, other data
   changes. Run `node "<kit>/scripts/bdd.mjs" compare <ID>`: it writes
   `migration/runs/compare/<ID>.html` with both runs side by side and the last
   screens compared pixel by pixel. Give each difference to the implementer
   unless it is meant (a path missing from paths.json is a paths.json fix; a
   new look is what design.md 画面の見た目 allows); ask the person about the
   ones you cannot place (R questions in migration/questions.md), and show them the page when the look matters. The
   feature is done when check passes, the differences are fixed or the person
   called them meant, and they confirmed the adapter.
5. When the old system has DDL, run `node "<kit>/scripts/bdd.mjs" ddl --new
   <the new schema: its migration folder or a dump of the test database>`
   after any schema change. It compares table names, column names and column
   counts with the old DDL (「DDL のファイル：」 in survey/database.md); only
   the exceptions in design.md's データベース table may differ. Give the rest
   to the task that holds the schema.

## 7. Finish

When `bdd.mjs status` shows every feature done: run every feature on the new
system at once (`run new` without `--feature`), so that a feature built later
did not break an earlier one. Then run `node "<kit>/scripts/bdd.mjs" finish`
(with `--new <the new schema>` when the old system has DDL). It checks the
approvals, every agreement, that one run passed them all, what `gaps` finds,
the differences beyond what the steps check (`compare`) and the database
names, and writes `migration/finish.md`. Give a failure to the task that
holds it and run again. Differences are the person's to decide: open
`bdd.mjs compare <ID>` with them, fix the ones not meant, and only when they
say the rest are meant run `finish --accept-differences` (never on your own;
the accepted ones stay in finish.md and runs/finish.json). One checker task then reads the `@変更` and
`@元で未確認` scenarios of all features together for contradictions (two
features deciding the same rule differently) and writes
`migration/.work/finish-check.md`; ask the person
about each one it finds (R questions in migration/questions.md, at once). Show the person finish.md: the `@手動` scenarios are
theirs to check, and the differences left and the decisions are theirs to
confirm. Suggest a commit.

## Lessons

A migration runs over many sessions, and no one remembers the last one. When
the person corrects work in a way that could happen again in another feature,
write it once in `migration/lessons.md`.

1. **Only the person's word.** Show the exact line and write it when they
   agree, right away, before the next task it should reach.
2. **Never a rule change.** A lesson never contradicts an agreed scenario,
   design.md or these rules, and never changes behavior (that is an `@変更`
   with the business's answer).
3. **Shape.** Headings `## Reading the code`, `## Scenarios` and
   `## Implementation`, then one line per lesson: the rule, then where it came
   from in parentheses. Keep it short.
4. **Who reads it.** Analysts, implementers and reviewers, and you after
   every compaction. Never the checker.

## Progress in the TODO list

Keep the host's TODO list in step with `bdd.mjs status`: one item per step 0
to 2, and per feature one item for its next step. The TODO list shows progress
only: a ticked item is never the person's approval.

## When something stops

When a command, a script or the kit's hook stops you, tell the person what it
said, what it means, and what you recommend, then wait. Never work around it:
never edit the kit, `migration/kit.json`, `migration/approvals.json`,
`migration/runs/` or `migration/review/`, never write a run record or an
agreement by hand, and never skip the old run, the review or the new run,
even when asked. If the person insists on skipping, explain that the scenario
would no longer be a checked specification and offer what the kit allows
(`@元で未確認`, `@手動`, a draft page with `review --draft`).

## Status and resuming

After a compaction or in a new session: re-read this skill, run the
environment check, run `node "<kit>/scripts/bdd.mjs" status`, read
lessons.md, and continue with the first step it names. When that step has a
review checkpoint (the survey before its questions, the design before its
choices, the current feature's step 3 or step 6), look for its review file
and its `-2` recheck under `migration/.work/`. A missing file (another
machine, a cleaned folder) means that review still has to run, unless the
person said to skip it; when you cannot tell whether its fixes were made,
run the recheck. Never review again a step `status` shows as passed, and
never a checkpoint of an agreed or done feature. Tell the person in one or two lines where the
migration stands.
