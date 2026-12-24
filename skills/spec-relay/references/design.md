> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 2. Target design: how the new system is built

One analyst drafts `migration/design.md` (and the old system's scripts under
`migration/scripts/` when a start or reset command needs one) from the
approved survey and the old code and settings themselves: the survey is a
map, so for every section the analyst reads the old files it needs. Whatever
the old system does is kept: the analyst writes it as the design, not as a
choice. What only the person can decide (the day of the switch, a change
they may want, a business intent) goes into design.md 「設計の質問」 in the
same shape as the questions after the survey, each with its recommendation,
evidence and 探したこと. Design questions are numbered D1, D2, ... (the
survey's are Q1, Q2, ...). In this order:

1. The analyst writes the draft and its questions.
2. One reviewer task then reviews the draft against the survey and the old
   code (design review), and the analyst fixes what it finds.
3. The checker pass on the questions ([Asking the person](asking.md) item 6),
   then you ask them all at once.
4. You write the answers in, and an analyst task writes what follows from them.
5. The person reads design.md and approves it (`approve design` refuses
   unanswered questions).

Give every analyst task here the absolute path of `<kit>/docs/DATABASE.md`.
When the database is PostgreSQL, SQL Server or MySQL and the repository has no
way of its own to build and reset it, copy the kit's example first, yourself,
for the analyst to fill in (`migration/scripts/` must not have the files yet), with two commands:
`New-Item -ItemType Directory -Force migration/scripts`, then
`Copy-Item "<kit>/templates/test-db/<product>/*.ps1" migration/scripts/`.
A copy keeps the BOM that Windows PowerShell 5.1 needs to read the Japanese in
them; a file an agent writes anew has none.

The sections:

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
  reset data. The rules are in docs/DATABASE.md テスト用のデータベース and
  リポジトリの仕組みを呼ぶとき; this section says, for each system: where
  (the answer after the survey), the database's name (it ends with
  `_spec_relay`; `approve design` refuses another), the create script, the
  reset script that `--reset` calls before each scenario, which of the
  repository's own ways they call, what the initial data is made of (never
  personal data), and how the system under test is pointed at the database
  for the tests only (a copied settings file or environment variables;
  passwords only in environment variables). The old system's scripts are
  under `migration/scripts/` and the design analyst writes them; the new
  system's are under the target root and the skeleton implementer writes
  them. Write なし（DB を使わない） when a system has no database.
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
