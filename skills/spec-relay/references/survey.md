> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 1. Survey: map the old system

Goal: every entry point of the old system is known and has one owner,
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
   When the person opted into source analysis (`migration/analysis/config.json`
   exists), run `bdd.mjs inventory scan` and use its conditions and possible
   side effects as material for the survey and the scenarios; the scan never
   rewrites `inventory.md`, which stays the person's entry-point list
   (docs/INVENTORY.md).
   解析を使う場合は対象範囲と高リスク指定を人と確認する。未対応言語・解析失敗を調べ、
   `bdd.mjs status --json` の未割当候補を先に整理し、人に分類を提案する。
3. **Check the inventory.** One checker per folder group: entry points the
   inventory missed or misdescribed, written to
   `migration/.work/survey/check-<n>.md`. Give the findings to one analyst
   task that corrects inventory.md, then check what it changed. One more
   checker searches again for every row of runtime.md that says なし or
   分からない (other words, other folders, the settings per environment);
   what it finds goes to a new analyst task that corrects runtime.md.
4. **Draft the plan.** One analyst writes the 機能 table of `migration/plan.md`:
   one row per feature (`順番`, `ID`, `機能`, `コンテキスト`, `入口`), shared
   parts first. Write each inventory entry in backticks in `入口` for the
   one feature responsible for it. For each other feature that shares it,
   write it the same way in the optional last column, `参照入口`. Delete the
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
   the questions together ([Reviews at the checkpoints](reviews.md), survey review); the
   analyst fixes what it finds. Then run the checker pass and ask them as in
   [Asking the person](asking.md) item 6, and write the answers into the file yourself. Record the old system's answer with `setup.mjs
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
