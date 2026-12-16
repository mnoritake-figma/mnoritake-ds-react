// Swift code ↔ template checks, read through the compiler's symbol graph.
//
// Part 1 (anywhere): the symbol graph reader against a fixture in the compiler's output format —
//   typealiases, optional types, external labels, unlabelled arguments, closures, arrays, cases
//   with associated values, a type with no public init.
// Part 2 (macOS with Swift): edit a copy of the Swift repository the way a developer would,
//   rebuild its symbol graph with the repository's own script, and check that ds-sync reports the
//   change (or, for refactors that keep the API, does not). Only with --with-swift (the macOS
//   workflow): Linux runners have Swift too, but no SwiftUI.
//
//   node sync/test/swift-code.mjs [--swift ../mnoritake-ds-swift] [--with-swift]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, checkRequired, regressions } from "../lib/check.mjs";
import { readSwiftSymbolGraph } from "../lib/code/swift-symbolgraph.mjs";
import { buildManifest } from "../lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const config = JSON.parse(fs.readFileSync(path.join(sync, "platforms.json"), "utf8"));
const arg = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const flag = (n) => process.argv.includes(`--${n}`);
const rows = [];
const record = (name, ok, detail) => {
  rows.push({ name, ok });
  console.log(`${ok ? "ok  " : "NG  "} ${name}${ok || !detail ? "" : `\n     got ${JSON.stringify(detail)}`}`);
};
const plain = (props) => props && Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v ? [...v].sort() : null]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── Part 1: reader ──────────────────────────────────────────────────────────────────────────
console.log("■ symbol graph の読み取り（fixture）");
{
  const target = (name) => ({ id: name, file: fileURLToPath(import.meta.url), name });
  const r = readSwiftSymbolGraph(here, ["PulseTag", "PulseChip", "PulseBadge", "Nope"].map(target), { symbolGraph: "fixtures/PulseDS.symbols.json" });
  const tag = plain(r.PulseTag.props);
  record("init の引数ラベル（外部ラベル scheme、内部名 s）を読む", "scheme" in tag && !("s" in tag), tag);
  record("enum の case を読む", same(tag.scheme, ["brand", "danger", "neutral", "positive", "warning"]), tag.scheme);
  record("typealias をたどり、省略可能（?）でも case を読む", same(tag.state, ["default", "hover"]), tag.state);
  record("入れ子の型（PulseTag.VariantValue）と、関連値つきの case（custom(_:) → custom）", same(tag.variant, ["custom", "primary", "secondary"]), tag.variant);
  record("配列・クロージャ・他モジュールの型は「値は問わない」", tag.textContent === null && tag.action === null && tag.children === null, tag);
  record("init が複数あれば引数を合わせる（init(_:size:) の size）、ラベルなしは数えない", "size" in tag && !("_" in tag), tag);
  record("public な init が無い型は、受け取る引数なし", r.PulseChip.status === "ok" && same(plain(r.PulseChip.props), {}), r.PulseChip);
  record("型の typealias（PulseBadge = PulseTag）をたどる", same(plain(r.PulseBadge.props), tag), r.PulseBadge);
  record("宣言が無い型は no-export", r.Nope.status === "no-export", r.Nope);
  // 省略できない引数（init の宣言の ` = …` から読む）
  const sigs = r.PulseTag.signatures ?? [];
  const main = sigs.find((x) => x.params.includes("removable"));
  const short = sigs.find((x) => x.params.includes("size"));
  record("init ごとに、既定値の無い引数を読む（label だけが必須）", same(main?.required, ["label"]), sigs);
  record("ラベルなしで既定値の無い引数を数える（init(_:size:) の 1 個）", short?.requiredPositional === 1 && same(short?.required, []), short);
  // 必須の判定は、テンプレートを実行して読んだ呼び出し（状態ごと）に対して行う。ここでは 1 状態ぶんを手で作る
  const call = (labels, extra = {}) => ({ state: {}, call: { root: "PulseTag", args: labels.map((prop) => ({ prop, value: { kind: "literal", value: true } })), children: false, spread: false, positional: 0, trailingClosures: 0, problems: [], ...extra } });
  const judge = (labels, extra = {}, code = r.PulseTag) => {
    const issues = [];
    const notes = [];
    const runs = [call(labels, extra)];
    checkRequired({ component: "PulseTag", run: { dims: [], runs }, calls: runs, code, issues, notes });
    return { issues, notes };
  };
  record("必須の label を渡していれば一致", judge(["label", "scheme"]).issues.length === 0);
  const noLabel = judge(["removable", "scheme"]).issues;
  record("必須の label を渡していなければ要対応", noLabel[0]?.kind === "code_required_missing" && noLabel[0]?.prop === "label", noLabel);
  record("別の init（位置引数＋size）で呼べるなら一致", judge(["size"], { positional: 1 }).issues.length === 0, judge(["size"], { positional: 1 }));
  const closure = judge([], { trailingClosures: 1 });
  record("後置クロージャで渡す引数が読み切れない状態は判定せず、参考に残す", closure.issues.length === 0 && closure.notes[0]?.kind === "code_required_unjudged", closure);
  const old = readSwiftSymbolGraph(here, [target("PulseTag")], { symbolGraph: "fixtures/PulseDS.symbols.json" });
  delete old.PulseTag.signatures; // 既定値の情報が無い古い symbol graph
  record("既定値の情報が無い古い symbol graph では判定しない（照合側は signatures が無ければ呼ばない）", !old.PulseTag.signatures?.length);
  // コードの props（init の引数ラベル）の種類
  record("クロージャ型の引数（action）は関数として読む", r.PulseTag.info?.action?.function === true && r.PulseTag.info?.label?.function === false, r.PulseTag.info);
  const missing = readSwiftSymbolGraph(here, [target("PulseTag")], { symbolGraph: "fixtures/none.json" });
  record("symbol graph が無ければ unresolved（理由つき）", missing.PulseTag.status === "unresolved" && !!missing.PulseTag.reason, missing.PulseTag);
}

// ── Part 2: real Swift edits ────────────────────────────────────────────────────────────────
const hasSwift = (() => {
  try {
    execFileSync("swift", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
if (!flag("with-swift")) {
  console.log("\n■ Swift のコードを書き換えるパターン: 飛ばす（--with-swift を付けて macOS で動かす）");
} else if (!hasSwift) {
  record("swift が使える", false);
} else {
  console.log("\n■ Swift のコードを書き換えるパターン（symbol graph を作り直して照合）");
  const swiftDir = path.resolve(arg("swift", path.join(sync, "..", "..", "mnoritake-ds-swift")));
  const platform = config.platforms.find((p) => p.id === "swift");
  const snapshot = JSON.parse(fs.readFileSync(path.join(sync, "state", "figma-snapshot.json"), "utf8"));
  const TAG = "7:654";
  const TAG_SWIFT = "Sources/PulseDS/Generated/PulseTag.swift";
  const TAG_TEMPLATE = "code-connect/components/PulseTag.figma.ts";
  const SCHEME = ["brand", "danger", "neutral", "positive", "warning"];

  // One copy, edited and restored in place, so each rebuild is incremental.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-swift-"));
  fs.cpSync(swiftDir, dir, { recursive: true, filter: (s) => !/[\\/](node_modules|\.build|\.git)$/.test(s) });
  const file = (rel) => path.join(dir, rel);
  const generate = () => execFileSync(path.join(dir, "scripts", "symbol-graph.sh"), { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  const run = () => {
    generate();
    const manifest = buildManifest({ repoDir: dir, platform, snapshot });
    const r = checkPlatform({ snapshot, manifest });
    const scheme = manifest.templates[TAG]?.code?.props?.scheme;
    const added = baseReport ? regressions(baseReport, r).find((x) => x.id === TAG)?.issues ?? [] : r.results[TAG]?.issues ?? [];
    lastReport = r;
    return {
      // 基準（書き換え前）から増えた不一致があれば drift、無ければ in_sync
      status: added.length ? "drift" : "in_sync",
      issues: added.map((i) => i.kind),
      notes: (r.results[TAG]?.notes ?? []).map((i) => i.kind),
      scheme: scheme ? [...scheme].sort() : scheme,
      drift: Object.values(r.results).filter((x) => (x.issues ?? []).some((i) => !["code_prop_unmapped"].includes(i.kind))).length,
      checked: Object.values(manifest.templates).filter((t) => t.code?.status === "ok").length,
    };
  };
  let baseReport = null;
  let lastReport = null;
  const base = run();
  baseReport = lastReport;
  record(`基準: コードのみの props（code_prop_unmapped）以外の要対応 0 件、コードまで照合 ${base.checked} 本`, base.drift === 0 && base.checked > 0, base);

  function pattern(name, expect, mutate) {
    const saved = new Map();
    const touch = (rel) => {
      if (!saved.has(rel)) saved.set(rel, fs.existsSync(file(rel)) ? fs.readFileSync(file(rel)) : null);
    };
    const replace = (rel, from, to) => {
      touch(rel);
      const text = fs.readFileSync(file(rel), "utf8");
      if (!text.includes(from)) throw new Error(`setup: "${from}" not in ${rel}`);
      fs.writeFileSync(file(rel), text.replace(from, to));
    };
    const write = (rel, text) => {
      touch(rel);
      fs.writeFileSync(file(rel), text);
    };
    const read = (rel) => fs.readFileSync(file(rel), "utf8");
    let got;
    try {
      mutate({ replace, write, read });
      got = run();
    } catch (e) {
      got = { error: String(e.message).split("\n")[0] };
    } finally {
      for (const [rel, data] of saved) data === null ? fs.rmSync(file(rel), { force: true }) : fs.writeFileSync(file(rel), data);
    }
    const ok =
      !got.error &&
      got.status === expect.status &&
      (expect.issues ?? []).every((k) => got.issues.includes(k)) &&
      (expect.issues?.length ? true : got.issues.length === 0) &&
      (expect.notes ?? []).every((k) => got.notes.includes(k)) &&
      (expect.scheme === undefined || same(got.scheme, expect.scheme));
    record(name, ok, got);
  }
  const enumBlock = (text) => /    public enum SchemeValue[\s\S]*?\n    }\n/.exec(text)[0];

  // Code changes that break the call the template writes → 要対応
  pattern("コード: init の引数名を変える（scheme → tone）", { status: "drift", issues: ["code_prop_missing"] }, ({ replace }) =>
    // external label only, so the body (scheme.rawValue) still compiles
    replace(TAG_SWIFT, "`scheme`: SchemeValue", "tone `scheme`: SchemeValue"));
  pattern("コード: enum の case を消す（warning）", { status: "drift", issues: ["code_value_missing"] }, ({ replace }) =>
    replace(TAG_SWIFT, '        case `warning` = "Warning"\n', ""));
  pattern("コード: case 名を変える（danger → critical）", { status: "drift", issues: ["code_value_missing"] }, ({ replace }) =>
    replace(TAG_SWIFT, "case `danger` =", "case `critical` ="));
  pattern("コード: 型の名前を変える（PulseTag → PulseChip）", { status: "drift", issues: ["code_export_missing"] }, ({ replace }) =>
    replace(TAG_SWIFT, "public struct PulseTag: View", "public struct PulseChip: View"));
  pattern("コード: init を internal にする（外から呼べない）", { status: "drift", issues: ["code_prop_missing"] }, ({ replace }) =>
    replace(TAG_SWIFT, "    public init(", "    init("));
  pattern("コード: 引数の型を enum から String に変える（値は確かめられなくなるだけ）", { status: "in_sync" }, ({ replace }) => {
    replace(TAG_SWIFT, "`scheme`: SchemeValue = .`brand`", "`scheme`: String = \"Brand\"");
    replace(TAG_SWIFT, '"Scheme": scheme.rawValue', '"Scheme": scheme');
  });

  // 省略できない引数（C4 と同じ形）→ 要対応
  pattern("コード: 既存の init に既定値の無い引数を足す（テンプレートは渡していない）", { status: "drift", issues: ["code_required_missing"] }, ({ replace }) =>
    replace(TAG_SWIFT, "action: @escaping () -> Void = {}) {", "action: @escaping () -> Void = {}, accessibilityID: String) {"));
  pattern("コード: 引数の既定値を外す（textContent）", { status: "drift", issues: ["code_required_missing"] }, ({ replace }) =>
    replace(TAG_SWIFT, "textContent: [String] = []", "textContent: [String]"));
  pattern("書き方: 必須の引数を持つ init を extension で足す（既存の init で呼べる）", { status: "in_sync", scheme: SCHEME }, ({ write }) =>
    write("Sources/PulseDS/PulseTag+Convenience.swift", "import SwiftUI\n\npublic extension PulseTag {\n    init(_ text: String, tone: SchemeValue) {\n        self.init(label: text, scheme: tone)\n    }\n}\n"));

  // Code ahead of Figma → 一致のまま参考を出す
  pattern("コード: case を足す（info）→ 参考: コードが先行", { status: "in_sync", notes: ["code_value_extra"] }, ({ replace }) =>
    replace(TAG_SWIFT, '        case `warning` = "Warning"\n', '        case `warning` = "Warning"\n        case `info` = "Info"\n'));

  // Template changes that the code does not follow → 要対応
  pattern("テンプレート: コードに無い引数を渡す（size:）", { status: "drift", issues: ["code_prop_missing"] }, ({ replace }) =>
    // テンプレートは JS のテンプレート文字列なので、バッククォートを入れると JS として壊れる（それは template_error）。
    replace(TAG_TEMPLATE, "    variant: ${p4}\n", "    variant: ${p4},\n    size: .small\n"));

  // Refactors that keep the API → 一致のまま（誤検出しない。case も読めていること）
  pattern("書き方: 外部ラベルと内部名を分ける（scheme s:）", { status: "in_sync", scheme: SCHEME }, ({ replace }) => {
    replace(TAG_SWIFT, "`scheme`: SchemeValue = .`brand`", "scheme s: SchemeValue = .`brand`");
    replace(TAG_SWIFT, '"Scheme": scheme.rawValue', '"Scheme": s.rawValue');
  });
  pattern("書き方: enum を別ファイルのトップレベルに移し、typealias でつなぐ", { status: "in_sync", scheme: SCHEME }, ({ read, write }) => {
    const text = read(TAG_SWIFT);
    const block = enumBlock(text);
    write(TAG_SWIFT, text.replace(block, "    public typealias SchemeValue = TagScheme\n"));
    write("Sources/PulseDS/TagScheme.swift", block.replace("public enum SchemeValue", "public enum TagScheme").replace(/^ {4}/gm, "") + "\n");
  });
  pattern("書き方: case を1行にまとめる（case brand, neutral, …）", { status: "in_sync", scheme: SCHEME }, ({ read, write }) => {
    const text = read(TAG_SWIFT);
    write(TAG_SWIFT, text.replace(enumBlock(text), "    public enum SchemeValue: String, CaseIterable {\n        case brand = \"Brand\", neutral = \"Neutral\", positive = \"Positive\", danger = \"Danger\", warning = \"Warning\"\n    }\n"));
  });
  pattern("書き方: init を extension に移す", { status: "in_sync", scheme: SCHEME }, ({ read, write }) => {
    const text = read(TAG_SWIFT);
    const init = /    public init\([\s\S]*?\n    }\n/.exec(text)[0];
    write(TAG_SWIFT, text.replace(init, "").replace(/private let /g, "let ") + `\nextension PulseTag {\n${init}}\n`);
  });
  fs.rmSync(dir, { recursive: true, force: true });
}

const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length} 件中、期待どおり ${rows.length - failed}`);
process.exit(failed ? 1 : 0);
