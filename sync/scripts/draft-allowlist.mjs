#!/usr/bin/env node
// Draft allowlist entries for the code-side gaps (code_prop_unmapped) the current checkouts
// report, so a person can review them instead of writing 300 entries by hand. Writes one JSON
// file; nothing is written into the platform repositories.
//   node sync/scripts/draft-allowlist.mjs --repo swift=../mnoritake-ds-swift --repo react-native=../mnoritake-ds-reactNative [--out sync/proposals/allowlist-draft.json]
//
// Each entry is in the allowlist's own format ("$code": { prop: { category, reason } }) under
// the Figma component name, plus "$review" when the guess needs a person's eye. Required props
// that are missing in some state are listed apart: an allowlist cannot excuse them, nor the props
// a template should map (TEMPLATE_FIXES). Arguments every generated SwiftUI component has
// (textContent / children) get the same reason, but one entry per component, so a template that
// stops passing one is still caught elsewhere. The entries a person must decide on are written as a
// table too: allowlist-review.md.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform } from "../lib/check.mjs";
import { buildManifest } from "../lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const config = JSON.parse(fs.readFileSync(path.join(sync, "platforms.json"), "utf8"));
const snapshot = JSON.parse(fs.readFileSync(path.join(sync, "state", "figma-snapshot.json"), "utf8"));
const dirs = { react: path.resolve(sync, "..") };
args.forEach((a, i) => {
  if (a === "--repo") {
    const [id, dir] = args[i + 1].split("=");
    dirs[id] = path.resolve(dir);
  }
});
const out = path.resolve(opt("out", path.join(sync, "proposals", "allowlist-draft.json")));
const head = (dir) => {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};

const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const bare = (s) => normalize(s).replace(/^(is|has|show)(?=[a-z])/, "");

// Reasons for props that recur across components. category: code-only | pending-figma.
const KNOWN = {
  // SwiftUI: arguments the code generator adds to every component
  "swift:textContent": { category: "code-only", reason: "コード生成が全部品の init に付ける共通の引数（文字列の差し込み用）。Figma の component property には対応しない" },
  "swift:children": { category: "code-only", reason: "コード生成が全部品の init に付ける共通の引数（子ビューの差し込み用）。この部品のテンプレートは子を別の引数（slot など）で渡すか、子を持たない" },
  // React
  href: { category: "code-only", reason: "リンクとして使うときの URL。Figma の部品にはリンク先の property が無い" },
  type: { category: "code-only", reason: "フォーム送信の種類（button / submit）。見た目に関係しない" },
  elementType: { category: "code-only", reason: "出力する HTML 要素（section / header / footer）の切り替え。見た目は同じ" },
  paddingTop: { category: "code-only", reason: "上の余白だけを個別に上書きする。Figma の部品は余白を Platform などで決めている" },
  paddingBottom: { category: "code-only", reason: "下の余白だけを個別に上書きする。Figma の部品は余白を Platform などで決めている" },
  padding: { category: "code-only", reason: "余白の上書き。Figma の部品には余白の property が無い" },
  src: { category: "code-only", reason: "背景画像の URL（variant=\"image\" のときだけ）。この Figma の部品には背景画像の切り替えが無い" },
  variant: { category: "code-only", reason: "共通のレイアウト部品の背景の種類。この Figma の部品には切り替えが無い", review: "Figma 側で背景を切り替えるなら pending-figma" },
  lineClamp: { category: "code-only", reason: "表示する行数の制限。Figma のテキスト部品には無い" },
  lineHeight: { category: "code-only", reason: "行の高さの上書き。Figma のテキスト部品はスタイルで決めている" },
  flexProps: { category: "code-only", reason: "レイアウト用の Flex の props をそのまま渡す口。Figma の property には対応しない" },
  interactionProps: { category: "code-only", reason: "クリックなどの操作用の props をそのまま渡す口。Figma の property には対応しない" },
  singleLine: { category: "code-only", reason: "フォームの並べ方の指定。Figma の部品には無い", review: "Figma のレイアウトと対応するなら pending-figma" },
  placeholder: { category: "code-only", reason: "フィールド共通の props として宣言されているが、この部品では使わない", review: "共通の型から外せるならコードを直す" },
  errorMessage: { category: "pending-figma", reason: "エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い" },
  description: { category: "pending-figma", reason: "補足の文言。Figma のこの部品には説明文の property がまだ無い" },
  label: { category: "pending-figma", reason: "見出しの文言。Figma のこの部品にはラベルの property がまだ無い" },
  isResizable: { category: "code-only", reason: "利用者がサイズを変えられるかの指定。Figma の部品には無い" },
  alt: { category: "code-only", reason: "画像の代替テキスト（アクセシビリティ用）。Figma の部品には無い" },
  name: { category: "code-only", reason: "フォームの送信名。見た目に関係しない" },
  thumbLabels: { category: "code-only", reason: "つまみの読み上げ用ラベル（アクセシビリティ用）。Figma の部品には無い" },
  children: { category: "code-only", reason: "子要素を受け取れるが、Figma のこの部品は子を持たない（自己終了タグで出す）" },
};

// Reasons for one component's prop (platform:Figma name:prop), checked against the code and Figma.
Object.assign(KNOWN, {
  "react:Pagination Next:children": { category: "code-only", reason: 'コードの既定値は "Next" で、Figma は文言を property にしていない' },
  "react:Pagination Previous:children": { category: "code-only", reason: 'コードの既定値は "Previous" で、Figma は文言を property にしていない' },
  "react:Pricing Card:list": { category: "code-only", reason: "機能の一覧を文字列の配列で渡す口（実行時のデータ）。テンプレートは Figma の Text List を listSlot で渡している" },
  "react:Search:results": { category: "code-only", reason: "検索候補を配列で渡す口（実行時のデータ）。Figma の Search には候補の property が無い" },
  "react:Select Field:items": { category: "code-only", reason: "選択肢を配列で渡す口（実行時のデータ）。テンプレートは選択肢を子の SelectItem で渡している" },
  "react:Card:align": { category: "code-only", reason: "中身の揃え（start / center / end）。Figma の Card には揃えの property が無い" },
});

// Props a template should map rather than allow: Figma has what they stand for.
const TEMPLATE_FIXES = {
  "react:Pricing Card:actionDisabled": "入れ子の Button の State（Disabled）から actionDisabled を渡す",
  "react:Testimonial Card:initials": "入れ子の Avatar の Type（Initial / Image）に応じて initials（Avatar の Initials）か src を渡す。今は src={placeholder} の決め打ち",
};

function draftFor(platform, fig, prop, t) {
  const known = KNOWN[`${platform}:${fig.name}:${prop}`] ?? KNOWN[`${platform}:${prop}`] ?? KNOWN[prop];
  const similar = Object.keys(fig.props).find((p) => normalize(p) === normalize(prop) || bare(p) === bare(prop));
  const entry = known ? { category: known.category, reason: known.reason } : { category: "code-only", reason: `（要記入）コードの ${t.component} にだけある prop` };
  const review = [];
  if (!known) review.push("理由を書く。Figma に対応させるなら pending-figma");
  if (known?.review) review.push(known.review);
  if (entry.category === "pending-figma") review.push("Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only）");
  // Figma already has a property of that name: probably a template omission, not a code-only prop
  if (similar) review.push(`Figma に同じ名前の ${similar} がある。テンプレートで渡すべきかもしれない（許容しない方がよい）`);
  return review.length ? { ...entry, $review: review.join(" / ") } : entry;
}

const draft = {
  $comment:
    "ds-sync の許容リストの案（下書き）。各リポジトリの許容リストにはまだ書いていない。理由と区分（code-only: コードのみ / pending-figma: Figma の対応待ち）を確かめてから、platforms.json の allowlist のファイルに写す。$review は人が見るべき点。",
  $generatedFrom: { snapshotFetchedAt: snapshot.fetchedAt, commits: {} },
};
const notAllowlistable = {};
const templateFixes = [];
for (const p of config.platforms) {
  if (!dirs[p.id] || !fs.existsSync(dirs[p.id])) continue;
  draft.$generatedFrom.commits[p.id] = head(dirs[p.id]);
  const manifest = buildManifest({ repoDir: dirs[p.id], platform: p, snapshot });
  const r = checkPlatform({ snapshot, manifest });
  const entries = {};
  for (const [id, x] of Object.entries(r.results)) {
    const fig = snapshot.components[id];
    for (const i of x.issues ?? []) {
      const fix = TEMPLATE_FIXES[`${p.id}:${fig.name}:${i.prop}`];
      if (i.kind === "code_prop_unmapped" && fix) {
        templateFixes.push({ platform: p.name, component: fig.name, prop: i.prop, fix });
      } else if (i.kind === "code_prop_unmapped") {
        ((entries[fig.name] ??= { $code: {} }).$code)[i.prop] = draftFor(p.id, fig, i.prop, manifest.templates[id]);
      } else if (i.kind === "figma_prop_unused") {
        (entries[fig.name] ??= {})[i.prop] = {
          reason: `（要記入）テンプレートは ${i.prop} を読むが、コード例には出していない`,
          $review: "対応する prop を出すべきか（テンプレートを直す）、出さないのが正しいか（許容する）を決める",
        };
      } else if (i.kind === "code_required_missing") {
        (notAllowlistable[p.id] ??= []).push({ component: fig.name, code: i.component, prop: i.prop, when: i.when, states: `${i.states}/${i.of}` });
      }
    }
  }
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
  draft[p.id] = { file: p.allowlist, count: Object.values(sorted).reduce((n, e) => n + Object.keys(e.$code ?? {}).length + Object.keys(e).filter((k) => !k.startsWith("$")).length, 0), entries: sorted };
}
draft.$templateFixes = {
  $comment: "許容せず、テンプレートで対応するもの（Figma 側に対応する property がある）。",
  items: templateFixes,
};
draft.$notAllowlistable = {
  $comment: "許容リストでは消せないもの（必須の prop が、ある Figma の状態で渡らない）。テンプレートかコードを直すか、その状態が起きないことを確かめる。",
  ...notAllowlistable,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(draft, null, 2) + "\n");

// The entries a person has to decide on, as one table to show (allowlist-review.md).
const CATEGORY = { "code-only": "コードのみ", "pending-figma": "Figma の対応待ち" };
const cell = (v) => String(v ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
const review = [];
for (const p of config.platforms) {
  for (const [component, e] of Object.entries(draft[p.id]?.entries ?? {})) {
    for (const [prop, x] of Object.entries(e)) {
      if (prop.startsWith("$") || !x.$review) continue;
      review.push([p.name, component, `${prop}（Figma の property）`, "（Figma 側の許容）", x.reason, x.$review]);
    }
    for (const [prop, x] of Object.entries(e.$code ?? {})) {
      if (!x.$review) continue;
      review.push([p.name, component, prop, CATEGORY[x.category] ?? x.category, x.reason, x.$review]);
    }
  }
}
const required = Object.entries(notAllowlistable).flatMap(([pid, list]) =>
  list.map((x) => [config.platforms.find((p) => p.id === pid).name, x.component, x.prop, Object.entries(x.when.any ?? x.when.some ?? {}).map(([k, v]) => `${k}=${v.join("|")}`).join(" / ") || "どの状態でも", x.states]),
);
const md = [
  "# 許容リストの案のうち、人の判断が要るもの",
  "",
  `\`sync/proposals/allowlist-draft.json\` のうち、区分や理由を機械で決めきれなかった項目です（\`node sync/scripts/draft-allowlist.mjs\` が作る。Figma のスナップショット: ${snapshot.fetchedAt}）。決まったら、案の \`$review\` を消して各リポジトリの許容リストに写します。`,
  "",
  "区分: コードのみ（code-only）＝コードにしか無く、Figma に出す予定もない／Figma の対応待ち（pending-figma）＝Figma に property ができたらテンプレートで渡す。",
  "",
  `## 許容リストの項目（${review.length} 件）`,
  "",
  "| プラットフォーム | 部品（Figma） | prop | 区分の案 | 理由の下書き | 人の判断が要る理由 |",
  "|---|---|---|---|---|---|",
  ...review.map((r) => `| ${r.map(cell).join(" | ")} |`),
  "",
  `## 許容せず、テンプレートで対応するもの（${templateFixes.length} 件）`,
  "",
  "Figma 側に対応する property があるので、許容リストの案から外しました。",
  "",
  "| プラットフォーム | 部品（Figma） | prop | 直し方 |",
  "|---|---|---|---|",
  ...templateFixes.map((r) => `| ${[r.platform, r.component, r.prop, r.fix].map(cell).join(" | ")} |`),
  "",
  `## 許容リストでは消せないもの（${required.length} 件）`,
  "",
  "必須の prop が、ある Figma の状態で渡らない（code_required_missing）。テンプレートかコードを直します。",
  "",
  "| プラットフォーム | 部品（Figma） | prop | 欠ける状態 | 状態の数 |",
  "|---|---|---|---|---|",
  ...required.map((r) => `| ${r.map(cell).join(" | ")} |`),
  "",
].join("\n");
fs.writeFileSync(path.join(path.dirname(out), "allowlist-review.md"), md);
console.log(`${path.relative(process.cwd(), out)}: ${config.platforms.map((p) => `${p.id} ${draft[p.id]?.count ?? "-"} 件`).join(" / ")}`);
