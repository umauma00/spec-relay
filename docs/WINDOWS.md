# Windows で使う

spec-relay は Windows を主な実行環境として扱います。GitHub Actions の `windows-latest`（PowerShell 7、Node.js 22・24・26）で毎回 `npm test` を実行し、PHP の見本の店を Edge で動かすシナリオの通しの試験もしています。実際の Copilot CLI・VS Code・Copilot app の画面からの確認はまだです。

## 用意するもの

| 必要なもの | 入れ方の例 | 確認 |
|---|---|---|
| Node.js 22.1 以上（npm を含む。22.0 の npm は PowerShell で動きません） | `winget install OpenJS.NodeJS.LTS` | `node --version`、`npm.cmd --version` |
| Git for Windows | `winget install Git.Git` | `git --version` |
| playwright-bdd・Playwright | 入れる必要はありません。導入スクリプトが移行するリポジトリの `tests\bdd\` に `npm ci` で入れます。ブラウザーは Windows 11 の Edge を使います | 環境チェックの `bdd-tools` |
| GitHub Copilot | CLI は `npm install -g @github/copilot`（1.0.109 以降）、または VS Code（1.143 以降、Copilot ハーネス）・Copilot app | `copilot --version` |

入れた直後は、開いていたターミナルに PATH が反映されていません。新しいターミナルを開いてください。

そろったかは、次のコマンドで確かめられます（オーケストレーターも毎回のセッションの最初に実行します）。Windows では、PowerShell の実行ポリシー、書き込みを止める「コントロールされたフォルダー アクセス」、OneDrive などの同期フォルダー、git の「所有者が違う」（`safe.directory`）と長いパスも確かめます。

```powershell
node "C:\path\to\spec-relay\scripts\doctor.mjs" --target . --client cli
```

## PowerShell で「スクリプトの実行が無効」と出るとき

`npm` を実行して「このシステムではスクリプトの実行が無効になっているため…」と出るのは、PowerShell が `npm.ps1` を先に見つけるためで、コマンドが無いわけではありません。次のどちらかで動きます。

- `npm.cmd --version` のように `.cmd` を付けて実行する。
- 自分の判断で実行ポリシーを変える（`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`）。AI にはこの変更を勝手にさせません。

キットは npm を `node` で直接起動し（`npm.cmd` の隣にある `npm-cli.js`）、Playwright も `tests\bdd\node_modules\` の `cli.js` を `node` で直接起動するので、この設定の影響を受けません。`bdd.mjs run` の `--start` と `--reset` のコマンドは、起動するプロセスだけ `-ExecutionPolicy Bypass` を付けた Windows PowerShell で動きます。実行ポリシーの設定そのものは変えません。

## 導入スクリプトを手で実行する

PowerShell・コマンドプロンプトのどちらでも、1行で書きます（行末の `\` で折り返す書き方は bash 専用です）。パスは必ず `"` で囲んでください。

```powershell
# プラグインとして入れた場合、キットは %USERPROFILE%\.copilot\installed-plugins\ の下にあります
node "C:\path\to\spec-relay\scripts\setup.mjs" --target . --source-language "PHP" --target-language "Java" --source-root "legacy" --target-root "app" --language ja
```

内容を確認したら、同じコマンドの最後に `--apply` を付けて実行します。ふだんはこの手順を `spec-relay-orchestrator` が行うので、手で実行する必要はありません。

## キットが Windows で自動的に扱うこと

- **改行**：Git for Windows の既定（`core.autocrlf=true`）で feature ファイルやステップが CRLF になっても、シナリオとテストのハッシュは同じになります。キット自体は `.gitattributes` で LF に固定しています。
- **パス**：`--source-root` と `--target-root` は `\` と `/` のどちらでも書けて、設定には `/` で記録します。機能の ID は、大文字と小文字の違いだけでは区別しません（Windows のファイル名で同じになるため）。
- **空白を含むフォルダー**：`C:\Users\Taro Yamada\...` のような場所でも動きます。
- **ブラウザー**：Playwright は Windows 11 に入っている Edge（`channel: 'msedge'`）を使うので、ブラウザーのダウンロードは要りません。

## 気をつけること

- **文字コード**：feature ファイルと文書は UTF-8 で保存してください。Windows PowerShell 5.1 の `>` や `Out-File` は UTF-16 で書き出します。
- **長いパス**：シナリオやテスト結果のフォルダーは、機能の名前でパスが長くなります。リポジトリは `C:\work\proj` のような短い場所に置くか、長いパスを有効にしてください（`git config --global core.longpaths true`）。
- **同期フォルダー**：OneDrive などで同期中のファイルはロックされ、テストの結果や記録の書き込みが失敗することがあります。
- **リンク**：`tests\bdd\` の中にシンボリックリンクやジャンクションを置くと、テストを固定できないので `run` が止まります。
- **WSL**：WSL の中で使う場合は Linux として動きます。Windows 側のツールと WSL 側のファイルを混ぜないでください。
