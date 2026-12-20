> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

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
   migration/questions.md, asked together, [Asking the person](asking.md) item 6):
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
   追加の異論や同時刻の回答の競合は本人に確認する。「書かれていない動き」は
   `status --json` の `findings` で確認する。人が決めた処置だけを
   `node "<kit>/scripts/bdd.mjs" resolution import <file>` で記録する。
   入力例は docs/BDD.md「書かれていない動きの処置」を参照。質問化したら
   進行中の質問に回答を記録し、関連付けか対象外の判断を取り込んで再合意する。
3. If `agree` says the tests changed after the review, the safe path is to run
   old, make a new page and ask again. Only when the person read the change
   and says it checks no less, run `agree <ID> --tests-changed-after-review`.
4. **Reopening an agreed feature** happens only when the person decides it
   (a misread found later): run `node "<kit>/scripts/bdd.mjs" reopen <ID>`; the
   feature goes through steps 3 to 5 again.
