> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## Reviews at the checkpoints

A reviewer (`spec-relay-reviewer`) reads finished work with a clean context
before it goes to the person, the business reviewers or the next step, so
that they meet fewer mistakes. It is not the checker: the checker compares
scenarios with the code; the reviewer judges a whole piece of work as its
next reader will.

- **The checkpoints**, each named in its step's reference file: the survey with its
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
  to the person, with the reviewer's evidence and your recommendation
  ([Asking the person](asking.md)). Then start one new reviewer to recheck what changed: one
  recheck per checkpoint. Every `必須` finding the recheck lists, still open
  or new, goes to the person; its `推奨` findings are listed to the person in
  one line and do not hold the work up. When you show the work to the person, say in one
  line what the review found and what was fixed.
- **A stuck review that blames an agreed scenario** (step 6): only the
  person can decide to change it; tell them, with the evidence, and run
  `bdd.mjs reopen` only when they decide it (step 5).
