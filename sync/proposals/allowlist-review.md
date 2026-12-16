# 許容リストの案のうち、人の判断が要るもの

`sync/proposals/allowlist-draft.json` のうち、区分や理由を機械で決めきれなかった項目です（`node sync/scripts/draft-allowlist.mjs` が作る。Figma のスナップショット: 2026-12-15T05:59:43.255Z）。決まったら、案の `$review` を消して各リポジトリの許容リストに写します。

区分: コードのみ（code-only）＝コードにしか無く、Figma に出す予定もない／Figma の対応待ち（pending-figma）＝Figma に property ができたらテンプレートで渡す。

## 許容リストの項目（35 件）

| プラットフォーム | 部品（Figma） | prop | 区分の案 | 理由の下書き | 人の判断が要る理由 |
|---|---|---|---|---|---|
| React | Card | align | コードのみ | （要記入）コードの Card にだけある prop | 理由を書く。Figma に対応させるなら pending-figma |
| React | Card Grid Content List | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Card Grid Icon | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Card Grid Image | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Card Grid Pricing | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Card Grid Reviews | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Card Grid Testimonials | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Checkbox Field | placeholder | コードのみ | フィールド共通の props として宣言されているが、この部品では使わない | 共通の型から外せるならコードを直す |
| React | Checkbox Field | errorMessage | Figma の対応待ち | エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Checkbox Group | label | Figma の対応待ち | 見出しの文言。Figma のこの部品にはラベルの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Checkbox Group | description | Figma の対応待ち | 補足の文言。Figma のこの部品には説明文の property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Checkbox Group | placeholder | コードのみ | フィールド共通の props として宣言されているが、この部品では使わない | 共通の型から外せるならコードを直す |
| React | Checkbox Group | errorMessage | Figma の対応待ち | エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Form Contact | singleLine | コードのみ | フォームの並べ方の指定。Figma の部品には無い | Figma のレイアウトと対応するなら pending-figma |
| React | Form Forgot Password | singleLine | コードのみ | フォームの並べ方の指定。Figma の部品には無い | Figma のレイアウトと対応するなら pending-figma |
| React | Form Log In | singleLine | コードのみ | フォームの並べ方の指定。Figma の部品には無い | Figma のレイアウトと対応するなら pending-figma |
| React | Form Register | singleLine | コードのみ | フォームの並べ方の指定。Figma の部品には無い | Figma のレイアウトと対応するなら pending-figma |
| React | Form Shipping | singleLine | コードのみ | フォームの並べ方の指定。Figma の部品には無い | Figma のレイアウトと対応するなら pending-figma |
| React | Page Accordion | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Page Newsletter | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Page Product | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Page Product Results | variant | コードのみ | 共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い | Figma 側で背景を切り替えるなら pending-figma |
| React | Pricing Card | actionDisabled | コードのみ | （要記入）コードの PricingCard にだけある prop | 理由を書く。Figma に対応させるなら pending-figma |
| React | Pricing Card | list | コードのみ | （要記入）コードの PricingCard にだけある prop | 理由を書く。Figma に対応させるなら pending-figma |
| React | Radio Field | placeholder | コードのみ | フィールド共通の props として宣言されているが、この部品では使わない | 共通の型から外せるならコードを直す |
| React | Radio Field | errorMessage | Figma の対応待ち | エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Radio Group | label | Figma の対応待ち | 見出しの文言。Figma のこの部品にはラベルの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Radio Group | description | Figma の対応待ち | 補足の文言。Figma のこの部品には説明文の property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Radio Group | placeholder | コードのみ | フィールド共通の props として宣言されているが、この部品では使わない | 共通の型から外せるならコードを直す |
| React | Radio Group | errorMessage | Figma の対応待ち | エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Search | results | コードのみ | （要記入）コードの Search にだけある prop | 理由を書く。Figma に対応させるなら pending-figma |
| React | Select Field | items | コードのみ | （要記入）コードの SelectField にだけある prop | 理由を書く。Figma に対応させるなら pending-figma |
| React | Switch Field | placeholder | コードのみ | フィールド共通の props として宣言されているが、この部品では使わない | 共通の型から外せるならコードを直す |
| React | Switch Field | errorMessage | Figma の対応待ち | エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い | Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only） |
| React | Testimonial Card | initials | コードのみ | （要記入）コードの TestimonialCard にだけある prop | 理由を書く。Figma に対応させるなら pending-figma |

## 許容リストでは消せないもの（1 件）

必須の prop が、ある Figma の状態で渡らない（code_required_missing）。テンプレートかコードを直します。

| プラットフォーム | 部品（Figma） | prop | 欠ける状態 | 状態の数 |
|---|---|---|---|---|
| React | Select Field | children | Value Type=Placeholder | 14/36 |
