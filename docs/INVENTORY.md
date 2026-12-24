# 旧コードの条件式と副作用候補の抽出（inventory）

旧コードの構文木を読み、条件分岐（`if`・三項演算子・`switch` のケースなど）と、外部への書き込みや送信の候補箇所を列挙します。目的はシナリオの抜け（年末年始の境界を試していない、注文後のカートの状態を見ていない、など）を探す材料を出すことです。構文木から得た比較演算子や関数名は業務仕様を確かめる手がかりであり、業務の判断は人が行います。

`migration/survey/inventory.md` は人が作る入口一覧のままで、解析のたびに書き換わることはありません。解析結果は開発者と照合担当が使います。

## 導入

解析は任意です。設定がなければ従来の手順のまま動きます。使う場合は、移行先のリポジトリで次を実行します（`$kit` はキットの絶対パスを入れた PowerShell 変数です）。

```powershell
node "$kit/scripts/bdd.mjs" inventory init
npm.cmd ci --prefix migration/.local/analysis --ignore-scripts --no-audit --no-fund
node "$kit/scripts/bdd.mjs" inventory scan --json
```

- `inventory init` は設定のひな形（`migration/analysis/config.json`）と依存ファイル（`migration/.local/analysis/package.json`・`package-lock.json`）だけを作ります。依存の取得は明示した `npm ci` に限定し、`init` は自動取得しません。PowerShell では実行ポリシーのため `npm.cmd` と打ってください（[WINDOWS.md](WINDOWS.md)）。
- 既存の設定や、キットの版と異なる依存ファイルは上書きしません。異なる版がある場合は、どかしてから `inventory init` を再実行する手順を表示します。
- `migration/.gitignore` への `.local/`・`.work/` の追記は `inventory init` と `bdd.mjs init` のどちらでも保証されます。
- `setup.mjs` と `doctor.mjs` は、設定がある場合だけ、欠けているものと復旧コマンドを表示します。

## 依存の隔離

キット本体は Node.js 標準機能だけで動く構成を維持します。解析器（Tree-sitter のビルド済み WASM）は導入先の `migration/.local/analysis/` に隔離し、`inventory scan` の実行時だけ読み込みます。`tests/bdd/package.json` には追加しません。解析依存がない状態でも `status`・`review`・`run`・`finish` など既存のコマンドは起動でき、解析器やルールの更新でテストの固定値（`testsLock()`）は変化しません。キットのリポジトリにある同じパッケージの `devDependency` は、キット自身のテスト専用です。

依存は `@vscode/tree-sitter-wasm@0.3.1` の1つに固定しています。実 tarball（24ファイル、MIT、Microsoft）を確認したところ、`wasm/` には bash・c-sharp・cpp・css・go・ini・java・javascript・php・powershell・python・regex・ruby・rust・tsx・typescript の文法が同梱されていました。対応する8言語（PHP・Java・C#・JavaScript・TypeScript・Python・Go・Ruby）と TSX はすべて同梱範囲で、C# も含まれます。PHP は単一の文法（HTML 混在用）のみで、純 PHP 用の `php_only` はありません。追加依存は不要です。

## 設定（migration/analysis/config.json）

`sourceRoot` と `targetRoot` は `migration/kit.json` から取得し、ここでは二重に指定しません。

```json
{
  "version": 1,
  "mode": "warn",
  "encoding": "utf-8",
  "include": ["."],
  "exclude": ["vendor", "node_modules", "dist"],
  "requiredExtensions": [".php"],
  "maxFileBytes": 2097152,
  "rules": [
    {
      "id": "shop.warehouse",
      "language": "php",
      "callee": "tell_warehouse",
      "category": "warehouse.request"
    }
  ]
}
```

| 項目 | 意味 |
|---|---|
| `version` | 設定の版。現在は `1` |
| `mode` | `off`（解析を判定に使わない）・`warn`（`finish` で注意として出す）・`required`（鮮度と解析成功を `finish` の条件にする） |
| `encoding` | ソースの文字コード。既定 `utf-8`。`shift_jis`・`euc-jp` も指定できます。UTF-8 の BOM は除去して解析します |
| `include` / `exclude` | 対象はフォルダまたはファイルの完全な相対パス（glob ではありません）。フォルダは子孫を含みます |
| `requiredExtensions` | 解析済みファイルが1つ以上必要な拡張子。0件なら「条件なし、問題なし」にはならず未達になります |
| `maxFileBytes` | 1ファイルの上限。これを超えたファイルは診断に残し、完全解析の母数に入れません |
| `rules` | 案件固有の副作用ルール。言語と呼び出し表記の完全一致を優先し、同じ言語・呼び出しの競合や `id` の重複は設定エラーです |

対象は `sourceRoot` 配下の相対パスです。`sourceRoot` が `.` のときは `targetRoot`、`migration/`、`tests/bdd/`、`.git/` を必ず除外します。リンク・ジャンクションはたどらず、範囲外の指定（`../` など）は設定エラーです。パスはリポジトリ相対・区切り文字は `/` に統一し、大文字小文字は保持します。Windows で衝突するパスが両方ある場合は、片方を捨てずに診断します。

## 対応言語と抽出するもの

| 言語 | 拡張子 | 条件 | 呼び出し |
|---|---|---|---|
| PHP | `.php` | `if`・`elseif`・三項（省略三項含む）・`while`・`for`・`switch` のケース | 関数・メソッド・静的呼び出し |
| Java | `.java` | `if`・三項・`while`・`for`・`switch` のラベル | メソッド呼び出し |
| C# | `.cs` | `if`・三項・`while`・`for` | 呼び出し（NULL 条件呼び出し `?.` 含む） |
| JavaScript | `.js`・`.mjs`・`.cjs`・`.jsx`（JavaScript 文法） | `if`・三項・`while`・`for`・`switch` のケース | 呼び出し |
| TypeScript・TSX | `.ts`・`.tsx` | JavaScript と同じ（JSX 内の三項含む） | 呼び出し（型引数含む） |
| Python | `.py` | `if`・`elif`・条件式・`while` | 呼び出し |
| Go | `.go` | 初期化付き `if`・`for`・`switch` のケース | 呼び出し |
| Ruby | `.rb` | `if`・後置 `if`・`unless`・`elsif`・三項・`case` の `when` | 呼び出し（括弧なし含む） |

条件式は `all` / `any` / `not` / `compare` / `predicate` の木として保存し、比較の一覧を併記します。否定・評価順・短絡評価・括弧の構造は落としません。Python の `0 < x <= 5` は2つの比較に分解します。親条件の下にあるラムダや別関数の内部の比較は、外側の直接条件に混ぜません。例外処理（`catch`・`except`・`rescue`）は対応タグ付きで列挙します。

短絡評価の右辺にある呼び出しには、左辺の条件を関連付けます。たとえば `active && fetch("/orders")` の HTTP 候補には「`active` が真のとき」という guard が付きます。

未対応の構文は無言で0件にせず、件数と位置を診断で報告します。現在の未対応は C# の `switch`、PHP の `match`、Python の `match`、Ruby の `case/in`、Go の型 `switch` です。未対応の構文を含むファイルは、対応部分の候補は残しますが完全解析には数えず、`requiredExtensions` の充足にも使わず、状態は `incomplete` になります（`required` では完了を保留し、`warn` では注意として出します）。C# の `switch` を含む案件では、対応表で人が確認できるようになるまで `warn` で運用するか、対象を明示的に除外してください。

別名解決は初版の限界です。`const ship = fetch; ship("/orders")` や `import` の別名は、候補として数えず `alias-not-resolved` の診断で限界を表示します。

静的解析で原理的に見えない副作用もあります。ORM のダーティチェック（JPA・Entity Framework などが変更を検知して自動で保存する仕組み）、リフレクションや DI 経由の動的呼び出し、トリガー・ストアドプロシージャ側の書き込み、フレームワークのコールバックは候補に出ません。候補が0件でも「副作用がない」ことにはなりません。DB の状態は `state:` の観測とシナリオの「ならば」で確かめてください。

## 副作用候補の分類

候補には分類の根拠と確度が付きます。

| 根拠 | 確度 | 例 |
|---|---|---|
| `project-rule` | high | 設定の `rules` に一致した呼び出し（カテゴリはルール指定） |
| `api-name` | high | `fetch`、`http.Post`、`Files.writeString`、`file_put_contents`、`mb_send_mail`、`SaveChangesAsync` など既知の API 名 |
| `http-context` | medium | `file_get_contents` で HTTP 用の文脈（URL 文字列、`stream_context_create` の `http`）が確認できた場合のみ。通常のローカル読取は候補にしません |
| `sql-literal` | high | `mysql_query`・`->query`・`->prepare`・`ExecuteSqlCommand` などに、`INSERT`・`UPDATE`・`DELETE` などで始まる SQL の文字列を直接渡している場合。`SELECT` などの読み取りは候補にしません |
| `sql-unresolved` | low | `mysql_query($sql)`・`$st->execute()` のように、SQL が別の場所で作られている PHP の呼び出し。読み取りのこともあるので、元のコードで確かめます |
| `method-name` | medium / low | `repository.save`・`ExecuteNonQuery`・`executeUpdate`・`PostAsync` は medium。語尾だけの `save`・`send` は low |
| `ambiguous-name` | low | `cache.save` などメモリ内だけの可能性があるもの。DB 更新に確定しません |

カテゴリは `http.request`・`mail.send`・`file.write`・`db.write`・`process.exec`・`external.call` と、案件ルールのカテゴリです。名前だけで断定せず、理由付きの除外や案件ルールの追加で育てます。

## 出力と鮮度

- `migration/.work/analysis/scan.json`: 作業用の結果。条件木・呼び出し候補・診断を含みます。文字列リテラルの中身と、呼び出し引数の生の値は保存しません。`.work/` は Git 除外対象です。
- `migration/analysis/manifest.json`: 共有用の結果。版、対象ファイルのダイジェスト、解析器・文法・ルールの版、件数、候補 ID・位置・種別だけを保存します。生の引数・接続文字列・メール本文・条件式のテキストは含めません。記録には封印（ハッシュ）が付き、書き換えは `status` などが検出します。

候補 ID は言語・相対パス・クラスと関数の識別子・構文種別・正規化したトークン列から作るハッシュで、秘密のリテラルを含みません。空白やコメントの違いでは変わらず（`if(x>=5000)` と `if(x >= 5000)` は同じ ID）、演算子が変われば別 ID になります（`>=` と `>`）。文字列内部の空白や演算子は保持します。同一関数内で同じ候補が重なる場合は出現順と親の分岐を記録し、対応が曖昧なものは `ambiguous` とします。

同じ入力なら、時刻を除いて同じ結果を同じ並び順で出力します。書き込みは同一ディレクトリの一時ファイルを検証してから入れ替えます。出力先の祖先やファイル自体がリンク・ジャンクションの場合は、リンク先を壊さないよう書き込みを拒否します。ソースの追加・削除・内容、設定、ルール、文法の版が変われば結果は `stale` になります。時刻だけで一致は決めません。解析に失敗した場合は失敗を共有の `manifest.json` に記録し、以前の成功結果を最新扱いにしません（`.work/` を消したり別の環境で開いたりしても復活しません）。走査中にソースが追加・変更された場合も成功として封印しません。

再走査時の変更・削除・移動の照合と再対応候補の提示は、対応表と一緒に扱う次の工程（`inventory check`）の担当です。この工程では候補 ID・出現順・`ambiguous` を記録するところまでを行います。

`status` は設定がある場合に保存済みの解析状態（未実施・最新・`stale`・失敗・`incomplete`・件数・確認時刻）を表示します。通常の `status` はソース全体を読み直しません。`finish` は実ファイルから鮮度を再確認し、`mode: "required"` で結果がない・古い・失敗・`incomplete` なら完了を保留します。`warn` では注意として出し、`off` では判定に使いません（壊れた `manifest.json` も `required` のときだけ完了を止めます）。

## 終了コードと診断

| 終了コード | 意味 |
|---|---|
| `0` | 成功、または警告のみ |
| `1` | 要求した解析の未達（対象0件、`requiredExtensions` の解析済み0件、構文エラー、未対応構文など）。`mode` によらず、完全解析できなかったものがあれば `1` です。`mode` は `finish` での扱いだけを決めます |
| `2` | 使い方・設定・依存不足 |

`--json` の標準出力には JSON だけを出します。

主な診断コードは次のとおりです。空ファイル・未対応拡張子・無効な文字コード・サイズ超過・構文エラー・読み取り失敗・意図的な除外は区別します。構文エラーで壊れた範囲を回復しても、そのファイルは `partial` として完全解析の母数に入れません。

| コード | 意味 |
|---|---|
| `no-targets` | 対象ファイルが0件 |
| `missing-required-extension` | `requiredExtensions` の解析済みファイルが0件 |
| `unsupported-extension` | 未対応の拡張子 |
| `unsupported-syntax` | 未対応の構文（件数と位置付き） |
| `alias-not-resolved` | 別名解決の限界 |
| `syntax-error` / `partial` | 構文エラー。ファイルは完全解析に入らない |
| `empty-file` | 空ファイル（`__init__.py` のような目印。失敗にはせず、必須拡張子の充足にも数えません） |
| `parse-error` | そのファイルの解析が例外で終わった（他のファイルの走査は続けます） |
| `http-context-unresolved` | `file_get_contents` の文脈引数が変数経由などで、HTTP 用か確定できない |
| `invalid-encoding` | 指定した文字コードで読めない |
| `too-large` | `maxFileBytes` 超過 |
| `read-error` / `source-changed` | 読み取り失敗、解析中の変更 |
| `excluded` | 設定で意図的に除外 |
| `link-skipped` | リンク・ジャンクションをたどらなかった |
| `path-collision` | Windows で衝突するパス |
| `git-unavailable` / `not-git-repository` | git 追跡の検査ができなかった |

## 信頼境界

解析は導入先の `migration/.local/analysis/node_modules` のコードを実行するため、`inventory scan` の起動前と `doctor.mjs` で次を検証します。

- `git ls-files migration/.local/analysis migration/.work/analysis` が空であること（リポジトリに含まれたコードは実行せず、作業結果も混入させません。`.gitignore` は追跡済みファイルには効かないためです）。未追跡でも、否定パターンなどで実効的に除外されていなければ止めます。
- `migration/.local/analysis/package-lock.json` がキットの `templates/analysis/package-lock.json` と一致すること。
- 依存までの祖先と読み込む JS・WASM がリンク・ジャンクションでないこと（追跡検査の見えない場所にある実体を実行しません）。
- git リポジトリなのに git が使えず検査できない場合は、検査済みとは扱わず止めます（git のないただのフォルダでは診断を出して続けます）。

どれかが崩れていれば実行せず、復旧コマンド（`git rm -r --cached`、`inventory init` の再実行、`npm.cmd ci`）を表示します。

`migration/analysis/config.json` のモードと対象範囲（`mode`・`include`・`exclude`・`requiredExtensions`・上限・文字コードと、`kit.json` の `sourceRoot`・`targetRoot`）は調査承認の対象です。承認後に `required` を緩める、範囲を狭める、設定ファイルを消す、といった変更は調査の再承認が必要になります。案件ルール（`rules`）の追加・調整と解析結果そのものは承認対象に含めません。フック（既定は無効）は補助策で、エージェントによる設定・manifest の編集やフォルダごとの削除を止めます。封印と承認の限界は [SAFEGUARDS.md](SAFEGUARDS.md) と同じです。

## サンプルでの再現値

キットの受注サンプル（旧 PHP 4ファイル）では、標準ルールで条件式9件・副作用候補4件・解析エラー0件です。`tell_warehouse` の案件ルールを追加すると候補は5件になります。5件には倉庫関数の呼び出しと、その内部の HTTP 処理が含まれ、送信5回を意味しません。条件9件にはファイル存在確認なども含まれます。これは構文サンプルの検証で、実案件における検出率を表す数値ではありません。

## 条件と具体例の照合

`inventory scan` の後、照合担当が旧コードを独立に読み、業務上必要な例と根拠を提案します。人が機能ごとに `migration/analysis/features/ORD.json` のような対応表を作ります。設定と同じく、フックはエージェントによる編集を止めます。ファイル名は機能 ID を `safeName` で変換したものに `.json` を付けます。大文字小文字を無視した衝突と Windows の予約名は使えません。

次の候補名は説明用です。実際は `manifest.json` の候補の `id`（64桁）を入れます。

```json
{
  "version": 1,
  "feature": "ORD",
  "rules": [
    {
      "ruleId": "ORD.HOLIDAY",
      "candidateIds": ["配送案内の条件"],
      "decision": "test",
      "reason": "年末年始の配送案内が切り替わる",
      "cases": [
        {"caseId":"before","scenario":"ORD-004","inputs":{"日付":"2026年12月28日"}},
        {"caseId":"start","scenario":"ORD-004","inputs":{"日付":"2026年12月29日"}},
        {"caseId":"end","scenario":"ORD-004","inputs":{"日付":"2027年1月3日"}},
        {"caseId":"after","scenario":"ORD-004","inputs":{"日付":"2027年1月4日"}}
      ]
    },
    {
      "ruleId": "ORD.SHIP",
      "candidateIds": ["tell_warehouse の呼び出し", "内部の HTTP 呼び出し"],
      "decision": "test",
      "reason": "注文確定時の保存と出荷依頼を確認する",
      "cases": [
        {"caseId":"ship","scenario":"ORD-003","observations":["state:cart","state:orders","http:warehouse","mail:mail"]}
      ]
    }
  ]
}
```

- 版は `1`。規則 ID と候補 ID は全機能で、例の ID は機能内で重複させません。同じシナリオの同じ例を複数の規則で参照できます。候補の消滅・変更・重複や未知の候補 ID は `stale` です。再解析後に人が根拠を読み直します。
- どの判断にも空でない `reason` と1件以上の候補が必要です。`test` のみ `cases` が必要で、1例以上を指定します。`exclude` は判断者 `decidedBy` も必須で、判断の対象版は候補 ID に結び付きます。`manual`・`change`・`investigate` は未解決として残り、`required` では仕上げが止まります。`@手動`・`@変更` のシナリオで扱うと人が決めた候補は、最後に `decidedBy` と理由（そのシナリオの ID）を付けて `exclude` に変えます。未知の判断・シナリオ・項目（`verified` など）は設定エラーです。
- テンプレートでは `inputs` に入力列と値を文字列で指定します。通常シナリオでは省略します。期待文言・金額・回数は Gherkin の「ならば」と「例」だけに書きます。「ならば」だけで参照する結果列は `inputs` に指定できません（期待値で例を選ぶことになるため、設定エラーです）。同じ規則の中で同じ具体例を複数の必須例に数えることもできません（`duplicate-example`）。例の列をどのステップも参照していない場合は、結果ステップが置き換わったものとして `missing-outcome` になります。結果列を明示したい場合は任意の `outcomeColumns`（列名のみ。「ならば」での参照と非空を検証します）が使えます。
- 任意の `observations` には観測先を指定します。`write:` は書き込みメソッド（`POST`・`PUT` など）だけが対象で、`GET`・`HEAD`・`OPTIONS` は設定エラーです。パスは記録側と同じくパーセントエンコードとクエリの並びを正規化して照合するので、日本語パスもそのまま書けます。`state:cart` は実行後の `stateAfter.tables.cart`、`http:warehouse` と `mail:mail` は受け口別の `outside.calls` と `outside.mails`、`write:POST /complete.php` はブラウザーの `writeCounts` から数えます。HTTP は受け口全体の件数です。送信先パス・本文・金額はステップで検査します。同じテスト版の `stubs.json` に受け口があり、取得に成功した場合だけ空配列や取得済み一覧内のキー省略を0件と数えます。未取得は `not-observed`、取得失敗・不正な JSON 本文・全件集計のない記録打ち切りなどは `incomplete` です。

```powershell
node "$kit/scripts/bdd.mjs" inventory check ORD
node "$kit/scripts/bdd.mjs" inventory check ORD --json
```

結果は `migration/.work/analysis/coverage/ORD.json` に再生成します。手で編集しません。設定・封印済み解析結果・全対応表から作る `analysisLock` は `testsLock` と独立しています。解析や対応表だけを変更しても実行記録と業務合意は引き続き使えます。照合の証拠に使う実行記録は封印付きのものだけです（封印のない記録は、照合が使う項目が封印導入後のものなので、編集された記録として扱います）。旧側の実行記録には、その時点で見ていた解析の版（対象ファイルのダイジェストと候補 ID）が残ります。

| 判定 | 照合担当の次の作業 |
|---|---|
| `missing-example` / `ambiguous-example` | 入力に一致する行が0件なら例を追加し、複数なら入力列を追加する |
| `missing-outcome` | 展開した例の結果ステップがない。検査する結果を書く |
| `wrong-expectation` | 結果ステップが参照する列の欠落・空欄、または現行版の旧側で検査を実行した結果ステップの失敗。例・実際の表示・ステップ実装を確認する |
| `old-source-changed` | 旧側の実行後に、その規則の根拠ファイルが変わり、候補も変わった。候補 ID を付け替えても古い旧側の証拠は復活しないので、旧側を再実行する。コメントだけの変更や、候補が変わらない変更では証拠は保たれる |
| `not-run` → `old-confirmed` → `compared` | 現行版の同じ例で、各結果ステップの検査回数、実行全体の成功、指定した観測を確認する。旧側の次に新側を実行し、比較完了後も `differs` が真なら差の判断が必要 |
| `code-only` / `new-confirmed` | 旧側なし、`@変更`、`@元で未確認` では例と結果の記載を確認し、新側を実行する。新旧一致には数えない |
| `manual` | `@手動` でも例と結果の記載を確認する。自動実行・比較の対象外で、必須の自動検証は満たさない |

空でない案内の正誤は記載だけでは分かりません。旧側で結果検査が失敗しても原因が期待値にあるとは限りません。照合担当がステップの中身を読み、重要な検査には意図的に誤った実装を試してください。無関係な検査でも回数だけは増えます。

### 適用範囲と完了判定

人が `config.json` に任意の `highRiskCandidateIds`（小文字の16進64桁の候補 ID）と `requiredRuleIds`（例 `["ORD.HOLIDAY"]`）を指定できます。どちらも重複・空欄のない配列で、既定は空です。後者は規則の登録漏れ（`missing-rule`）も検出します。登録済みの全 `test` 規則を照合します。抽出の確度と業務リスクは別に扱います。どの機能にも割り当てていない候補（`unclassified`）は全体に残し、高リスク指定のないものをリスク未評価として別に数えます。リスク未評価は数千件になることがあるので、`status`・`gaps`・`finish` は件数だけを出します。一覧は `inventory check <ID> --json` の `findings` か `manifest.json` で見ます。

- 設定なし・`off` なら解析を使わない旨を表示し、従来の判定を維持します。
- `warn` は `gaps`・`status` に注意を表示し、`finish` で未解決の内容を報告書に残します。
- `required` では解析不備、必須規則の欠落、高リスク未分類、判断の再確認、例・検査・証拠の不足が残ると完了を保留します。未評価の候補は警告です。前回の `finish` の必須範囲から変更・解除すると `status` で知らせます。人が変更理由を案件の判断記録に残してください。

`inventory check` の終了コードは成功・警告のみが 0、必須の未達が 1、使い方や対応表の形式エラーが 2 です。

### シナリオの「元」との照合

シナリオの上に書く `# 元: old/confirm.php:5-10` を、解析が拾った条件と書き込みの一覧に機械で突き合わせ、**どのシナリオも触れていないもの**をファイルと行番号で挙げます。人の対応表は要りません。元のシステムを動かせなくても使え、対応言語なら言語ごとの道具も要りません。

```text
inventory: 「元」との照合 条件・書き込み 12件 シナリオが指す 5件 対応表で判断済み 0件 まとめて指しただけ 0件 どのシナリオも触れていない 7件（…）
inventory: 触れていない old/confirm.php：6行目
inventory: 触れていない old/lib.php：7行目 data_dir、31行目 delivery_note、…
```

- `inventory check <ID>` と `gaps <ID>` は、その機能のシナリオが「元」に挙げたファイルと、`survey/inventory.md` の「元のファイル」にある、その機能の入口のファイルを対象にします。ほかの機能のシナリオが指した条件は、触れたものとして数えます。`status` と `finish` は全体の件数だけを出します。全件は `inventory check <ID> --json` の `references` にあります。
- 書き方は `パス:行`、`パス:行-行`、`パス:関数()`、`パス:クラス::メソッド()` です。`、` で続けて書け（`old/a.php:5-10、20、old/lib.php:shipping()`）、`# 元:` の行を重ねることもできます。シナリオの上か、タグと `シナリオ:` の間に書きます（`ルール:` の上のものは読みません）。パスはリポジトリからの相対（元のフォルダーからの相対も読みます）です。条件は `if` などが始まる行、書き込みは呼び出しの行で数えるので、その行も含めて書きます。
- 1か所の指定が指す条件・書き込みが10件を超えると、どの条件のことか分からないため「まとめて指しただけ」とし、触れたことにはしません。パスだけを書いたときも同じ数え方です。範囲を分けて書きます。
- 読み取れない書き方、見つからないファイル・行・関数名、名前では条件を絞れないもの、「元」のないシナリオ（`@変更` を除く）も挙げます。読み取れない所を、ファイル全体を指したことにはしません。JavaScript の `exports.fee = function` や Go のレシーバーのように、解析が関数の名前を持たない書き方があるので、迷ったら行で書きます。
- `.jsp`・`.ctp`・`.aspx` など解析していないファイルは、名前を挙げて「件数に入っていない」と出します。
- 解析が古い、または読めないファイルがあるときは、件数の行にそう出ます。行番号がずれるので、`inventory scan` をやり直してから見ます。
- **完了は止めません**（`required` でも注意だけ）。「元」は書いた人（AI）の申告で、その行を通った証拠でも、正しく確かめた証拠でもないためです。逆に、挙がったものがすべて抜けとは限りません。設定の読み取りのような業務に関係ない条件は、そのままで構いません。境界値の例が足りるかは対応表の照合で見ます。
- 解析が拾わない条件（`return $a >= 5000` のような `if` の外の比較など）と、対応していないファイルの条件は挙がりません。

### 照合担当が境界値を選ぶ手順

| 根拠 | まず試す例 | 確認する点 |
|---|---|---|
| 小計が5,000円以上 | 4,999円・5,000円、必要なら5,001円 | 税・割引と通貨の最小単位 |
| 在庫登録済みかつ注文数が在庫を超える | 在庫10に注文10・11、未登録 | 未登録時の扱い |
| 12月29日以上または1月3日以下 | 12月28日・29日、翌年1月3日・4日 | 年越し、基準時刻と時間帯 |
| 倉庫 URL がなければ終了 | 設定あり1件・なし0件 | 設定なしの運用の有無 |
| 確定後の保存・カート更新・倉庫・メール | 正常確定と確定できない例 | いつ何件残るか |

`0103` など月日文字列を数値として単純に±1しません。`date('md', ...)` などから型を確認し、不明なら `investigate` にします。AND・OR は他の条件をできるだけ固定して結果が切り替わる例を選び、実現できない組み合わせは理由を残します。全パターンを自動生成して業務担当者に渡さず、実行やコードで決められない判断だけを現行動作・推奨・影響・該当例とともに質問します。
