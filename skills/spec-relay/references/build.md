> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 6. Build the new system

Before the first feature: one implementer task, which says that it builds the
skeleton, builds the **skeleton** of the new system from design.md: the build files, the shared configuration, the
database schema (with the person's naming rule and the listed exceptions,
such as the framework's session tables), the start and reset commands of
design.md 新しいシステムの動かし方, and the create and reset scripts of
design.md テスト用のデータベース for the new system. Give the task the absolute
paths of the kit's docs/DATABASE.md and templates/test-db/. After the skeleton,
run that create script once before the first `run new`, as for the old
system. Then, for a feature whose status says "implement":

1. **Implementer task.** Give it the feature folder, the steps, the run
   record of the old run (`migration/runs/old/<ID>.json`), design.md,
   lessons.md, the code behind the entry points, and the paths it may write:
   its module under the target root, `tests/bdd/adapters/new/<ID>.mjs`, and
   the shared `tests/bdd/adapters/new.mjs` and `tests/bdd/paths.json` when it
   holds them (one implementer at a time; see
   [Working in parallel](parallel.md)). Every function of `adapters/old.mjs`
   gets its twin in `adapters/new.mjs`, and one of `adapters/old/<ID>.mjs` in
   `adapters/new/<ID>.mjs`, `snapshot()` included, with the same table and
   column names; `paths.json` lists every path the new system changed, form targets
   and redirects too, so that the runs compare screen by screen. `setNow`
   gets its twin too, and the new system reads its clock through something a
   test can set; `signIn` gets its twin, with a test-only way in when
   design.md ログインの扱い says so; in its test settings it calls the outside systems at the
   addresses of tests/bdd/stubs.json. It never changes the feature files, the steps,
   the old adapter or anything else in `tests/bdd/`: they are what the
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
   question for the person (an R question in migration/questions.md,
   [Asking the person](asking.md) item 6), not a change it may make.
   When every scenario passes, one reviewer task reviews the feature's new
   code (implementation review: the module, `adapters/new.mjs`,
   `adapters/new/<ID>.mjs`, `paths.json`, design.md, lessons.md and the old code behind the entry
   points; `migration/.work/<ID>/review-new.md`). Give its findings to one
   implementer fix task, run new again until every scenario passes, then
   start one recheck reviewer (`review-new-2.md`) as
   [Reviews at the checkpoints](reviews.md) says.
3. Run `node "<kit>/scripts/bdd.mjs" check <ID>`. It names
   the new system's adapter files and `paths.json` every time: show the person their
   current content in a few lines (an adapter only translates where data is;
   a function there that decides a result would let any system pass) and ask
   them to confirm.
4. `check` also lists where the new system went another way than the old one
   where the steps do not look: other screens, other requests, other data
   changes. Run `node "<kit>/scripts/bdd.mjs" compare <ID>`: it writes
   `migration/runs/compare/<ID>.html` with both runs side by side and the last
   screens compared pixel by pixel. Give each difference to the implementer
   unless it is meant (a path missing from paths.json is a paths.json fix).
   What design.md already changes on purpose and what you cannot place both
   go to the person: R questions of 分類 新旧の差, with the `differenceId` of
   `bdd.mjs decision list <ID>` and the compare page in 根拠, and the look
   shown when it matters. After the fixes, run `run new` and `check` again (a
   changed adapter or paths.json cancels a record made before it); then record
   each difference they called meant with `bdd.mjs decision import` ([Finish](finish.md) item 4 has the file's
   shape), so that nobody is asked again at the finish. The feature is done
   when check passes, every difference is fixed or recorded as meant
   (`decision list` shows no 未承認), and they confirmed the adapter.
5. When the old system has DDL, run `node "<kit>/scripts/bdd.mjs" ddl --new
   <the new schema: its migration folder or a dump of the test database>`
   after any schema change. It compares table names, column names and column
   counts with the old DDL (「DDL のファイル：」 in survey/database.md); only
   the exceptions in design.md's データベース table may differ. Give the rest
   to the task that holds the schema.
