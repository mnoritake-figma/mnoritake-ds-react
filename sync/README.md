# ds-sync: Figma と Code Connect テンプレートのずれを見張る

PULSE / mnoritake DS（Figma: `KvZojcUkOfHSSBIixVHjbg`）の部品と、3 つのリポジトリにある Code Connect テンプレートが合っているかを、**LLM を使わずに**突き合わせる仕組みです。

| リポジトリ | ラベル | テンプレート |
|---|---|---|
| [mnoritake-ds-react](https://github.com/mnoritake-figma/mnoritake-ds-react)（ここ。照合役も兼ねる） | React | `src/figma/**`（97 部品） |
| [mnoritake-ds-swift](https://github.com/mnoritake-figma/mnoritake-ds-swift) | SwiftUI | `code-connect/components/**`（129 部品） |
| [mnoritake-ds-reactNative](https://github.com/mnoritake-figma/mnoritake-ds-reactNative) | React Native | `code-connect/**`（5 部品） |

結果は Notion の「[mnoritake DS: Code Connect 同期状態](https://app.notion.com/p/4365d877028481a9b1c1ed0f9089c8cf)」に、部品ごと・プラットフォームごとに出ます。

## 仕組み

```
Figma でライブラリ公開 ──LIBRARY_PUBLISH──▶ Cloudflare Worker（webhook-relay/）
                                                  │ repository_dispatch
各リポジトリの main 更新 ──ds_sync────────────────┤
毎日 07:17 JST（取りこぼし対策）──────────────────┤
                                                  ▼
                         ds-sync.yml（このリポジトリ）
                         1. Figma REST で部品のプロパティを取り直す → state/figma-snapshot.json
                         2. 3 リポジトリのテンプレートを読んで突き合わせる → state/report.json
                         3. Notion の表を更新（変わった行だけ）
                         4. 不一致を各リポジトリの Issue にする（同じ不一致は二重に作らない）

各リポジトリの PR ── ds-sync-pr.yml：main の照合結果より不一致が増えたら落とす（トークン不要）
```

### 何を比べるか

- **Figma 側**：部品ごとに「プロパティ名・種類・バリアントの値の一覧」だけを取り出して正規化し、ハッシュにします。色・余白・既定値は含めないので、見た目の調整では反応しません。
- **コード側**：各リポジトリの `figma.config.json` に従ってテンプレートを集め、選択中のインスタンスから読んでいるプロパティと、`getEnum` の対応表のキーを TypeScript の構文木から取り出します。入れ子のインスタンス（`findInstance`）のプロパティは、その部品自身のテンプレートで見ます。

| 状態 | 意味 |
|---|---|
| 一致 | テンプレートが Figma のプロパティをすべて扱っている（または許容リストに理由がある） |
| 要対応 | 下のどれかがある |
| 未対応 | そのプラットフォームにテンプレートが無い |
| Figma から削除 | テンプレートの対象ノードが Figma に無い |

要対応の中身は、`missing_prop`（テンプレートが読むプロパティが Figma に無い）、`type_mismatch`、`option_added`（Figma の値がテンプレートの対応表に無い）、`option_removed`（その逆）、`unaccounted`（Figma のプロパティを使っておらず、許容リストにも無い）の 5 つです。

### 意図した差分

テンプレートに出さないと決めたプロパティは、各リポジトリの許容リストに**理由と一緒に**書きます。PR でレビューされ、Notion の「許容した差分」列にも理由が出ます。

- React：`docs/code-connect/property-limitations.json`（分割前から使っていたもの）
- SwiftUI / React Native：`ds-sync.allow.json`

## 設定（まだ済んでいないもの）

secret が無い手順は飛ばして緑で終わり、飛ばしたことを Summary に書きます。今は全部未設定なので、照合はスナップショットを使って動き、Notion・Issue・公開は飛ばされます。

| 場所 | 名前 | 中身 |
|---|---|---|
| react の secret | `FIGMA_TOKEN` | File content: Read。今は個人トークン |
| react の secret | `NOTION_TOKEN` | Notion のインテグレーション。上のデータベースに接続しておく |
| react の variable | `NOTION_DATA_SOURCE_ID` | `4365d877-0284-8114-ac8e-000bc4186605` |
| react の secret | `DS_SYNC_GITHUB_TOKEN` | 3 リポジトリの Issues: Read and write（無ければ react にだけ起票） |
| 3 リポジトリの secret | `FIGMA_ACCESS_TOKEN` | Code Connect: Write と File content: Read（publish 用） |
| swift / RN の secret | `DS_SYNC_DISPATCH_TOKEN` | react の Contents: Read and write（照合役を呼ぶ） |

Webhook：

```bash
cd sync/webhook-relay
npx wrangler deploy
npx wrangler secret put FIGMA_WEBHOOK_PASSCODE   # 好きな文字列
npx wrangler secret put GITHUB_DISPATCH_TOKEN    # react の Contents: Read and write
cd ../..
FIGMA_TOKEN=... FIGMA_WEBHOOK_PASSCODE=... node sync/scripts/register-webhook.mjs create https://ds-sync-webhook-relay.<account>.workers.dev
```

### トークンの差し替え（個人に紐づかない形へ）

- `FIGMA_ACCESS_TOKEN`（publish）：管理者が developer hub の **Figma CLI** タブで発行するプランアクセストークンに差し替えられる（Code Connect の CI/CD ドキュメントの推奨）。
- `FIGMA_TOKEN`（読み取り）：**REST API** タブのプランアクセストークンに差し替えられる見込み。対象リソースにこのファイルを入れる。
- Webhook の登録：プランアクセストークンで作れるかはドキュメントに記載が無く、未確認。個人トークンで作った Webhook がその人の離任で止まるかも未確認（Figma への確認事項）。
- コメント（課題 2）：プランアクセストークンはコメントを書けない（仕様）。この仕組みはコメントを使わず、Issue と Notion に出す。

## 手元で動かす

```bash
npm ci --prefix sync
# 照合（Swift と RN は横に clone しておく）
node sync/ds-sync.mjs check --repo swift=../mnoritake-ds-swift --repo react-native=../mnoritake-ds-reactNative
# 1 プラットフォームの PR チェック
node sync/ds-sync.mjs pr-check --platform react-native --dir ../mnoritake-ds-reactNative
# 差分を起こして反応を見る 9 場面
node sync/test/scenarios.mjs --swift ../mnoritake-ds-swift --rn ../mnoritake-ds-reactNative
# Figma から取り直す（トークンがあるとき）
FIGMA_TOKEN=... node sync/ds-sync.mjs snapshot
```

## いまの状態と限界

- **最初のスナップショットは MCP で取った記録から作った**（React 側 2026-11-03、Swift 側 2026-12-01 の `figma-properties.json` / `contexts.json`）。`FIGMA_TOKEN` を入れて最初に動いたとき REST で取り直し、差があれば Summary に出る。
- 正規化の形は REST の `componentPropertyDefinitions` に合わせてあるが、**REST での取得はまだ実際には試していない**（トークンが無いため）。
- アイコン（287 種 × 6 サイズ）はプロパティが無いので照合の対象外。件数だけ数える。
- Code Connect UI で付けたマッピングは Figma 側にしか無く、ここでは見えない。
- 判断（「XL はコードのどの値に対応させるか」）と修正 PR づくりはまだ人の作業。Issue には `ready-for-agent` を付けてあるので、次はエージェント（Nova など）に拾わせる段階。
