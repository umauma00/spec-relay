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
