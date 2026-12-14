# ds-sync: Figma と Code Connect テンプレートのずれを見張る

PULSE / mnoritake DS（Figma: `KvZojcUkOfHSSBIixVHjbg`）の部品と、3 つのリポジトリにある Code Connect テンプレートが合っているかを、**LLM を使わずに**突き合わせる仕組みです。

| リポジトリ | ラベル | テンプレート |
|---|---|---|
| [mnoritake-ds-react](https://github.com/mnoritake-figma/mnoritake-ds-react)（ここ。照合役も兼ねる） | React | `src/figma/**`（97 部品） |
| [mnoritake-ds-swift](https://github.com/mnoritake-figma/mnoritake-ds-swift) | SwiftUI | `code-connect/components/**`（129 部品） |
| [mnoritake-ds-reactNative](https://github.com/mnoritake-figma/mnoritake-ds-reactNative) | React Native | `code-connect/**`（5 部品） |

結果は Notion の「[mnoritake DS: Code Connect 同期状態](https://app.notion.com/p/4365d877028481a9b1c1ed0f9089c8cf)」（「mnoritkae - DS」ページの下）に、部品ごと・プラットフォームごとに出ます。

## 仕組み

```
毎時 41 分 ── Figma の公開日時を見る（API 2 回）── 変化なし → ここで終わり
                                               └ 変化あり ─┐
毎日 07:17 JST（必ず照合）───────────────────────────────┤
このリポジトリの照合に関わるファイルの更新 ─────────────────┤
Swift / RN の main 更新（repository_dispatch）────────────┤
                                                          ▼
                         ds-sync.yml（このリポジトリ）
                         1. Figma REST で部品のプロパティを取り直す → state/figma-snapshot.json
                         2. 3 リポジトリのテンプレートを読んで突き合わせる → state/report.json
                         3. Notion の表を更新（変わった行だけ）
                         4. 不一致を各リポジトリの Issue にする（同じ不一致は二重に作らない）

各リポジトリの PR ── ds-sync-pr.yml：main の照合結果より不一致が増えたら落とす（トークン不要）
各リポジトリの公開 ── code-connect-publish.yml：Figma の画面で付けた接続に阻まれたら Issue にする
```

Webhook は使いません。受け口（外から呼べるサーバー）を持たずに済むよう、毎時 Figma の公開日時を見に行きます。Figma で公開してから反応するまで、最大で 1 時間ほど（GitHub の定期実行の遅れを含めると、もう少し）かかります。

### 何を比べるか

- **Figma 側**：部品ごとに「プロパティ名・種類・バリアントの値の一覧」だけを取り出して正規化し、ハッシュにします。色・余白・既定値は含めないので、見た目の調整では反応しません。対象は公開済みの部品と、公開していなくてもテンプレートが指している部品です（Notion では「ライブラリに未公開」と出ます）。
- **コード側**：各リポジトリの `figma.config.json` に従ってテンプレートを集め、選択中のインスタンスから読んでいるプロパティと、`getEnum` の対応表のキーを TypeScript の構文木から取り出します。入れ子のインスタンス（`findInstance`）のプロパティは、その部品自身のテンプレートで見ます。

| 状態 | 意味 |
|---|---|
| 一致 | テンプレートが Figma のプロパティをすべて扱っている（または許容リストに理由がある） |
| 要対応 | 下のどれかがある |
| 未対応 | そのプラットフォームにテンプレートが無い |
| Figma から削除 | テンプレートの対象ノードが Figma のファイルに無い |

要対応の中身は、`missing_prop`（テンプレートが読むプロパティが Figma に無い）、`type_mismatch`、`option_added`（Figma の値がテンプレートの対応表に無い）、`option_removed`（その逆）、`unaccounted`（Figma のプロパティを使っておらず、許容リストにも無い）の 5 つです。

### 意図した差分

テンプレートに出さないと決めたプロパティは、各リポジトリの許容リストに**理由と一緒に**書きます。PR でレビューされ、Notion の「許容した差分」列にも理由が出ます。

- React：`docs/code-connect/property-limitations.json`（分割前から使っていたもの）
- SwiftUI / React Native：`ds-sync.allow.json`

### Figma の画面で付けた接続

Code Connect の画面で手作業で付けた接続があると、`figma connect publish` はその部品を上書きせず、警告だけ出します。そのままだと Dev Mode には画面の接続が出続け、照合結果と表示が食い違います。公開のたびにこの警告を読み、該当の部品をそのリポジトリの Issue にまとめます（無くなれば自動で閉じます）。リポジトリを正にするときは、公開ワークフローを **force** にチェックを入れて手動実行します。

## 設定

| 場所 | 名前 | 中身 | 状態 |
|---|---|---|---|
| react | `FIGMA_TOKEN` | プランアクセストークン（REST API タブ）。`file_content:read` と `library_content:read` があれば足りる | 設定済み |
| react | `NOTION_TOKEN` / `NOTION_DATA_SOURCE_ID` | Notion のインテグレーション / `4365d877-0284-8114-ac8e-000bc4186605` | 設定済み |
| 3 つとも | `FIGMA_ACCESS_TOKEN` | プランアクセストークン（Figma CLI タブ）。Code Connect の公開用 | 設定済み |
| react | `DS_SYNC_GITHUB_TOKEN`（任意） | 3 リポジトリの Issues: Read and write。無ければ react にだけ起票 | 未設定 |
| swift / RN | `DS_SYNC_DISPATCH_TOKEN`（任意） | react の Contents: Read and write。無ければ Swift / RN の変更は翌朝の照合で拾う | 未設定 |

Figma のトークンはどちらもプランアクセストークンで、個人アクセストークンは使っていません。REST API タブのトークンは Code Connect の書き込みができないため、公開用に Figma CLI タブのものが別に要ります。

## 手元で動かす

```bash
npm ci --prefix sync
# 照合（Swift と RN は横に clone しておく）
node sync/ds-sync.mjs check --repo swift=../mnoritake-ds-swift --repo react-native=../mnoritake-ds-reactNative
# 1 プラットフォームの PR チェック
node sync/ds-sync.mjs pr-check --platform react-native --dir ../mnoritake-ds-reactNative
# 差分を起こして反応を見る 12 場面
node sync/test/scenarios.mjs --swift ../mnoritake-ds-swift --rn ../mnoritake-ds-reactNative
# Figma から取り直す（トークンがあるとき）
FIGMA_TOKEN=... node sync/ds-sync.mjs poll
FIGMA_TOKEN=... node sync/ds-sync.mjs snapshot --repo swift=../mnoritake-ds-swift --repo react-native=../mnoritake-ds-reactNative
```

## 限界

- プロパティは Figma のファイルの**今の**状態から読みます。公開した後にさらに編集していると、その未公開の編集も照合に入ります。
- アイコン（287 種 × 6 サイズ）はプロパティが無いので照合の対象外です。
- GitHub は、リポジトリに 60 日動きが無いと定期実行を止めます。照合結果が変わるたびに ds-sync が commit するので普段は問題ありませんが、長く何も変わらない時期は注意が要ります。
- 判断（「XL はコードのどの値に対応させるか」）と修正 PR づくりはまだ人の作業です。Issue には `ready-for-agent` を付けてあるので、次はエージェント（Nova など）に拾わせる段階です。
- 照合役は検証のため React リポジトリに同居させています。運用に乗せるときは専用のリポジトリに分けるのがよいです（中身はそのまま移せます）。
