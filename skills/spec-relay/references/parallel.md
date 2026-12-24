> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## Working in parallel

You keep your context for the person, the commands and the plan; subagents
read the code and write the files.

- **Who does what.** `spec-relay-analyst` writes survey files, scenarios,
  steps and the old adapter. `spec-relay-checker` checks an analyst's work
  against the source code and writes only its verdict file.
  `spec-relay-reviewer` reviews finished work at the checkpoints
  ([Reviews at the checkpoints](reviews.md)) and writes only its review file.
  `spec-relay-implementer` builds the new system. Delegate also a single task
  that reads many files to write a few lines. A change whose text you already
  know, in one file, is yours. What a script can compute is the script's.
- **At once.** Run up to `parallel` (migration/kit.json) subagents at once,
  each with its role's model and effort ([Models of the subagents](models.md)). Start the
  next ready task as soon as one returns.
- **One writer per file.** Give every task the exact paths it may write, and
  never give two running tasks the same path. Scenario tasks of different
  features write different folders, their own step files
  (`tests/bdd/steps/<ID>.mjs`) and their own adapter files
  (`tests/bdd/adapters/old/<ID>.mjs`, for implementers `adapters/new/<ID>.mjs`).
  Shared files (`tests/bdd/steps/common.mjs`, `tests/bdd/adapters/old.mjs`,
  and for implementers `adapters/new.mjs` and `paths.json`) are given to one
  task at a time. The first feature settles the shared steps and the shared
  old adapter, alone; once a review page exists, a later feature writes what
  it needs in its own files, even a step or a function another feature has
  too. It asks for a change to a shared one only when it cannot work without
  it, and that change is the person's decision.
- **Run after the wave.** Run `bdd.mjs` only when no task is writing a
  feature file or a shared file: a half-written feature file stops every run.
- **What every task names.** The settings (`migration/kit.json`), the survey
  files it needs, `migration/design.md` once approved, `migration/lessons.md`
  (analyst, implementer and reviewer, never the checker), the absolute path of
  the kit's docs/DATABASE.md for any task that writes or fixes a script of the
  test database, the files to read,
  the files to write, and what to return.
- **Never assign** a path under the source root, `migration/kit.json`,
  `migration/approvals.json`, `migration/runs/`, `migration/review/` or
  `migration/lessons.md`, and never a file of an agreed feature (its feature
  folder or its own steps) unless the person decided to reopen it (step 5). A
  shared file of `tests/bdd/` changes only when the person agrees that every
  feature goes through the old run and the review again.
- **Subagents never run `bdd.mjs`.** You run every `bdd.mjs` command and give
  the subagents what it printed.
