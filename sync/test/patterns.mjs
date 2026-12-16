// Drift pattern audit: every way Figma and the templates/code can fall apart, each caused on
// purpose against a copy of the React Native repository and the real Figma snapshot.
// Prints one line per pattern: whether ds-sync catches it the way it should.
//   node sync/test/patterns.mjs [--rn ../mnoritake-ds-reactNative] [--swift ../mnoritake-ds-swift]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, describeIssue, regressions } from "../lib/check.mjs";
import { carryRenames, diffSnapshots, layersOf, makeComponent } from "../lib/figma.mjs";
import { buildManifest } from "../lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const config = JSON.parse(fs.readFileSync(path.join(sync, "platforms.json"), "utf8"));
const arg = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const rnDir = path.resolve(arg("rn", path.join(sync, "..", "..", "mnoritake-ds-reactnative")));
const swiftDir = path.resolve(arg("swift", path.join(sync, "..", "..", "mnoritake-ds-swift")));
const reactDir = path.resolve(sync, "..");
const platform = config.platforms.find((p) => p.id === "react-native");
const base = JSON.parse(fs.readFileSync(path.join(sync, "state", "figma-snapshot.json"), "utf8"));
const clone = (v) => JSON.parse(JSON.stringify(v));

const BUTTON = "3:129";
const TAG = "7:654";
const SWITCH = "6:508";

function edit(snap, id, mutate) {
  const c = snap.components[id];
  const props = clone(c.props);
  mutate(props);
  const defs = Object.fromEntries(Object.entries(props).map(([n, p]) => [n, { name: n, type: p.type, variantOptions: p.options }]));
  snap.components[id] = { ...makeComponent({ name: c.name, key: c.key, properties: defs }), published: c.published };
}

/** Copy of the RN repo (with a symlink to its node_modules so types still resolve). */
function workCopy(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-pattern-"));
  fs.cpSync(rnDir, dir, { recursive: true, filter: (s) => !s.includes(`${path.sep}node_modules`) && !s.endsWith(`${path.sep}.git`) });
  if (fs.existsSync(path.join(rnDir, "node_modules"))) fs.symlinkSync(path.join(rnDir, "node_modules"), path.join(dir, "node_modules"));
  const file = (rel) => path.join(dir, rel);
  const replace = (rel, from, to) => {
    const text = fs.readFileSync(file(rel), "utf8");
    if (!text.includes(from)) throw new Error(`pattern setup: "${from}" not in ${rel}`);
    fs.writeFileSync(file(rel), text.replace(from, to));
  };
  mutate?.({ dir, file, replace });
  return dir;
}

let reactBase;
const reactBaseline = () =>
  (reactBase ??= checkPlatform({ snapshot: base, manifest: buildManifest({ repoDir: reactDir, platform: config.platforms.find((p) => p.id === "react"), snapshot: base }) }));
const run = (snapshot, dir) => checkPlatform({ snapshot, manifest: buildManifest({ repoDir: dir, platform, snapshot }) });
const baselineDir = workCopy();
const baseline = run(base, baselineDir);
// main already has differences of its own (code-only props …); a pattern counts what it adds,
// the way the PR gate does.
const freshIssues = (r, id) => regressions(baseline, r).find((x) => x.id === id)?.issues ?? [];
const kinds = (r, id) => freshIssues(r, id).map((i) => i.kind);
const notes = (r, id) => (r.results[id]?.notes ?? []).map((i) => i.kind);
const unchanged = (r, id) => r.results[id]?.status === baseline.results[id]?.status && !freshIssues(r, id).length;

const rows = [];
async function pattern(group, name, expect, fn) {
  let got;
  try {
    got = await fn();
  } catch (e) {
    got = { ok: false, detail: `エラー: ${e.message}` };
  }
  rows.push({ group, name, expect, ok: got.ok, detail: got.detail });
}

// ---------- Figma 側が変わる ----------
await pattern("Figma", "Variant の値が増えた（コードが追いついていない）", "要対応: option_added", () => {
  const s = clone(base);
  edit(s, TAG, (p) => p.Scheme.options.push("Info"));
  const r = run(s, baselineDir);
  return { ok: kinds(r, TAG).includes("option_added"), detail: kinds(r, TAG).join(",") };
});
await pattern("Figma", "Variant の値が減った", "要対応: option_removed", () => {
  const s = clone(base);
  edit(s, TAG, (p) => (p.Scheme.options = p.Scheme.options.filter((o) => o !== "Warning")));
  const r = run(s, baselineDir);
  return { ok: kinds(r, TAG).includes("option_removed"), detail: kinds(r, TAG).join(",") };
});
await pattern("Figma", "Variant の値の名前が変わった", "要対応: 追加と削除の両方", () => {
  const s = clone(base);
  edit(s, TAG, (p) => (p.Scheme.options = p.Scheme.options.map((o) => (o === "Danger" ? "Critical" : o))));
  const k = kinds(run(s, baselineDir), TAG);
  return { ok: k.includes("option_added") && k.includes("option_removed"), detail: k.join(",") };
});
await pattern("Figma", "プロパティが増えた", "要対応: unaccounted", () => {
  const s = clone(base);
  edit(s, TAG, (p) => (p["Has Icon"] = { type: "BOOLEAN" }));
  const k = kinds(run(s, baselineDir), TAG);
  return { ok: k.includes("unaccounted"), detail: k.join(",") };
});
await pattern("Figma", "プロパティが消えた", "要対応: missing_prop", () => {
  const s = clone(base);
  edit(s, TAG, (p) => delete p.Removable);
  const k = kinds(run(s, baselineDir), TAG);
  return { ok: k.includes("missing_prop"), detail: k.join(",") };
});
await pattern("Figma", "プロパティの名前が変わった", "要対応: missing_prop と unaccounted", () => {
  const s = clone(base);
  edit(s, TAG, (p) => {
    p.Text = p.Label;
    delete p.Label;
  });
  const k = kinds(run(s, baselineDir), TAG);
  return { ok: k.includes("missing_prop") && k.includes("unaccounted"), detail: k.join(",") };
});
await pattern("Figma", "プロパティの種類が変わった（真偽→Variant）", "要対応: type_mismatch", () => {
  const s = clone(base);
  edit(s, TAG, (p) => (p.Removable = { type: "VARIANT", options: ["No", "Yes"] }));
  const k = kinds(run(s, baselineDir), TAG);
  return { ok: k.includes("type_mismatch"), detail: k.join(",") };
});
await pattern("Figma", "新しい部品ができた（テンプレートが無い）", "未対応、かつ追加として見える", () => {
  const s = clone(base);
  s.components["99:1"] = { ...makeComponent({ name: "Badge", properties: { Tone: { type: "VARIANT", variantOptions: ["A"] } } }), published: true };
  const r = run(s, baselineDir);
  const added = diffSnapshots(base, s).added;
  return { ok: r.results["99:1"]?.status === "unmapped" && added.includes("99:1"), detail: `${r.results["99:1"]?.status} / added=${added}` };
});
await pattern("Figma", "部品が消えた", "Figma から削除", () => {
  const s = clone(base);
  delete s.components[TAG];
  const r = run(s, baselineDir);
  return { ok: r.results[TAG]?.status === "orphan", detail: r.results[TAG]?.status };
});
await pattern("Figma", "部品を作り直した（ノード ID が変わった）", "旧 ID が削除、新 ID が未対応", () => {
  const s = clone(base);
  s.components["99:2"] = s.components[TAG];
  delete s.components[TAG];
  const r = run(s, baselineDir);
  return { ok: r.results[TAG]?.status === "orphan" && r.results["99:2"]?.status === "unmapped", detail: `${r.results[TAG]?.status} / ${r.results["99:2"]?.status}` };
});
await pattern("Figma", "部品名だけ変わった（ノード ID は同じ）", "要対応: component_renamed（許容リストの古い名前のキー Tag はコードの部品名でもあるので、そのまま効く）", () => {
  const s = clone(base);
  s.components[TAG] = { ...makeComponent({ name: "Chip", properties: Object.fromEntries(Object.entries(base.components[TAG].props).map(([n, p]) => [n, { name: n, type: p.type, variantOptions: p.options }])) }), published: true };
  carryRenames(base, s);
  const r = run(s, baselineDir);
  const fresh = freshIssues(r, TAG);
  const ok =
    diffSnapshots(base, s).renamed.includes(TAG) &&
    fresh.some((i) => i.kind === "component_renamed" && i.from === "Tag" && i.to === "Chip") &&
    !fresh.some((i) => i.kind === "unaccounted" || i.kind === "stale_allow");
  return { ok, detail: fresh.map((i) => `${i.kind}:${i.prop ?? i.from ?? ""}`).join(",") || "検出なし" };
});
await pattern("Figma", "値の並び順だけ変わった", "変化なし", () => {
  const s = clone(base);
  edit(s, TAG, (p) => p.Scheme.options.reverse());
  return { ok: diffSnapshots(base, s).changed.length === 0, detail: `changed=${diffSnapshots(base, s).changed}` };
});
await pattern("Figma", "部品を非公開にした（ファイルには残る）", "照合は続け、未公開と分かる", () => {
  const s = clone(base);
  s.components[TAG] = { ...s.components[TAG], published: false };
  const r = run(s, baselineDir);
  return { ok: unchanged(r, TAG) && r.results[TAG]?.unpublished === true, detail: JSON.stringify({ s: r.results[TAG]?.status, u: r.results[TAG]?.unpublished }) };
});

// ---------- コード側が変わる ----------
await pattern("コード", "コンポーネントの prop 名を変えた（テンプレート未更新）", "要対応: code_prop_missing", () => {
  const dir = workCopy(({ replace }) => {
    replace("src/components/Tag.tsx", "  scheme?: TagScheme;", "  tone?: TagScheme;");
    replace("src/components/Tag.tsx", 'scheme = "brand"', 'tone: scheme = "brand"');
  });
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("code_prop_missing"), detail: k.join(",") || "検出なし" };
});
await pattern("コード", "コンポーネントの値を減らした（warning を削除）", "要対応: code_value_missing", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", ' | "warning";', ";"));
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("code_value_missing"), detail: k.join(",") || "検出なし" };
});
await pattern("コード", "コンポーネントに値を足した（コードが先行）", "参考として見える（要対応にはしない）", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", ' | "warning";', ' | "warning" | "info";'));
  const r = run(base, dir);
  return { ok: unchanged(r, TAG) && notes(r, TAG).includes("code_value_extra"), detail: `${kinds(r, TAG).join(",") || "増えた不一致なし"} notes=${notes(r, TAG)}` };
});
await pattern("コード", "コンポーネントに省略できない prop を足した（テンプレートは渡していない）", "要対応: code_required_missing", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", "  children: ReactNode;\n", '  children: ReactNode;\n  size: "small" | "medium";\n'));
  const r = run(base, dir);
  return { ok: kinds(r, TAG).includes("code_required_missing"), detail: kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "children が必須なのに、テンプレートが子を書かない（自己終了タグ）", "要対応: code_required_missing", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", "    >\n      ${label}\n    </Tag>`", "    />`"));
  const r = run(base, dir);
  return { ok: kinds(r, TAG).includes("code_required_missing"), detail: kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "必須の prop を条件付きでしか渡していない（Variant が Secondary のときだけ）", "要対応: code_required_missing（Variant=Primary のとき）", () => {
  const dir = workCopy(({ replace }) => {
    replace("src/components/Tag.tsx", "  scheme?: TagScheme;", "  scheme: TagScheme;");
    replace("code-connect/Tag.figma.ts", '${rp("scheme", scheme)}', '${variant === "secondary" ? figma.code`scheme="${scheme}"` : ""}');
  });
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "code_required_missing" && x.prop === "scheme");
  return { ok: !!i && JSON.stringify(i.when) === JSON.stringify({ any: { Variant: ["Primary"] } }), detail: i ? JSON.stringify(i.when) : kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "必須の prop を、いつも真になる条件で渡している（値を見れば常に渡している）", "一致のまま（誤検知しない）", () => {
  const dir = workCopy(({ replace }) => {
    replace("src/components/Tag.tsx", "  scheme?: TagScheme;", "  scheme: TagScheme;");
    replace("code-connect/Tag.figma.ts", '${rp("scheme", scheme)}', '${scheme ? figma.code`scheme="${scheme}"` : ""}');
  });
  const r = run(base, dir);
  return { ok: unchanged(r, TAG), detail: `${r.results[TAG]?.status} ${kinds(r, TAG).join(",") || "増えた不一致なし"}` };
});
await pattern("コード", "必須の prop を、false・undefined になりうる値の renderProp で渡している", "要対応: code_required_missing（renderProp で消える）", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", "  onRemove?: () => void;", "  onRemove: () => void;"));
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "code_required_missing" && x.prop === "onRemove");
  return { ok: !!i && i.sometimes === true && JSON.stringify(i.when) === JSON.stringify({ any: { Removable: ["false"] } }), detail: i ? `prop=${i.prop} when=${JSON.stringify(i.when)}` : kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "prop を必須にしたが、テンプレートはいつも渡している", "一致のまま（誤検知しない）", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", "  scheme?: TagScheme;", "  scheme: TagScheme;"));
  const r = run(base, dir);
  return { ok: unchanged(r, TAG), detail: `${r.results[TAG]?.status} ${kinds(r, TAG).join(",") || "増えた不一致なし"}` };
});
await pattern("コード", "コンポーネントに prop を足した（テンプレートは渡していない）", "要対応: code_prop_unmapped", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", "  variant?: TagVariant;\n", '  variant?: TagVariant;\n  size?: "small" | "medium";\n'));
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "code_prop_unmapped");
  return { ok: i?.prop === "size", detail: kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "コンポーネントにコールバックを足した（onLongPress）", "一致のまま（関数型は自動で除き、参考に残す）", () => {
  const dir = workCopy(({ replace }) => replace("src/components/Tag.tsx", "  onRemove?: () => void;\n", "  onRemove?: () => void;\n  onLongPress?: () => void;\n"));
  const r = run(base, dir);
  const skipped = (r.results[TAG]?.notes ?? []).find((n) => n.kind === "code_prop_function_skipped")?.props ?? [];
  return { ok: unchanged(r, TAG) && skipped.includes("onLongPress"), detail: `${kinds(r, TAG).join(",") || "増えた不一致なし"} 除外=${skipped}` };
});
await pattern("許容リスト", "コードにしか無い prop を許容リストの $code に書いた", "一致のまま（許容に区分と理由が残る）", () => {
  const dir = workCopy(({ replace, file }) => {
    replace("src/components/Tag.tsx", "  variant?: TagVariant;\n", '  variant?: TagVariant;\n  testID?: string;\n');
    const allow = JSON.parse(fs.readFileSync(file("ds-sync.allow.json"), "utf8"));
    allow.Tag.$code = { testID: { category: "code-only", reason: "テスト用の ID" } };
    fs.writeFileSync(file("ds-sync.allow.json"), JSON.stringify(allow));
  });
  const r = run(base, dir);
  const a = (r.results[TAG]?.allowed ?? []).find((x) => x.side === "code");
  return { ok: unchanged(r, TAG) && a?.prop === "testID" && a?.category === "code-only", detail: JSON.stringify(a ?? kinds(r, TAG)) };
});
await pattern("コード", "テンプレートが Removable を読むのに onRemove を出さなくなった（関数型なので code_prop_unmapped では拾えない）", "要対応: figma_prop_unused", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", '      ${rp("onRemove", onRemove)}\n', ""));
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "figma_prop_unused");
  return { ok: i?.prop === "Removable" && !kinds(r, TAG).includes("code_prop_unmapped"), detail: kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("Figma", "Text を空にした状態（デザイナーの入力）では、必須の children が欠けても要対応にしない", "一致のまま（code_required_missing は出ない）", () => {
  const r = run(base, baselineDir);
  return { ok: !(r.results[TAG]?.issues ?? []).some((i) => i.kind === "code_required_missing"), detail: kinds(r, TAG).join(",") || "なし" };
});
// main 自体に「一部の状態だけ例外になる」テンプレートがあるときも、ほかのずれを見逃さない
const throwOnWarning = ({ replace }) =>
  replace("code-connect/Tag.figma.ts", 'Warning: "warning" });\n', 'Warning: "warning" });\nif (scheme === "warning") throw new Error("Warning はまだ");\n');
await pattern("コード", "Scheme=Warning だけ例外になる Tag で、onRemove を出さなくなった（S2）", "要対応: figma_prop_unused（例外があっても判定を止めない）", () => {
  const before = run(base, workCopy(throwOnWarning));
  const after = run(base, workCopy((x) => {
    throwOnWarning(x);
    x.replace("code-connect/Tag.figma.ts", '      ${rp("onRemove", onRemove)}\n', "");
  }));
  const fresh = regressions(before, after).find((x) => x.id === TAG)?.issues ?? [];
  return { ok: fresh.some((i) => i.kind === "figma_prop_unused" && i.prop === "Removable"), detail: fresh.map((i) => `${i.kind}:${i.prop}`).join(",") || "検出なし" };
});
await pattern("Figma", "Scheme=Warning だけ例外になる Tag に、Figma で Has Badge を足した（S1）", "要対応: unaccounted（例外があっても判定を止めない）", () => {
  const dir = workCopy(throwOnWarning);
  const s = clone(base);
  edit(s, TAG, (p) => (p["Has Badge"] = { type: "BOOLEAN" }));
  const fresh = regressions(run(base, dir), run(s, dir)).find((x) => x.id === TAG)?.issues ?? [];
  return { ok: fresh.some((i) => i.kind === "unaccounted" && i.prop === "Has Badge"), detail: fresh.map((i) => `${i.kind}:${i.prop}`).join(",") || "検出なし" };
});
await pattern("コード", "コンポーネントのファイルを消した・移した", "要対応: source_missing", () => {
  const dir = workCopy(({ file }) => fs.renameSync(file("src/components/Tag.tsx"), file("src/components/Chip.tsx")));
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("source_missing"), detail: k.join(",") || "検出なし" };
});
await pattern("コード", "テンプレートの対応表から値を消した", "要対応: option_added（PR で落ちる）", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", ', Warning: "warning"', ""));
  const r = run(base, dir);
  return { ok: kinds(r, TAG).includes("option_added") && regressions(baseline, r).length > 0, detail: kinds(r, TAG).join(",") };
});
await pattern("コード", "テンプレートのプロパティ名を打ち間違えた", "要対応: missing_prop", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", 'getEnum("Variant"', 'getEnum("Varient"'));
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("missing_prop"), detail: k.join(",") };
});
await pattern("コード", "テンプレートの読み方を間違えた（Variant を getString）", "要対応: type_mismatch", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", 'instance.getString("Label")', 'instance.getString("Variant")'));
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("type_mismatch"), detail: k.join(",") };
});
await pattern("コード", "テンプレートを消した", "PR で落ちる（一致→未対応）", () => {
  const dir = workCopy(({ file }) => fs.rmSync(file("code-connect/Tag.figma.ts")));
  const r = run(base, dir);
  return { ok: r.results[TAG]?.status === "unmapped" && regressions(baseline, r).some((x) => x.id === TAG), detail: `${r.results[TAG]?.status} regressions=${regressions(baseline, r).map((x) => x.id)}` };
});
await pattern("コード", "同じノードにテンプレートが2つ", "要対応: duplicate_template", () => {
  const dir = workCopy(({ file }) => fs.copyFileSync(file("code-connect/Tag.figma.ts"), file("code-connect/Tag2.figma.ts")));
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("duplicate_template"), detail: k.join(",") || "検出なし" };
});
await pattern("コード", "テンプレートが別の部品のノードを指している", "要対応（中身が合わない）", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", "node-id=7-654", "node-id=6-508"));
  const k = kinds(run(base, dir), SWITCH);
  return { ok: k.length > 0, detail: k.join(",") || "検出なし" };
});

await pattern("コード", "React: Button の prop 名を変えた（型が入り組んだ部品でも拾う）", "要対応: code_prop_missing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-pattern-react-"));
  for (const e of ["src", "figma.config.json", "tsconfig.json", "package.json", "docs"]) fs.cpSync(path.join(reactDir, e), path.join(dir, e), { recursive: true });
  if (fs.existsSync(path.join(reactDir, "node_modules"))) fs.symlinkSync(path.join(reactDir, "node_modules"), path.join(dir, "node_modules"));
  const f = path.join(dir, "src/ui/primitives/Button/Button.tsx");
  const text = fs.readFileSync(f, "utf8");
  const from = 'export type ButtonProps = DistributiveOmit<ButtonBaseProps, "variant"> & {\n  variant?:';
  if (!text.includes(from)) throw new Error("pattern setup: Button props changed shape");
  fs.writeFileSync(f, text.replace(from, from.replace("  variant?:", "  tone?:")));
  const react = config.platforms.find((p) => p.id === "react");
  const r = checkPlatform({ snapshot: base, manifest: buildManifest({ repoDir: dir, platform: react, snapshot: base }) });
  const k = regressions(reactBaseline(), r).find((x) => x.id === BUTTON)?.issues.map((i) => i.kind) ?? [];
  return { ok: k.includes("code_prop_missing"), detail: k.join(",") || `検出なし ${JSON.stringify(r.results[BUTTON]?.notes ?? [])}` };
});

await pattern("コード", "React: PaginationPage の current を必須にした（State が Default・Hover だと false で消える）", "要対応: code_required_missing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-pattern-react-"));
  for (const e of ["src", "figma.config.json", "tsconfig.json", "package.json", "docs"]) fs.cpSync(path.join(reactDir, e), path.join(dir, e), { recursive: true });
  if (fs.existsSync(path.join(reactDir, "node_modules"))) fs.symlinkSync(path.join(reactDir, "node_modules"), path.join(dir, "node_modules"));
  const f = path.join(dir, "src/ui/primitives/Pagination/Pagination.tsx");
  const text = fs.readFileSync(f, "utf8");
  if (!text.includes("current?: boolean")) throw new Error("pattern setup: PaginationPage props changed shape");
  fs.writeFileSync(f, text.replace("current?: boolean", "current: boolean"));
  const react = config.platforms.find((p) => p.id === "react");
  const r = checkPlatform({ snapshot: base, manifest: buildManifest({ repoDir: dir, platform: react, snapshot: base }) });
  const hit = regressions(reactBaseline(), r).find((x) => x.issues.some((i) => i.kind === "code_required_missing" && i.prop === "current"));
  const i = hit?.issues.find((x) => x.prop === "current");
  return { ok: !!hit && JSON.stringify(i.when) === JSON.stringify({ any: { State: ["Default", "Hover"] } }), detail: hit ? `${hit.name}: ${JSON.stringify(i.when)}` : "検出なし" };
});

await pattern("コード", "換算型の対応（Platform を見て padding を決める）では「コードが先行」を出さない", "Card Grid Reviews に参考なし、Tooltip にはあり", () => {
  const react = config.platforms.find((p) => p.id === "react");
  const r = checkPlatform({ snapshot: base, manifest: buildManifest({ repoDir: reactDir, platform: react, snapshot: base }) });
  const cardGrid = notes(r, "7:1889").filter((k) => k === "code_value_extra");
  const tooltip = notes(r, "7:931");
  return { ok: cardGrid.length === 0 && tooltip.includes("code_value_extra"), detail: `Card Grid Reviews=${cardGrid.join(",") || "なし"} / Tooltip=${tooltip.join(",") || "なし"}` };
});

await pattern("コード", "SwiftUI: テンプレートから children: の引数を消した（PulseAccordion）", "要対応: code_prop_unmapped（全部品向けの許容でまとめて隠さない）", () => {
  if (!fs.existsSync(swiftDir)) throw new Error(`Swift リポジトリが無い: ${swiftDir}`);
  const swift = config.platforms.find((p) => p.id === "swift");
  const copy = (mutate) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-pattern-swift-"));
    fs.cpSync(swiftDir, dir, { recursive: true, filter: (f) => !/[\\/](node_modules|\.build|\.git)$/.test(f) });
    mutate?.(dir);
    return checkPlatform({ snapshot: base, manifest: buildManifest({ repoDir: dir, platform: swift, snapshot: base }) });
  };
  const ACCORDION = "5:14082";
  const before = copy();
  const after = copy((dir) => {
    const f = path.join(dir, "code-connect", "components", "PulseAccordion.figma.ts");
    const text = fs.readFileSync(f, "utf8");
    const from = ",\n    children: AnyView(VStack(alignment: .leading) { ${nested} })";
    if (!text.includes(from)) throw new Error("pattern setup: PulseAccordion template changed shape");
    fs.writeFileSync(f, text.replace(from, ""));
  });
  const fresh = regressions(before, after).find((x) => x.id === ACCORDION)?.issues ?? [];
  return { ok: fresh.some((i) => i.kind === "code_prop_unmapped" && i.prop === "children"), detail: fresh.map((i) => `${i.kind}:${i.prop}`).join(",") || "検出なし" };
});

// ---------- 入れ子の部品・子レイヤー（snapshot の形式 2 のレイヤーの記録）----------
// Pricing Card まわりのレイヤーは、REST の応答の形の fixture（実ファイルの構造）から layersOf で作る
const restNodes = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "rest-nodes.json"), "utf8")).nodes;
function withLayers(snap) {
  const known = new Set(Object.keys(snap.components));
  for (const [id, e] of Object.entries(restNodes)) if (snap.components[id]) snap.components[id].layers = layersOf(e.document, e, known);
  return snap;
}
const PRICING = "5:14752";
const reactRun = (snap) => checkPlatform({ snapshot: snap, manifest: buildManifest({ repoDir: reactDir, platform: config.platforms.find((p) => p.id === "react"), snapshot: snap }) });
let layeredBase;
const reactLayeredBaseline = () => (layeredBase ??= reactRun(withLayers(clone(base))));
await pattern("Figma", "入れ子の部品の property 名が変わった（Text Price の Currency。Pricing Card のテンプレートが findInstance で読む）", "要対応: Pricing Card に missing_prop（layer: Text Price）", () => {
  const s = withLayers(clone(base));
  edit(s, "7:869", (p) => {
    p["Currency Symbol"] = p.Currency;
    delete p.Currency;
  });
  withLayers(s);
  const r = reactRun(s);
  const fresh = regressions(reactLayeredBaseline(), r).find((x) => x.id === PRICING)?.issues ?? [];
  return { ok: fresh.some((i) => i.kind === "missing_prop" && i.prop === "Currency" && i.layer === "Text Price"), detail: fresh.map((i) => `${i.kind}:${i.prop}@${i.layer ?? "-"}`).join(",") || "検出なし" };
});
await pattern("Figma", "子レイヤーの名前が変わった（Pricing Card の Text Price → Price）", "要対応: missing_layer", () => {
  const s = withLayers(clone(base));
  s.components[PRICING].layers = s.components[PRICING].layers.map((l) => (l.name === "Text Price" ? { ...l, name: "Price" } : l));
  const r = reactRun(s);
  const fresh = regressions(reactLayeredBaseline(), r).find((x) => x.id === PRICING)?.issues ?? [];
  return { ok: fresh.some((i) => i.kind === "missing_layer" && i.layer === "Text Price"), detail: fresh.map((i) => `${i.kind}:${i.layer}`).join(",") || "検出なし" };
});
await pattern("Figma", "入れ子の部品の Variant に値が増えた（Button の Variant に Danger。Pricing Card が対応表で読む）", "要対応: Pricing Card に option_added（layer: Button）", () => {
  const s = withLayers(clone(base));
  edit(s, BUTTON, (p) => p.Variant.options.push("Danger"));
  withLayers(s);
  const r = reactRun(s);
  const fresh = regressions(reactLayeredBaseline(), r).find((x) => x.id === PRICING)?.issues ?? [];
  return { ok: fresh.some((i) => i.kind === "option_added" && i.layer === "Button"), detail: fresh.map((i) => `${i.kind}:${i.prop}@${i.layer ?? "-"}`).join(",") || "検出なし" };
});
await pattern("Figma", "レイヤーを記録した snapshot に切り替えた（main の React）", "増えた不一致なし（初回の切り替えでずれを作らない）", () => {
  const fresh = regressions(reactBaseline(), reactLayeredBaseline());
  return { ok: fresh.length === 0, detail: fresh.map((x) => `${x.name}: ${x.issues.map((i) => i.kind).join(",")}`).join(" / ") || "増えた不一致なし" };
});

// ---------- テンプレートそのもの（実行・出力・imports）----------
await pattern("コード", "テンプレートが JavaScript として読めない（照合そのものを止めない）", "要対応: その部品だけ template_error", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", "export default {", "const broken = (\nexport default {"));
  const r = run(base, dir);
  const others = regressions(baseline, r).filter((x) => x.id !== TAG);
  return { ok: kinds(r, TAG).includes("template_error") && !others.length, detail: `${kinds(r, TAG).join(",")} / ほか ${others.length} 件` };
});
await pattern("コード", "出力の一番外側の要素名を打ち間違えた（<Tagg>）", "要対応: code_root_mismatch", () => {
  const dir = workCopy(({ replace }) => {
    replace("code-connect/Tag.figma.ts", "figma.code`<Tag", "figma.code`<Tagg");
    replace("code-connect/Tag.figma.ts", "</Tag>`", "</Tagg>`");
  });
  const k = kinds(run(base, dir), TAG);
  return { ok: k.includes("code_root_mismatch"), detail: k.join(",") || "検出なし" };
});
await pattern("コード", "imports の名前を打ち間違えた（import { Tags }）", "要対応: import_missing", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", "import { Tag } from", "import { Tags } from"));
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "import_missing");
  return { ok: i?.prop === "Tags", detail: kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "imports のモジュール名を打ち間違えた（from \"mnoritake-ds-react-nativ\"）", "要対応: import_missing", () => {
  const dir = workCopy(({ replace }) => replace("code-connect/Tag.figma.ts", 'from "mnoritake-ds-react-native"', 'from "mnoritake-ds-react-nativ"'));
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "import_missing");
  return { ok: !!i && !i.prop, detail: kinds(r, TAG).join(",") || "検出なし" };
});
await pattern("コード", "コンポーネントから prop を消した（テンプレートは渡したまま。似た名前の prop も無い）", "要対応: code_prop_missing（「コードから消えた」）", () => {
  const dir = workCopy(({ replace }) => {
    replace("src/components/Tag.tsx", "  scheme?: TagScheme;\n", "");
    replace("src/components/Tag.tsx", 'scheme = "brand"', 'scheme: _scheme = "brand"');
  });
  const r = run(base, dir);
  const i = freshIssues(r, TAG).find((x) => x.kind === "code_prop_missing");
  return { ok: !!i && /コードから消えた/.test(describeIssue(i)), detail: i ? describeIssue(i) : kinds(r, TAG).join(",") || "検出なし" };
});

// ---------- 許容リスト ----------
await pattern("許容リスト", "許容したプロパティが Figma から消えた（古い許容）", "要対応: stale_allow", () => {
  const s = clone(base);
  edit(s, TAG, (p) => delete p.State);
  const k = kinds(run(s, baselineDir), TAG);
  return { ok: k.includes("stale_allow"), detail: k.join(",") || "検出なし" };
});

// ---------- 運用 ----------
await pattern("運用", "Figma のトークンが切れた", "失敗として見える（黙って通らない）", async () => {
  const { fetchSnapshot } = await import("../lib/figma.mjs");
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("expired", { status: 403 });
  try {
    await fetchSnapshot({ fileKey: "f", token: "t" });
    return { ok: false, detail: "通ってしまった" };
  } catch (e) {
    return { ok: /403/.test(e.message), detail: e.message.slice(0, 60) };
  } finally {
    globalThis.fetch = real;
  }
});

const width = Math.max(...rows.map((r) => r.name.length));
let group = "";
for (const r of rows) {
  if (r.group !== group) console.log(`\n[${(group = r.group)}]`);
  console.log(`${r.ok ? "検出 " : "穴   "} ${r.name.padEnd(width)}  期待: ${r.expect}  結果: ${r.detail ?? ""}`);
}
console.log(`
[検出しないもの（既知の限界。README の「限界」）]
- selector（関数）で探す findConnectedInstances / findLayers の取りこぼし（何を探しているかが関数の中にあり、名前が分からない）
- slot を持つ部品・slot の既定の中身にしか無いレイヤーの有無（中身はデザイナーが入れるので、無くてもずれにしない）
- SelectorOptions の path（親レイヤーの名前）: レイヤーは名前だけで探す
- プロパティの既定値の変更: 見た目の調整で反応しないよう、わざと比べていない
- インスタンス入れ替えの候補（preferred values）の変更: 比べていない
- 出したコード例の型（tsc / swift build はかけない。比べるのは名前と値と imports）
- 公開した後の未公開の編集: ファイルの今の状態を読むので、照合に入る`);

const holes = rows.filter((r) => !r.ok);
console.log(`\n${rows.length} パターン中、期待どおり ${rows.length - holes.length}、穴 ${holes.length}`);
if (holes.length) process.exitCode = 1;
