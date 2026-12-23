> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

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
  question in migration/questions.md, [Asking the person](asking.md) item 6) whether it
  is `@元で未確認` (cannot run here, the review shows it as unchecked) or
  `@手動`.
- How far this goes depends on the hearing (kit.json `oldSystem`). With
  `partly`, the scenarios of what design.md lists as not runnable are
  `@元で未確認` from the start, without three rounds. With `none`, `run old`
  refuses, every scenario is `@元で未確認` with its reason, `gaps` still checks
  for a ならば, and the review page and finish.md say that everything was read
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
reports `NO_OUTCOME` for any scenario without a ならば, even one marked
`@手動`. At this stage it checks counts only for examples run on the old
system. No run on the new system is needed yet. Missing or invalid `checks`
or a count of steps that does not match (including the background) give
`CHECKS_UNKNOWN`. A 結果 step (including each かつ after a ならば) with no
`expect` call gives `NO_ASSERTION`.

`gaps` also lists the feature's own entry points from plan.md that no scenario
reached on the old system (by address and method), calls to an outside
system nothing answered, and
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
