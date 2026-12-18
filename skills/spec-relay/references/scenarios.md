> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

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
   or `tests/bdd/steps/common.mjs` only when this task holds them
   ([Working in parallel](parallel.md)). It reads the code behind every entry point and writes:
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
