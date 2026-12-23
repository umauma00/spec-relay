> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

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
said, what it means, and what you recommend, then wait; the core's rules say
what is never worked around. If the person insists on skipping a run or the
review, explain that the scenario would no longer be a checked specification
and offer what the kit allows (`@元で未確認`, `@手動`, a draft page with
`review --draft`).

## Status and resuming

After a compaction or in a new session, do what the core
[SKILL.md](../SKILL.md) lists for it (re-read, environment check,
`bdd.mjs status`, lessons.md; [setup.md](setup.md) when the check found
something), then continue with
the first step it names. When that step has a
review checkpoint (the survey before its questions, the design before its
choices, the current feature's step 3 or step 6), look for its review file
and its `-2` recheck under `migration/.work/`. A missing file (another
machine, a cleaned folder) means that review still has to run, unless the
person said to skip it; when you cannot tell whether its fixes were made,
run the recheck. Never review again a step `status` shows as passed, and
never a checkpoint of an agreed or done feature. Tell the person in one or two lines where the
migration stands.
