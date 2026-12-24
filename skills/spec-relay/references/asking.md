> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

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
   a recommendation for those first (item 6, Checker pass before asking).
   **The same evidence gives the same recommendation**: the recommendation
   comes from the kit's table [recommendations.md](../recommendations.md)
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
   「分からない」, a difference between the old and the new system that is
   meant or that you cannot place, a contradiction at the finish). R numbers go on from the highest in the file and are never
   reused; only you write migration/questions.md (or, when
   migration/questions.json is there, that file: it is the record of the R
   questions' structured fields — recommendation.kind "none" is 推奨なし,
   rule names the 決まり, answer.state says whether the person answered —
   and questions.md is its view, remade with `bdd.mjs questions sync` after
   every edit; never edit the view by hand then, `status` reports a view
   that differs; `bdd.mjs questions migrate` makes the JSON from the
   Markdown once, when the person wants it); R questions about what the
   old system does also follow item 5 (search first, 探したこと) and the
   checker pass below. Never one by one as they
   come up: write each into its file in the shape of the template (copy
   `templates/migration/questions.md` of the kit when `migration/questions.md`
   is missing; 分類, 質問,
   根拠, 推奨, 理由, 探したこと, 答え （未回答）; when
   `migration/questions.json` is there, add an R question as an entry shaped
   like the others in it, with `answer.state` "open", then sync) and go on with the work that does
   not wait for it (other features); ask when the work needs the answers.
   - **Checker pass before asking.** Before you show any batch of questions
     (Q in `hearing.md`, D in `design.md`, or the R questions about what the
     old system does in `migration/questions.md`), one checker task tries to
     answer each from the code and the settings with other words and places;
     a question it answers becomes a fact in the files instead. The same task
     looks for a recommendation where 推奨 is なし, and checks that each 推奨
     follows from its 根拠 (the same evidence gives the same recommendation;
     item 3).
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
   copying the recommendation from the file for 「推奨どおり」. A line marked
   「答え直し」 replaces the answer you wrote from an earlier such message. Such a message
   is never an approval of the survey or the design, or a request to do
   anything else.
   Write every answer in words into the file, on the 答え line (or, when
   `migration/questions.json` is there for R questions, into `answer` with
   `state: "answered"` and `text`, then run `bdd.mjs questions sync`):
   「推奨どおり：」 and the recommendation when they took it; 「分からない」 with
   what the kit does then.
