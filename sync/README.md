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
                         1. Figma REST で部品のプロパティと入れ子のレイヤーを取り直す → state/figma-snapshot.json
                         2. 3 リポジトリのテンプレートを読んで突き合わせる → state/report.json
                         3. Notion の表を更新（変わった行だけ）
                         4. 不一致を各リポジトリの Issue にする（同じ不一致は二重に作らない）

各リポジトリの PR ── ds-sync-pr.yml：ベースブランチのコミットにある照合結果より不一致が増えたら落とす（トークン不要）。
                    React は、照合コード（sync/）もベースブランチのコミットから取り出したもので判定する。
                    Swift / RN は、照合役の main（mnoritake-ds-react の main の sync/）で判定する。
                    同じ名前のブランチは使わない（照合役にブランチを置くだけで判定を緩められないように）。
                    validate.yml の parse-check も同じ。照合役と同時に変える変更は、先に照合役を main に入れる
                    PR で変えた照合コードは ds-sync-test.yml がテストする（Swift / RN に同じ名前のブランチがあれば組み合わせる）
各リポジトリの公開 ── code-connect-publish.yml：Figma の画面で付けた接続に阻まれたら Issue にする
```

Webhook は使いません。受け口（外から呼べるサーバー）を持たずに済むよう、毎時 Figma の公開日時を見に行きます。Figma で公開してから反応するまで、最大で 1 時間ほど（GitHub の定期実行の遅れを含めると、もう少し）かかります。

### 何を比べるか

- **Figma 側**：部品ごとに「プロパティ名・種類・バリアントの値の一覧」だけを取り出して正規化し、ハッシュにします。色・余白・既定値は含めないので、見た目の調整では反応しません。対象は公開済みの部品と、公開していなくてもテンプレートが指している部品です（Notion では「ライブラリに未公開」と出ます）。
- **テンプレート**：静的には読まず、**実行して記録します**（`lib/run/`）。
  1. 各リポジトリの `figma.config.json` に従ってテンプレートを集め、公式 CLI（`@figma/code-connect`、`sync/package.json` で固定）の `parseRawFile` で読みます。`figma connect parse` と同じ処理で、ヘッダー（url・component・source、`documentUrlSubstitutions`）と、Figma が実行する JavaScript（TypeScript を変換したもの）が得られます。parse-check は、ここで実行した JavaScript と CLI の parse の結果が一字一句同じかも確かめます。
  2. その JavaScript を、Figma の**全状態**で実行します。状態は `state/figma-snapshot.json` の property 定義から作ります（VARIANT は全選択肢、BOOLEAN は true・false、TEXT は空文字と空でない文字、INSTANCE_SWAP は代表の 1 つ、SLOT は中身ありと空）。TEXT が空の状態は、必須の確認（`code_required_missing`）からだけ外します（デザイナーの入力の問題で、コードのずれではないため）。ほかの確認では空の状態も回します。テンプレートが入れ子のレイヤー（`findInstance(…).getEnum` など）を読んだら、その対応表のキーも状態に加えます。全組み合わせが 256 を超えたら、どの 2 つの property の値の組も 1 回は通る組み合わせ（ペアワイズ）に、「全部オン」「全部オフ」から 1 つずつ変えた状態を足して回します（どちらで回したかは report の `run.mode` に残ります）。
  3. 実行は CLI のテスト（`e2e_parse_command_raw.test.ts`）にある実行の約束どおりです：`require('figma')` だけが使え、最後の `export default` を `return` にした関数として、別の V8 コンテキスト（`node:vm`、1 状態 1 秒まで）で動かします。`figma` は `lib/run/figma-mock.mjs` のモックで、`figma.helpers.react.*` は CLI の `dist/react/parser_template_helpers.js` の関数（`_fcc_renderReactProp` など）をそのまま使います。
  4. モックは、選択中のインスタンスの property を読むたびに「どのメソッドで・どの property を・そのときの値・対応表のキー・キーがあったか」を記録します。**「Figma の property を読んでいるか」「対応表に Figma の値がすべてあるか」は、この記録で判定します。** 例外で止まった状態でも、止まるまでの読み取りは使います（全状態で失敗しても `missing_prop`・`option_added` は出ます）。「使っていない」の判定（`unaccounted`・`figma_prop_unused`）は、最後まで動いた状態で行います。`unaccounted` は、最後まで動いた状態の読み取りに、失敗した状態が失敗するまでに読んだものも足して判定します（足すのは「読んだ」と数える側だけなので、誤報を減らす向きにしか働きません）。`figma_prop_unused` は、最後まで動いた状態どうしの組だけで比べます。**全状態で失敗したときだけ**、この 2 つは判定せず参考の `figma_prop_unjudged` に残します（止まった後に読むはずの property を「使っていない」と誤るため。その部品は `template_error` で要対応になります）。
     読んだ property が**出力に効いているか**は、その property の値だけが違う状態の組（ほかの property は入れ子のレイヤーも含めて同じ）の出力を比べて確かめます。全組み合わせで回す部品では、ほかの property と組み合わさったときだけ効くもの（Has Label が true のときだけ出る Label など）も、その組で出力が変わるので誤検知しません。ペアワイズで回す部品は、覆う組み合わせの各状態から property を 1 つずつ変えた状態も回して、その周りで比べます。
  5. 出てきたコード例（`figma.code` の結果）を、公開のパーサーで読みます。React・RN は TypeScript の `createSourceFile`（TSX）、SwiftUI は tree-sitter-swift です。一番外側の要素（呼び出し）の名前、書いた props（引数ラベル）と値、子要素があるかを、状態ごとに記録します。**「どの prop にどの値を出したか」はこの記録で判定します。**
  6. **入れ子のレイヤー**：snapshot は部品ごと・variant ごとに、名前で探せるレイヤー（インスタンスとテキスト。フレームやグループの中は探し、入れ子のインスタンスの中には入らない）を記録します（下の「snapshot の形式」）。モックの `findInstance`・`findText`・`figma.properties.children([…])`（`*` も使える）・`findConnectedInstances`・`findLayers` は、その状態の variant の記録から探します。見つかった入れ子のインスタンスで読む property は、その部品の snapshot の定義で確かめます（無ければ `missing_prop`、種類違いは `type_mismatch`、対応表の過不足は `option_added`・`option_removed`。どれも `layer`（どの入れ子からか）付き）。名前で探すレイヤーがどの状態にも無ければ `missing_layer` です（一部の variant にだけあるレイヤーは、テンプレートが両方の場合を通るのでずれにしない）。`findConnectedInstances` が返すのは、そのプラットフォームにテンプレートのある部品のインスタンスだけです。入れ子のインスタンスそのもののテンプレート（中身の書き方）は、その部品自身のテンプレートで見ます。
  7. **出力の先頭の要素と imports**：コード例の一番外側の要素がテンプレートの部品（`component=`）と違えば `code_root_mismatch` です（`<Tagg>` の打ち間違い）。部品名と別の要素を出してよい部品は、許容リストの `$roots` に理由と一緒に書きます。テンプレートの `imports` は、React・RN は import 元をリポジトリのコードと同じ解決（パッケージ自身の名前 → package.json の types / main、`figma.config.json` の `importPaths`、tsconfig の `paths` を含む TypeScript のモジュール解決）で探し、名前がその export にあるかを TypeScript の型チェッカーで確かめます。Swift は `import PulseDS` のモジュール名が symbol graph のモジュール・Package.swift の product / target・Apple のフレームワークのどれかかを見ます。無ければ `import_missing` です。

| 状態 | 意味 |
|---|---|
| 一致 | テンプレートが Figma のプロパティをすべて扱っている（または許容リストに理由がある） |
| 要対応 | 下のどれかがある |
| 未対応 | そのプラットフォームにテンプレートが無い |
| Figma から削除 | テンプレートの対象ノードが Figma のファイルに無い |

- **コード側（テンプレート ↔ コンポーネント）**：テンプレートがコードに渡す引数と値を、コンポーネントが本当に受け取るかを確かめます。テンプレートのリンク先のファイルがあるかは全部見ます。
  - React と React Native：TypeScript の型チェッカーで props の型を読みます（`codeCheck: "typescript"`）。props ごとに、リポジトリで宣言したものか（node_modules から継承した HTML 属性などではないか）と、関数型（コールバック）かも読みます。
  - SwiftUI：Swift コンパイラが書き出す **symbol graph**（引数の型がクロージャかも読みます）（Xcode のドキュメントや DocC が使う公開 API の JSON）から、`init` の引数ラベルと、引数の型が enum ならその case を読みます（`codeCheck: "swift-symbolgraph"`）。型の解決（typealias、別ファイルの enum、extension の init）はコンパイラが済ませているので、ds-sync は JSON を引くだけです。symbol graph は SwiftUI のある macOS でしか作れないので、Swift リポジトリの CI（`macos-latest`）が `scripts/symbol-graph.sh` で作り、main では `api/PulseDS.symbols.json` として commit します。毎時の照合（Ubuntu）はそのファイルを読むだけです。確かめるのは「テンプレートが書く呼び出しが、公開 API と合っているか」です。

### 要対応になるもの

| 種類 | 何が起きたか | 例 |
|---|---|---|
| `option_added` | Figma の値がテンプレートの対応表に無い | Figma で Size に XL を足した（コードが追いついていない） |
| `option_removed` | テンプレートの値が Figma に無い | Figma で Warning を消した |
| `missing_prop` | テンプレートが読むプロパティが Figma に無い（入れ子のインスタンスで読んだものは、その部品の定義で確かめ、`layer` を付ける） | Figma で Label を Text に改名した、Text Price の Currency を改名した（Pricing Card の行に出る） |
| `unaccounted` | Figma のプロパティをテンプレートが使っておらず、許容リストにも無い | Figma で Has Icon を足した |
| `figma_prop_unused` | テンプレートは Figma のプロパティを読んでいるが、**その値だけが違う状態どうしを比べて、出力（コード・入れ子のインスタンス・imports・metadata）が一度も変わらない**。許容リストにあれば出さない | Removable を読むのに onRemove を出していない（関数型の props は code_prop_unmapped で数えないので、こちらで拾う） |
| `type_mismatch` | 読み方の種類が違う | Variant を getString で読んでいる |
| `code_prop_missing` | テンプレートが渡す prop（Swift は init の引数）をコンポーネントが受け取らない。コードに似た名前の、テンプレートが渡していない prop があれば「名前が変わった可能性」（`candidates`）、無ければ「コードから消えた」と出す | コードで `label` を `labelText` に改名した、`scheme` を消した |
| `code_value_missing` | テンプレートが渡す値をコンポーネントが受け付けない | コードの `scheme` から `"warning"`（Swift は `case warning`）を消した |
| `code_required_missing` | コンポーネントが省略できない引数を、テンプレートが**ある状態で**渡していない（その状態のコード例は型エラーになる）。React・RN は props の型のうち `?` の無いもの（`children` は子要素を出したかで見る）、Swift は既定値（` = …`）の無い init の引数。状態ごとに、union のメンバーか init のどれか 1 つで呼べれば一致。足りない prop ごとに 1 件で、どの状態で欠けたか（`when`）を残す | コードの Tag に必須の `size` を足した、Label を空にすると children が無くなる |
| `code_prop_unmapped` | コンポーネントが宣言した props（Swift は public init の引数ラベル）を、テンプレートがどの状態でも渡しておらず、許容リストにも無い。node_modules から継承した props、`key`・`ref`、型が `undefined` だけのものは数えない。**関数型（Swift はクロージャ）は自動で除き**、除いたものは参考に残す。`children` は子要素を出していれば使っている。union の props（init が複数）は、テンプレートが書いた props を受け取れる形のうち、渡していない props が一番少ない形で数える（ほかの形だけにある props は参考に残す） | コードの Button に `href` がある、生成コードの `textContent` |
| `template_error` | テンプレートを実行できない状態がある（JavaScript として読めない、例外、時間切れ、モックに無い API）。例外の内容と状態を残す。読めないテンプレートがあっても、ほかの部品の照合は続ける | テンプレートが `throw` する、`figma.value` を使う、括弧の閉じ忘れ |
| `template_output_unreadable` | テンプレートが出したコード例が、JSX / Swift として読めない状態がある（対応表に値が無いせいのときは `option_added` だけ出す） | 閉じタグが無い |
| `allow_pending_resolved` | 許容リストで「Figma の対応待ち」にしたコードの prop に対応する property が、Figma にできた | `size` を待っていたら Figma に Size ができた |
| `allow_invalid` | 許容リストの区分が違う | `category: "later"` |
| `code_export_missing` | テンプレートが指すコンポーネントがコードに無い | 書き出し名（Swift は型の名前）を変えた |
| `source_missing` | テンプレートのリンク先のファイルが無い | コンポーネントのファイルを移した |
| `duplicate_template` | 同じノードを指すテンプレートが複数ある | テンプレートを複製したまま |
| `stale_allow` | 許容リストのプロパティが Figma にもう無い（`side: "code"` はコードの props にもう無い。`side: "key"` はキーがどの部品にも当たらない、またはキーが Figma で改名された部品の古い名前（許容は効かせたまま、`renamedTo` に新しい名前）。`side: "root"` は `$roots` の要素をもう出していない） | 許容した State が Figma から消えた、部品名の打ち間違い |
| `missing_layer` | テンプレートが名前で探すレイヤー（`findInstance`・`findText`・`figma.properties.children`）が、どの状態にも無い | Figma で Pricing Card の Text Price レイヤーを Price に改名した |
| `component_renamed` | ノード ID が同じまま Figma の部品名が変わった。そのプラットフォームの許容リストで、新しい名前（か component 名・ノード ID）のキーに `"$renamed": "古い名前"` を書くまで出る | Figma で Tag を Chip に改名した |
| `code_root_mismatch` | コード例の一番外側の要素が、テンプレートの部品と違う（許容リストの `$roots` に無い） | `<Tagg>` と打ち間違えた |
| `import_missing` | テンプレートの imports の名前（Swift はモジュール）が無い | `import { Tags } from "primitives"`、`import PulseDSS` |
| `template_removed`（PR のみ） | main では接続されていた部品のテンプレートが消えた | テンプレートを消した |

**参考（要対応にはしない）**：`code_value_extra`（コードの方が値が多い＝コードが先行。例：Tooltip の placement）、`code_unresolved`（依存が入っておらず型を確かめていない）、`code_prop_function_skipped`（関数型なので数えなかった props）、`code_prop_other_signature`（テンプレートが使っていない union のメンバー・init の props）、`code_required_unjudged`（`{...props}` の展開や後置クロージャで判定しなかった状態）、`code_not_compared`（コード例の先頭が、許容リストの `$roots` に書いた別の要素）、`import_unresolved`（package.json の依存のうち入っていないもので、imports を確かめていない）、`allow_unneeded`（許容したのに渡している）、`figma_prop_unjudged`（使っているかを判定しなかった Figma の property）は、Notion の「差分の内容」に「参考:」として出すだけです。実行の記録（状態の数、ペアワイズか、モックが仮定した点）は report の `run` に残ります。

### ずれ方のパターンと、捕まるかの監査

`sync/test/patterns.mjs` が、ずれ方のパターンを実際に起こして、すべて期待どおり捕まることを確かめます（PR のたびに CI で実行）。main 自体にあるずれ（コードのみの props など）は数えず、そのパターンで**増えた**ものを見ます（PR のラチェットと同じ）。`sync/test/run-templates.mjs` は、`sync/test/fixtures/run-repo` の fixture で、静的な読み取りが取りこぼした書き方（`rp(getEnum(…))` の直書き、三項演算子で作った変数、false キーの無い getBoolean の対応表、入れ子の対応表の内側の undefined、`&&` の条件付き属性、`{...}` の展開）と、新しい種類・許容リストの区分・ラチェット・PR の基準の読み方を確かめます。Figma 側 13（値の増減・改名、プロパティの増減・改名・種類変更、部品の追加・削除・作り直し、名前だけの変更、並び順だけの変更、非公開化）、コード側 11（prop の改名、値の削除・追加、ファイルの移動、テンプレートの対応漏れ・打ち間違い・読み方の誤り・削除・重複・指し先の誤り、React の型が入り組んだ部品）、入れ子の部品・子レイヤー 4（入れ子の部品の property の改名・値の追加、子レイヤーの改名、レイヤーを記録した snapshot への切り替え）、テンプレートそのもの 5（JavaScript として読めない、先頭の要素の打ち間違い、imports の名前・モジュールの打ち間違い、prop の削除の文言）、許容リスト 1、運用 1（トークン切れ）などです。`sync/test/workflows.mjs` は、PR のゲートが照合役の main で判定しているか（同じ名前のブランチを使っていないか）を、3 リポジトリのワークフローで確かめます。

### 意図した差分

テンプレートに出さないと決めたプロパティは、各リポジトリの許容リストに**理由と一緒に**書きます。PR でレビューされ、Notion の「許容した差分」列にも理由が出ます。

- React：`docs/code-connect/property-limitations.json`（分割前から使っていたもの）
- SwiftUI / React Native：`ds-sync.allow.json`

部品名（Figma の名前・テンプレートの component 名・ノード ID のどれでもよい）ごとに書きます。今までの形（`"プロパティ名": "理由"`）はそのまま Figma の property の許容です。コードの props は `$code` の下に、区分と一緒に書きます。コード例の先頭に部品と別の要素を出してよいときは `$roots`（`{ "要素名": "理由" }`。React の FormBox→Form、Panel→Section、InputField→Input など）、Figma での部品の改名を確認したときは `$renamed`（古い名前）を書きます。

```json
{
  "Tag": {
    "State": "Hover は実行時の押下状態で表す",
    "$code": {
      "testID": { "category": "code-only", "reason": "テスト用の ID" },
      "size": { "category": "pending-figma", "reason": "Figma に Size がまだ無い", "figmaProperty": "Size" },
      "style": "文字列だけなら code-only"
    }
  }
}
```

全部品に効く項目（`"*"` など）はありません。どの部品（Figma の名前・テンプレートの component 名・ノード ID）にも当たらないキーは、打ち間違いか部品が消えたものとして、そのキーの行（`許容リスト: <キー>`）に `stale_allow` を出します（Notion の行と Issue になり、PR のラチェットの対象。キーを直すと行は消え、Issue は閉じ、Notion の行はゴミ箱に移ります）。テンプレートから引数が消えたことを隠さないよう、許容は部品ごとに書きます（生成コードが全部品の init に付ける Swift の `textContent` などは、同じ理由の文を部品ごとに書く。案の生成スクリプトがそうします）。

- `code-only`（コードのみ）：コードにしか無く、Figma に出す予定もない。
- `pending-figma`（Figma の対応待ち）：Figma に property ができたらテンプレートで渡す。Figma に `figmaProperty`（省略時は prop と同じ名前。大文字小文字・空白・記号と先頭の is / has / show を無視して比べる）が現れたら `allow_pending_resolved` で知らせる。

`node sync/scripts/draft-allowlist.mjs --repo …` で、今のずれから許容リストの案（理由の下書きと区分、人が見るべき点は `$review`）を作れます（`sync/proposals/allowlist-draft.json`）。人の判断が要る項目は表にして `sync/proposals/allowlist-review.md` に書きます。案は各リポジトリの許容リストには書き込みません。

### snapshot の形式

`state/figma-snapshot.json` は形式 2（`format: 2`）です。部品ごとに、今までの `name`・`key`・`props`・`hash`・`published` に加えて：

- `layers`：名前で探せるレイヤー。`{ type: "INSTANCE", name, component, componentName, count?, slot?, variants? }` と `{ type: "TEXT", name, count?, slot?, variants? }`。`component` はインスタンスの部品の component set の ID（set の外の部品はその ID。snapshot が variant そのものを対象にしているとき（Text Heading の 7:894 など）は variant の ID）。`variants` は、一部の variant にだけあるレイヤーのときだけ付けます。記録するのは構造だけ（位置、テキストの中身、入れ子のインスタンスがどの variant か、は持たない）なので、見た目の調整では変わりません。
- `variants`（component set のとき）：variant の一覧（`"Device=Desktop, Variant=Stroke"` の形。プロパティ名の順に並べ直したもの）。状態の variant が実在しないとき（set に無い組み合わせ）は、見つからないレイヤーを判定しません。
- `layersHash`：`layers` と `variants` のハッシュ。
- `renamedFrom`：ノード ID が同じで名前が変わったときの古い名前（`snapshot` のたびに前回から引き継ぐ）。

互換：`hash` は今までどおりプロパティ（と名前）だけのハッシュなので、形式 1 から 2 への切り替えで値は変わりません。Notion の行の同期キー（`figmaHash`）、Issue の指紋、PR の基準も変わりません。`diffSnapshots` はレイヤーの変化を `structure` に分け、前回と今回の両方に `layersHash` があるときだけ比べます。初回の切り替え（形式 1 → 2）では全部品が「変化あり」にはならず、Summary に「形式 1 → 2」と 1 行出して snapshot を書き直します（以後はレイヤーの変化があれば書き直します）。照合結果は、2026-12-16 時点のレイヤー（Figma MCP で読み取り）で確かめたところ、形式 1 のときと同じでした（3 リポジトリとも要対応 0、参考も同じ）。REST の読み方は `GET /v1/files/:key/nodes` を depth なしで（レイヤーまで）読むので、1 回に 20 部品ずつに減らしています。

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
# 公式 CLI の parse 結果（公開される接続）が、ds-sync の読んだリポジトリと合っているか（数・重複・ラベル・リンク先）
node sync/ds-sync.mjs parse-check --platform swift --dir ../mnoritake-ds-swift --parsed ../mnoritake-ds-swift/.code-connect/parsed.json
# 1 プラットフォームの PR チェック。基準（report と snapshot）はベースブランチのコミットから読む
node sync/ds-sync.mjs pr-check --platform react-native --dir ../mnoritake-ds-reactNative --baseline-ref origin/main
# テンプレートを実行して記録する仕組みの単体テスト（fixture）
node sync/test/run-templates.mjs
# 差分を起こして反応を見る 12 場面と、ずれ方のパターン（React と RN の依存を入れてから）
node sync/test/scenarios.mjs --swift ../mnoritake-ds-swift --rn ../mnoritake-ds-reactNative
node sync/test/patterns.mjs --rn ../mnoritake-ds-reactNative --swift ../mnoritake-ds-swift
# Swift: symbol graph の読み取り（どこでも）と、コードを書き換えるパターン（macOS で swift があるときだけ）
node sync/test/swift-code.mjs --swift ../mnoritake-ds-swift
# PR のゲートが照合役の main で判定しているか（3 リポジトリのワークフロー）
node sync/test/workflows.mjs --swift ../mnoritake-ds-swift --rn ../mnoritake-ds-reactNative
# 別の snapshot（/tmp のコピーなど）で照合だけする（state は書き換えない）
node sync/ds-sync.mjs check --dry-run --snapshot /tmp/figma-snapshot.json --repo swift=../mnoritake-ds-swift --repo react-native=../mnoritake-ds-reactNative
# Figma から取り直す（トークンがあるとき）
FIGMA_TOKEN=... node sync/ds-sync.mjs poll
FIGMA_TOKEN=... node sync/ds-sync.mjs snapshot --repo swift=../mnoritake-ds-swift --repo react-native=../mnoritake-ds-reactNative
```

## 限界

- **検出しないもの**：プロパティの既定値の変更、インスタンス入れ替えの候補の変更、出したコード例の型（`tsc`・`swift build` はかけない。比べるのは名前と値と imports）、テンプレートが書いた式の中身（`onPress={() => {}}` のような値は「何かを渡している」とだけ数える）。
- **子レイヤー**：名前で探すもの（`findInstance`・`findText`・`figma.properties.children`）だけ `missing_layer` を判定します。`findConnectedInstances`・`findLayers` は関数で探すので、何を探していたか（取りこぼし）は分かりません（記録したレイヤーから返すので、出力には反映されます）。SLOT の property を持つ部品と、slot の既定の中身にしか無いレイヤーは、デザイナーが中身を入れるので、見つからなくてもずれにしません（slot の中身で見つかったものは使い、`run.warnings` に残します）。`SelectorOptions.path` は見ず、名前だけで探します。Figma の実行系での探し方（フレームの中は探し、入れ子のインスタンスの中は `traverseInstances` のときだけ）は、Template API の型と説明からの推定です。snapshot にレイヤーの記録が無い部品（形式 1 の snapshot、`--from-captures`）は、今までどおり `findInstance`・`findText`・`children` は「ある」、`findLayers`・`findConnectedInstances` は「見つからない」として実行し、`missing_layer` と入れ子の property の確認はしません。
- **一部の状態だけ例外になる部品**：例外の後でしか読まない property が、例外になる状態でだけ読まれる作りだと、`unaccounted` と誤ります（その部品には `template_error` も出ます）。値の違いが例外になる状態でしか出力に現れない property は、`figma_prop_unused` と誤ることがあります。
- **全状態で例外になる部品**：テンプレート側もコード側も、その部品の判定（漏れ・値・必須・出力に効いているか）は動きません。`template_error` が要対応として出続けるので見逃しにはなりませんが、直すまでのあいだは、その部品の PR で別のずれ（出力を消す、コードの prop を改名するなど）を足しても、新しい例外か `missing_prop` が出ない限りラチェットでは止まりません。Figma の改名などで main がこの状態になったら、先にテンプレートを直してください。
- **許容リストのキー**：Figma の部品名・テンプレートの component 名・ノード ID のどれにも当たらないキーは、`allowlist:<キー>` の行に `stale_allow`（`side: "key"`）を出します。そのプラットフォームにテンプレートの無い部品の名前も、当たらないキーになります。
- **出力に効いているか（`figma_prop_unused`）**：比べられる組が無い property（値が 1 つしか無い INSTANCE_SWAP など）と、実行に失敗する状態がある部品の property は判定せず、参考の `figma_prop_unjudged` に残します（`reason` が `single_value` / `template_error` / `no_pair`）。ペアワイズの部品では、覆う組み合わせの周りでしか比べないので、4 つ以上の property がそろったときだけ効くものを「効いていない」と誤ることがあります（今の main では全組み合わせと結果が同じ）。読んだ値を出力以外（例外を投げる条件など）にだけ使う property も「効いていない」になります。
- **状態**：INSTANCE_SWAP は代表の 1 つ（Code Connect のあるインスタンス）だけで、「空」や「Code Connect の無いインスタンス」では回しません。ペアワイズで回した部品は、3 つ以上の property が特定の組み合わせのときだけ起きる違いを見落とすことがあります（`DS_SYNC_STATE_LIMIT` で上限を上げると全組み合わせで回せます。今の main では全組み合わせと結果が同じことを確かめています）。
- 必須の引数（`code_required_missing`）：TEXT が空の状態は判定しません（方針。デザイナーが文字を消した状態はコードのずれとして扱わない）。`{...props}` の展開（オブジェクトリテラルの展開は中身を読みます）や Swift の後置クロージャがある状態は判定しません。`prop={undefined}`・`nil` は「渡していない」と数えます。`label="${…}"` のように直接書いた属性は、空文字でも「渡している」と数えます。Swift は init の宣言（`declarationFragments`）が入った symbol graph が要るので、それより古い `api/PulseDS.symbols.json` では判定しません。
- **モックで仕様を推定した点**（Figma 側の実行系が公開されていないもの）：`figma.code` に埋め込んだ `undefined`・`null`・`false` は何も出さない（ドキュメントの `${showIcon ? iconSnippet : null}` から。`false` を埋め込んだときは `run.warnings` に残す）／数値と `true` は文字列にする／対応表に無い値の `getEnum`・`getBoolean` は `undefined`／Figma に無い property や種類の違う読み方は ErrorHandle（`PROPERTY_NOT_FOUND`・`PROPERTY_TYPE_MISMATCH`）を返す／`getSlot` は、slot の property が無いと `undefined`（Template API のとおり）、あれば SLOT の区切り 1 つと `connectedInstances`、空の slot は `connectedInstances` が空（空の slot はドキュメントに無いので推定）／入れ子のインスタンスの `executeTemplate()` は INSTANCE の区切り 1 つと空の `metadata.props`／`figma.helpers.react.renderProp` などは CLI の `_fcc_renderReactProp` などに対応（名前の対応は CLI の命名からの推定）。`figma.value`・`figma.helpers.swift/kotlin.renderChildren`・選択中のインスタンスの `executeTemplate()` はモックに無く、使うと `template_error` になります。
- SwiftUI：引数の型を enum から `String` などに変えると、値は確かめられなくなります（引数名の照合は効きます）。Swift のコードがコンパイルできない PR では symbol graph が作れないので、その PR のチェックは失敗します。main の `api/PulseDS.symbols.json` がまだ無いあいだは、照合は「参考: コード側の API は確かめていない」になります。
- React のテンプレートのうち 5 本（FormBox→Form、Panel→Section）は、部品名と別の要素を出しているので props の型と比べません（許容リストの `$roots` に理由を書き、参考に `code_not_compared` を出します）。InputField・TextareaField のように状態で要素が変わる（`<Input>`）ものは、部品名と同じ要素を出した状態だけで比べます（別の要素は `$roots` に書く）。
- **表示**：省略できない引数をテンプレートがどの状態でも渡していないと、`code_required_missing` と `code_prop_unmapped` が同じ引数に出ます。判定としてはどちらも正しい（その状態のコード例は型エラー、かつコードの引数をテンプレートが扱っていない）ので report とラチェットには両方残し、人に見せる行（Notion・Issue・Summary）は 1 行にまとめます。
- プロパティは Figma のファイルの**今の**状態から読みます。公開した後にさらに編集していると、その未公開の編集も照合に入ります。
- アイコン（287 種 × 6 サイズ）はプロパティが無いので照合の対象外です。
- GitHub は、リポジトリに 60 日動きが無いと定期実行を止めます。照合結果が変わるたびに ds-sync が commit するので普段は問題ありませんが、長く何も変わらない時期は注意が要ります。
- 判断（「XL はコードのどの値に対応させるか」）と修正 PR づくりはまだ人の作業です。Issue には `ready-for-agent` を付けてあるので、次はエージェント（Nova など）に拾わせる段階です。
- 照合役は検証のため React リポジトリに同居させています。運用に乗せるときは専用のリポジトリに分けるのがよいです（中身はそのまま移せます）。
