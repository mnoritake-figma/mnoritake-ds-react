// Unit tests for running templates (instead of parsing them), on fixtures in
// sync/test/fixtures/run-repo. Each fixture is a way of writing a template that the old static
// reader missed; each test runs it in every Figma state and checks what was recorded.
//   node sync/test/run-templates.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, issueKey, regressions } from "../lib/check.mjs";
import { makeComponent } from "../lib/figma.mjs";
import { readOutput } from "../lib/run/read-output.mjs";
import { enumerateStates } from "../lib/run/states.mjs";
import { buildManifest, parseAllowlist } from "../lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const fixture = path.join(here, "fixtures", "run-repo");
const platform = { id: "fixture", repo: "example/fixture", figmaConfig: "figma.config.json", allowlist: "allow.json", codeCheck: "typescript" };

const component = (name, props) => ({
  ...makeComponent({ name, properties: Object.fromEntries(Object.entries(props).map(([n, p]) => [n, { name: n, type: p.type, variantOptions: p.options }])) }),
  published: true,
});
const V = (...options) => ({ type: "VARIANT", options });
const B = { type: "BOOLEAN" };
const T = { type: "TEXT" };
function snapshot(extra = {}) {
  return {
    components: {
      "1:1": component("Inline Enum", { Size: V("Small", "Medium", "Large") }),
      "1:2": component("Ternary Var", { "Has Label": B, Label: T }),
      "1:3": component("Boolean No False", { "Has Icon": B }),
      "1:4": component("Nested Map", { Kind: V("Info", "Error"), Level: V("Low", "High") }),
      "1:5": component("And Attribute", { Dismissible: B }),
      "1:6": component("Spread", { Size: V("Small", "Medium"), Opaque: B }),
      "2:1": component("Action", { Label: T }),
      "3:1": component("Throws", { Size: V("Small", "Medium") }),
      "3:2": component("Broken", {}),
      ...extra,
    },
  };
}

/** A copy of the fixture repository (some tests add files, e.g. a package under node_modules). */
function workCopy(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-run-"));
  fs.cpSync(fixture, dir, { recursive: true });
  mutate?.(dir);
  return dir;
}
const check = (snap, dir = fixture) => checkPlatform({ snapshot: snap, manifest: buildManifest({ repoDir: dir, platform, snapshot: snap }) });
const issues = (r, id, kind) => (r.results[id]?.issues ?? []).filter((i) => !kind || i.kind === kind);
const notes = (r, id, kind) => (r.results[id]?.notes ?? []).filter((i) => !kind || i.kind === kind);

const rows = [];
async function test(name, fn) {
  try {
    await fn();
    rows.push(`ok   ${name}`);
  } catch (e) {
    rows.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
}

const base = check(snapshot());

// ── 書き方の取りこぼし（静的な読み取りで漏れた形）──────────────────────────────────────────
await test("形 1: rp(getEnum(…)) の直書きでも、Size を使っていると分かり、対応表の値を記録する", () => {
  assert.deepEqual(issues(base, "1:1", "unaccounted"), []);
  assert.deepEqual(issues(base, "1:1", "option_added"), [{ kind: "option_added", prop: "Size", values: ["Medium"] }]);
  // 出した値 large はコードの size（small | medium）に無い
  assert.deepEqual(issues(base, "1:1", "code_value_missing"), [{ kind: "code_value_missing", prop: "size", values: ["large"], component: "Badge" }]);
});

await test("形 2: 三項演算子で作った変数（Has Label ? getString(\"Label\") : undefined）。Label を使っていて、Has Label=false で必須の label が消える（Label が空の状態は必須の確認から外す）", () => {
  assert.deepEqual(issues(base, "1:2", "unaccounted"), []);
  assert.deepEqual(issues(base, "1:2", "figma_prop_unused"), []);
  const [i] = issues(base, "1:2", "code_required_missing");
  assert.equal(i.prop, "label");
  assert.deepEqual(i.when, { any: { "Has Label": ["false"] } });
  assert.equal(i.states, 1);
  assert.equal(i.of, 2, "Label が空の 2 状態は数えない");
  assert.equal(base.results["1:2"].run.states, 4, "空の状態も実行はしている");
});

await test("形 3: getBoolean の対応表に false キーが無い → false のとき undefined で、必須の icon が消える", () => {
  const [i] = issues(base, "1:3", "code_required_missing");
  assert.equal(i.prop, "icon");
  assert.deepEqual(i.when, { any: { "Has Icon": ["false"] } });
  assert.deepEqual(issues(base, "1:3", "option_added"), [], "getBoolean の対応表のキー不足は option_added にしない");
});

await test("形 4: 入れ子の対応表の内側の undefined（Kind=Info かつ Level=High のときだけ消える）", () => {
  const [i] = issues(base, "1:4", "code_required_missing");
  assert.equal(i.prop, "tone");
  assert.equal(i.states, 1);
  assert.deepEqual(i.when, { some: { Kind: ["Info"], Level: ["High"] } });
  assert.match(i.sample, /Kind=Info, Level=High/);
  assert.deepEqual(issues(base, "1:4", "unaccounted"), [], "内側の getEnum の Level も使っていると分かる");
});

await test("形 5: && で条件付きの属性。Dismissible=false のとき dismissLabel が無く、false は何も出さないものとして注記", () => {
  const [i] = issues(base, "1:5", "code_required_missing");
  assert.equal(i.prop, "dismissLabel");
  assert.deepEqual(i.when, { any: { Dismissible: ["false"] } });
  assert.ok(base.results["1:5"].run.warnings.some((w) => /false/.test(w)), "実行の記録（report の run.warnings）に残る");
  assert.deepEqual(issues(base, "1:5", "code_prop_missing"), [], "false を属性名と読まない");
});

await test("形 6: {...} の展開。オブジェクトリテラルの中身は props として読み、変数の展開の状態は必須を判定しない", () => {
  assert.deepEqual(issues(base, "1:6", "code_required_missing"), []);
  assert.deepEqual(issues(base, "1:6", "code_value_missing"), []);
  assert.deepEqual(notes(base, "1:6", "code_required_unjudged").map((n) => n.states), [2]);
  assert.deepEqual(issues(base, "1:6", "unaccounted"), []);
  // 展開の中の size の値も読む: Medium を medium で出しているので code_value_extra は無い（コードと一致）
  const read = readOutput('<Badge {...{ size: "large", label }} {...rest} />', "jsx");
  assert.deepEqual(read.args.map((a) => [a.prop, a.value.kind]), [["size", "literal"], ["label", "expression"]]);
  assert.equal(read.spread, true);
});

// ── 読んだだけで出力に使っていない Figma の property（figma_prop_unused）────────────────────────
const writeTemplate = (d, name, node, body) =>
  fs.writeFileSync(path.join(d, "templates", `${name}.template.ts`), `// url=https://www.figma.com/design/FIXTURE?node-id=${node.replace(":", "-")}\n// component=Badge\nimport figma from "figma"\nconst instance = figma.selectedInstance\n${body}\n`);

await test("figma_prop_unused: 読んだが出力に効かない property（Removable を読んで onRemove を出さない）。ほかと組み合わさったときだけ効くものは誤検知しない", () => {
  const dir = workCopy((d) => {
    writeTemplate(d, "Unused", "4:1", 'const removable = instance.getBoolean("Removable", { true: "x", false: undefined })\nconst label = instance.getBoolean("Has Label") ? instance.getString("Label") : undefined\nexport default { example: figma.code`<Badge label="${label}" />` }');
  });
  const r = check(snapshot({ "4:1": component("Unused", { Removable: B, "Has Label": B, Label: T }) }), dir);
  assert.deepEqual(issues(r, "4:1", "figma_prop_unused").map((i) => i.prop), ["Removable"]);
  assert.deepEqual(issues(r, "4:1", "unaccounted"), [], "読んではいるので unaccounted ではない");
});

await test("figma_prop_unused: 許容リストにある property は出さない", () => {
  const dir = workCopy((d) => {
    writeTemplate(d, "Unused", "4:1", 'instance.getEnum("State", { Default: false, Hover: false })\nexport default { example: figma.code`<Badge label="x" />` }');
    fs.writeFileSync(path.join(d, "allow.json"), JSON.stringify({ Unused: { State: "Hover は実行時の状態" } }));
  });
  const r = check(snapshot({ "4:1": component("Unused", { State: V("Default", "Hover") }) }), dir);
  assert.deepEqual(issues(r, "4:1", "figma_prop_unused"), []);
  assert.deepEqual(r.results["4:1"].allowed, [{ prop: "State", reason: "Hover は実行時の状態" }]);
});

await test("figma_prop_unused: ペアワイズで回す部品でも比べる組を作る。3 つがそろったときだけ効くものは誤検知せず、効かないものは出す", () => {
  const bools = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`B${i}`, B]));
  const dir = workCopy((d) => {
    writeTemplate(
      d,
      "Many",
      "4:2",
      'const b = Array.from({ length: 9 }, (_, i) => instance.getBoolean(`B${i}`))\nexport default { example: figma.code`<Badge label="x" ${b[0] && b[1] && b[8] ? "icon=\\"y\\"" : ""} ${b[2] ? "tone=\\"info\\"" : ""} ${b[3] ? "testID=\\"a\\"" : ""} ${b[4] ? "size=\\"small\\"" : ""} ${b[5] ? "dismissLabel=\\"d\\"" : ""} ${b[6] ? "aria=\\"1\\"" : ""} />` }',
    );
  });
  const r = check(snapshot({ "4:2": component("Many", bools) }), dir);
  assert.equal(r.results["4:2"].run.mode, "pairwise");
  assert.deepEqual(issues(r, "4:2", "figma_prop_unused").map((i) => i.prop), ["B7"], "B7 だけは読んでも使っていない（B8 は B0・B1 とそろうと効く）");
});

// ── getSlot と、実行に失敗した状態の読み取り記録 ──────────────────────────────────────────────
await test("getSlot: slot の property が無ければ undefined（ErrorHandle ではない）。Swift の slot ヘルパーの形でも例外にならず missing_prop だけ出る", () => {
  const dir = workCopy((d) => {
    writeTemplate(
      d,
      "Slot",
      "4:3",
      'function slot(name) {\n const result = instance.getSlot(name)\n if (!result) return figma.code`EmptyView()`\n if (result.connectedInstances?.length) return result.connectedInstances.map((n) => n.executeTemplate().example)\n if (result.some((s) => s.type === "ERROR" || s.type === "SLOT")) return figma.code`EmptyView()`\n return result\n}\nexport default { example: figma.code`<Badge label="x">${slot("Content")}</Badge>` }',
    );
  });
  let r = check(snapshot({ "4:3": component("Slot", {}) }), dir);
  assert.deepEqual(issues(r, "4:3", "template_error"), []);
  assert.deepEqual(issues(r, "4:3", "missing_prop").map((i) => i.prop), ["Content"]);
  // slot がある: 中身ありと空の 2 状態で回り、出力が変わるので使っている
  r = check(snapshot({ "4:3": component("Slot", { Content: { type: "SLOT" } }) }), dir);
  assert.equal(r.results["4:3"].run.states, 2);
  assert.deepEqual(issues(r, "4:3").filter((i) => ["missing_prop", "unaccounted", "figma_prop_unused", "template_error"].includes(i.kind)), []);
});

await test("実行に失敗した状態でも、それまでの読み取りは使う（全状態が失敗しても missing_prop・option_added は出る）。使っていない判定（unaccounted・figma_prop_unused）はせず参考に残す", () => {
  const dir = workCopy((d) => writeTemplate(d, "AllFail", "4:4", 'instance.getEnum("Size", { Small: "s" })\ninstance.getString("Gone")\nthrow new Error("always")\nexport default { example: figma.code`<Badge />` }'));
  const r = check(snapshot({ "4:4": component("All Fail", { Size: V("Small", "Large"), Color: V("Red", "Blue") }) }), dir);
  assert.equal(r.results["4:4"].run.failed, r.results["4:4"].run.states);
  const k = issues(r, "4:4").map((i) => `${i.kind}:${i.prop ?? ""}`).sort();
  assert.deepEqual(k, ["missing_prop:Gone", "option_added:Size", "template_error:"]);
  assert.deepEqual(notes(r, "4:4", "figma_prop_unjudged").map((n) => `${n.prop}:${n.reason}`).sort(), ["Color:template_error", "Size:template_error"]);
});

await test("最初の行で例外になるテンプレート（Swift の PulseButton で起きた形）でも、後で読むはずの property を unaccounted にしない", () => {
  const dir = workCopy((d) => writeTemplate(d, "FirstLine", "4:5", 'const label = instance.getString("Label").toUpperCase()\nconst state = instance.getEnum("State", { Default: "default", Hover: "hover" })\nexport default { example: figma.code`<Badge label="${label}" tone="${state}" />` }'));
  // Label が無い（getString が ErrorHandle を返す）ので、最初の行の .toUpperCase() で全状態が落ちる
  const r = check(snapshot({ "4:5": component("First Line", { Text: T, State: V("Default", "Hover") }) }), dir);
  const k = issues(r, "4:5").map((i) => `${i.kind}:${i.prop ?? ""}`).sort();
  assert.deepEqual(k, ["missing_prop:Label", "template_error:"]);
  assert.deepEqual(notes(r, "4:5", "figma_prop_unjudged").map((n) => n.prop).sort(), ["State", "Text"]);
  // 一部の状態だけ落ちる（例外の後に State を読むが、成功した状態で読んでいる）: State は unaccounted にしない
  const dir2 = workCopy((d) => writeTemplate(d, "Partial", "4:6", 'if (instance.getBoolean("Broken")) throw new Error("x")\nconst state = instance.getEnum("State", { Default: "default", Hover: "hover" })\nexport default { example: figma.code`<Badge label="x" tone="${state}" />` }'));
  const r2 = check(snapshot({ "4:6": component("Partial", { Broken: B, State: V("Default", "Hover") }) }), dir2);
  assert.deepEqual(issues(r2, "4:6").map((i) => i.kind), ["template_error"]);
});

await test("一部の状態だけ例外になる部品でも、成功した状態で「使っていない」を判定する（例外があっても Figma に足した property や、出力に効かない property を見逃さない）", () => {
  const body =
    'if (instance.getEnum("Scheme", { Brand: "brand", Warning: "warning" }) === "warning") throw new Error("warning")\nconst removable = instance.getBoolean("Removable", { true: "x", false: undefined })\nexport default { example: figma.code`<Badge label="x" />` }';
  const dir = workCopy((d) => writeTemplate(d, "SomeFail", "4:8", body));
  // S2: Removable を読むが出力に効かない（成功した状態どうしで比べる）。S1: Figma に Has Badge を足した
  const r = check(snapshot({ "4:8": component("Some Fail", { Scheme: V("Brand", "Warning"), Removable: B, "Has Badge": B }) }), dir);
  const k = issues(r, "4:8").map((i) => `${i.kind}:${i.prop ?? ""}`).sort();
  assert.deepEqual(k, ["figma_prop_unused:Removable", "template_error:", "unaccounted:Has Badge"]);
  // Scheme は Warning の状態が全部落ちるので、比べる組が無い → 判定せず参考に残す
  assert.deepEqual(notes(r, "4:8", "figma_prop_unjudged").map((n) => `${n.prop}:${n.reason}`), ["Scheme:no_pair"]);
});

await test("値が 1 つの property（INSTANCE_SWAP）は、出力に効いているか確かめず、参考の figma_prop_unjudged に残す", () => {
  const dir = workCopy((d) => writeTemplate(d, "Swap", "4:7", 'const icon = instance.getInstanceSwap("Icon")\nexport default { example: figma.code`<Badge label="x" />` }'));
  const r = check(snapshot({ "4:7": component("Swap", { Icon: { type: "INSTANCE_SWAP" } }) }), dir);
  assert.deepEqual(issues(r, "4:7", "figma_prop_unused"), []);
  assert.deepEqual(notes(r, "4:7", "figma_prop_unjudged").map((n) => `${n.prop}:${n.reason}`), ["Icon:single_value"]);
});

// ── 漏れ（コード → テンプレート）──────────────────────────────────────────────────────────
await test("code_prop_unmapped: テンプレートが渡さないコードの prop。関数型（onDismiss）は自動で除き、notes に残す。許容リストの $code（testID）は許容", () => {
  // InlineEnum は全部渡している → unmapped なし。BooleanNoFalse も全部渡す
  assert.deepEqual(issues(base, "1:1", "code_prop_unmapped"), []);
  assert.deepEqual(notes(base, "1:1", "code_prop_function_skipped").map((n) => n.props), [["onDismiss"]]);
  // TernaryVar は size を渡さない
  assert.deepEqual(issues(base, "1:2", "code_prop_unmapped").map((i) => i.prop), ["size"]);
  // AndAttribute は testID を渡しているので、許容リストの testID は不要と注記
  assert.ok(notes(base, "1:5", "allow_unneeded").some((n) => n.prop === "testID"));
  // 許容した testID は allowed に区分つきで残る（Action 以外で testID を渡していない例を作る）
  const dir = workCopy((d) => {
    const f = path.join(d, "templates", "InlineEnum.template.ts");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(' testID="badge"', ""));
  });
  const r = check(snapshot(), dir);
  assert.deepEqual(issues(r, "1:1", "code_prop_unmapped"), []);
  assert.deepEqual(r.results["1:1"].allowed.filter((a) => a.side === "code"), [{ prop: "testID", side: "code", category: "code-only", reason: "テスト用の ID" }]);
});

await test("code_prop_unmapped: node_modules から継承した props（HTML 属性など）は数えない", () => {
  const dir = workCopy((d) => {
    fs.mkdirSync(path.join(d, "node_modules", "fakelib"), { recursive: true });
    fs.writeFileSync(path.join(d, "node_modules", "fakelib", "package.json"), JSON.stringify({ name: "fakelib", types: "index.d.ts" }));
    fs.writeFileSync(path.join(d, "node_modules", "fakelib", "index.d.ts"), "export interface DomProps { title?: string; hidden?: boolean }\n");
    const f = path.join(d, "src", "Badge.tsx");
    fs.writeFileSync(f, 'import type { DomProps } from "fakelib";\n' + fs.readFileSync(f, "utf8").replace("export type BadgeProps = {", "export type BadgeProps = DomProps & {"));
  });
  const r = check(snapshot(), dir);
  assert.equal(r.results["1:1"].notes?.find((n) => n.kind === "code_unresolved"), undefined, "fakelib が解決できている");
  assert.deepEqual(issues(r, "1:2", "code_prop_unmapped").map((i) => i.prop), ["size"], "title / hidden は出ない");
});

await test("union の props: テンプレートが呼ぶメンバー（href）の props だけ数え、別メンバーの props は notes に残す", () => {
  assert.deepEqual(issues(base, "2:1", "code_prop_unmapped").map((i) => i.prop), ["target"]);
  assert.deepEqual(notes(base, "2:1", "code_prop_other_signature").map((n) => n.props), [["type"]]);
  assert.deepEqual(notes(base, "2:1", "code_prop_function_skipped"), [], "onPress は別メンバーなので関数の注記にも出ない");
  assert.deepEqual(issues(base, "2:1", "code_required_missing"), [], 'label="${…}" と直接書いた属性は、空文字でも渡している');
});

// ── 実行できない・読めない ─────────────────────────────────────────────────────────────────
await test("実行できないテンプレート（例外）は template_error、例外の内容と状態を残す", () => {
  const [i] = issues(base, "3:1", "template_error");
  assert.match(i.message, /boom/);
  assert.deepEqual(i.when, { any: { Size: ["Medium"] } });
  assert.equal(base.results["3:1"].status, "drift");
});

await test("モックに無い API（figma.value）を使うテンプレートも template_error（unsupported）", () => {
  const dir = workCopy((d) => {
    fs.writeFileSync(path.join(d, "templates", "Value.template.ts"), '// url=https://www.figma.com/design/FIXTURE?node-id=3-3\n// component=Badge\nimport figma from "figma"\nexport default { example: figma.code`<Badge label="${figma.value("x")}" />` }\n');
  });
  const r = check(snapshot({ "3:3": component("Value", {}) }), dir);
  const [i] = issues(r, "3:3", "template_error");
  assert.ok(i?.unsupported, JSON.stringify(r.results["3:3"]));
  assert.match(i.message, /figma\.value/);
});

await test("出したコード例が JSX として読めない → template_output_unreadable", () => {
  const [i] = issues(base, "3:2", "template_output_unreadable");
  assert.ok(i, JSON.stringify(base.results["3:2"].issues));
  assert.match(i.excerpt, /<Badge/);
});

await test("Swift の出力は tree-sitter-swift で読む（ラベル、enum の case、nil、位置引数、後置クロージャ、修飾子）", () => {
  const r = readOutput('PulseTag(\n  removable: true,\n  label: "Tag",\n  scheme: .`warning`,\n  icon: AnyView(FCC_INSTANCE),\n  count: 3,\n  state: nil,\n  "positional"\n) { Text("x") }.padding()\n', "swift");
  assert.equal(r.root, "PulseTag");
  assert.deepEqual(
    r.args.map((a) => [a.prop, a.value.kind, a.value.value]),
    [["removable", "literal", true], ["label", "literal", "Tag"], ["scheme", "literal", { case: "warning" }], ["icon", "expression", undefined], ["count", "literal", 3], ["state", "absent", undefined]],
  );
  assert.equal(r.positional, 1);
  assert.equal(r.trailingClosures, 1);
  assert.deepEqual(readOutput("PulseTag(label: )", "swift").problems, ["引数 label: に値が無い"]);
});

// ── 状態の列挙 ────────────────────────────────────────────────────────────────────────────
await test("状態: 上限以下は全組み合わせ、超えたら全ペアを通る組み合わせ（どの値も少なくとも 1 回）", () => {
  const dims = Array.from({ length: 6 }, (_, i) => ({ key: `P${i}`, values: ["a", "b", "c", "d"] }));
  const all = enumerateStates(dims.slice(0, 3));
  assert.equal(all.mode, "all");
  assert.equal(all.states.length, 64);
  const pw = enumerateStates(dims);
  assert.equal(pw.mode, "pairwise");
  assert.equal(pw.total, 4096);
  assert.ok(pw.states.length < 4096 / 4, `${pw.states.length} 状態`);
  for (let i = 0; i < dims.length; i++)
    for (let j = i + 1; j < dims.length; j++)
      for (const a of dims[i].values) for (const b of dims[j].values) assert.ok(pw.states.some((s) => s[`P${i}`] === a && s[`P${j}`] === b), `P${i}=${a} P${j}=${b}`);
  // ペアワイズのときは「全部オン」「全部オフ」から 1 つずつ変えた状態も足す（3 つ以上が揃ったときだけ出る prop のため）
  const bools = Array.from({ length: 9 }, (_, i) => ({ key: `B${i}`, values: [true, false] }));
  const withOn = enumerateStates(bools, 256);
  assert.equal(withOn.mode, "pairwise");
  assert.ok(withOn.states.some((s) => bools.every((d) => s[d.key] === true)), "全部 true の状態がある");
  assert.ok(withOn.states.some((s) => bools.every((d, i) => s[d.key] === (i !== 3))), "全部 true から 1 つだけ false の状態がある");
  // 実データの記録: どちらで回したかを結果に残す
  assert.deepEqual(base.results["1:1"].run, { mode: "all", states: 3, total: 3, failed: 0 });
});

// ── 許容リスト ────────────────────────────────────────────────────────────────────────────
await test("許容リスト: 従来の形（文字列）はそのまま Figma 側、$code は区分つき。区分が違えば allow_invalid", () => {
  const a = parseAllowlist({
    $comment: "x",
    Tag: { State: "理由", Size: { reason: "理由2" }, $code: { testID: "id", size: { category: "pending-figma", reason: "待ち", figmaProperty: "Size" }, x: { category: "later", reason: "?" } } },
  });
  assert.deepEqual(a.Tag.figma, { State: { reason: "理由" }, Size: { reason: "理由2" } });
  assert.deepEqual(a.Tag.code.testID, { reason: "id", category: "code-only" });
  assert.deepEqual(a.Tag.code.size, { reason: "待ち", category: "pending-figma", figmaProperty: "Size" });
  assert.equal(a.Tag.problems.length, 1);
  // 実際の React の許容リスト（docs/code-connect/property-limitations.json）も、誤りなく読める。
  // 従来の形の項目は Figma 側に、$code の項目はコード側に入る。
  const raw = JSON.parse(fs.readFileSync(path.join(sync, "..", "docs", "code-connect", "property-limitations.json"), "utf8"));
  const react = parseAllowlist(raw);
  assert.ok(Object.values(react).every((e) => e.problems.length === 0), "読めない項目が無い");
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("$")) continue;
    assert.equal(Object.keys(react[k].figma).length, Object.keys(v).filter((p) => !p.startsWith("$")).length, `${k} の Figma 側`);
    assert.equal(Object.keys(react[k].roots).length, Object.keys(v.$roots ?? {}).length, `${k} の $roots`);
    assert.equal(Object.keys(react[k].code).length, Object.keys(v.$code ?? {}).length, `${k} のコード側`);
  }
});

await test("許容リスト: Figma の対応待ちの prop に、Figma の property が現れたら allow_pending_resolved（名前の推定と、figmaProperty の指定の両方）", () => {
  const dir = workCopy((d) => {
    fs.writeFileSync(
      path.join(d, "allow.json"),
      JSON.stringify({ Badge: { $code: { size: { category: "pending-figma", reason: "Figma に Size がまだ無い" }, testID: { category: "pending-figma", reason: "Figma 側の ID", figmaProperty: "Test ID" } } } }),
    );
  });
  // Ternary Var は size を渡さない。Figma に Size が無いうちは許容
  let r = check(snapshot(), dir);
  assert.deepEqual(issues(r, "1:2", "code_prop_unmapped"), []);
  assert.deepEqual(issues(r, "1:2", "allow_pending_resolved"), []);
  // Figma に Size と Test ID ができた
  r = check(snapshot({ "1:2": component("Ternary Var", { "Has Label": B, Label: T, Size: V("Small"), "Test ID": T }) }), dir);
  assert.deepEqual(issues(r, "1:2", "allow_pending_resolved").map((i) => [i.prop, i.figmaProp]), [["size", "Size"], ["testID", "Test ID"]]);
});

await test("許容リスト: コードに無い prop を許容していたら stale_allow（side: code）", () => {
  const dir = workCopy((d) => fs.writeFileSync(path.join(d, "allow.json"), JSON.stringify({ Badge: { $code: { removed: "消えた prop" } } })));
  const r = check(snapshot(), dir);
  assert.ok(issues(r, "1:1", "stale_allow").some((i) => i.side === "code" && i.prop === "removed"));
});

await test("許容リスト: どの部品にも当たらないキー（打ち間違い、\"*\"）は、その行の stale_allow として出し、ラチェットの対象にする", async () => {
  const dir = workCopy((d) => fs.writeFileSync(path.join(d, "allow.json"), JSON.stringify({ Badge: { $code: { testID: "id" } }, "Badg e": { State: "打ち間違い（空白を含む）" }, "*": { $code: { size: "全部品" } } })));
  const r = check(snapshot(), dir);
  assert.ok(issues(r, "1:2", "code_prop_unmapped").some((i) => i.prop === "size"), "\"*\" は効かない");
  assert.deepEqual(Object.keys(r.results).filter((k) => k.startsWith("allowlist:")).sort(), ["allowlist:*", "allowlist:Badg e"]);
  const row = r.results["allowlist:Badg e"];
  assert.equal(row.status, "drift");
  assert.deepEqual(row.issues, [{ kind: "stale_allow", side: "key", prop: "Badg e", file: "allow.json" }]);
  const clean = check(snapshot());
  assert.deepEqual(regressions(clean, r).filter((x) => x.id.startsWith("allowlist:")).map((x) => x.id).sort(), ["allowlist:*", "allowlist:Badg e"]);
  // Issue: 起票し、キーが直ったら（行が消えたら）閉じる
  const { syncIssues } = await import("../lib/issues.mjs");
  const config = { fileUrl: "https://figma", platforms: [{ id: "fixture", name: "Fixture", repo: "o/r", allowlist: "allow.json" }] };
  const store = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method === "GET") return new Response(JSON.stringify(store.filter((i) => i.state === "open")));
    if (init.method === "POST" && pathname.endsWith("/issues")) store.push({ number: store.length + 1, state: "open", ...JSON.parse(init.body) });
    if (init.method === "PATCH") Object.assign(store[Number(pathname.split("/").pop()) - 1], JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  };
  process.env.DS_SYNC_GITHUB_TOKEN = "test";
  try {
    const only = (rep) => ({ platforms: { fixture: { ...rep, results: Object.fromEntries(Object.entries(rep.results).filter(([k]) => k === "allowlist:Badg e")) } } });
    await syncIssues({ config, report: only(r) });
    assert.equal(store.length, 1);
    assert.match(store[0].title, /許容リスト: Badg e/);
    // 空白を含む ID でも既存の Issue を見つけ、照合のたびに起票し直さない
    await syncIssues({ config, report: only(r) });
    assert.equal(store.length, 1, "2回目は起票しない");
    await syncIssues({ config, report: only(clean) });
    assert.equal(store[0].state, "closed");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DS_SYNC_GITHUB_TOKEN;
  }
});

// ── ラチェット（PR で増えたか）────────────────────────────────────────────────────────────
await test("ラチェット: 必須の prop が別の名前で増えたら、同じ種類が main にあっても新しい不一致", () => {
  const was = { results: { x: { status: "drift", issues: [{ kind: "code_required_missing", prop: "label", when: { any: { Label: ['""'] } } }] } } };
  const now = { results: { x: { status: "drift", name: "X", issues: [{ kind: "code_required_missing", prop: "label", when: { any: { Label: ['""'] } } }, { kind: "code_required_missing", prop: "icon", when: { any: { Label: ['""'] } } }] } } };
  assert.deepEqual(regressions(was, now)[0].issues.map((i) => i.prop), ["icon"]);
  // 同じ prop でも、消える状態が増えたら新しい
  const wider = { results: { x: { status: "drift", name: "X", issues: [{ kind: "code_required_missing", prop: "label", when: {} }] } } };
  assert.equal(regressions(was, wider).length, 1);
  assert.equal(regressions(was, was).length, 0);
  // 新しい種類も prop で見分ける
  assert.notEqual(issueKey({ kind: "code_prop_unmapped", prop: "a" }), issueKey({ kind: "code_prop_unmapped", prop: "b" }));
  assert.notEqual(issueKey({ kind: "stale_allow", prop: "a" }), issueKey({ kind: "stale_allow", side: "code", prop: "a" }));
  // 旧形式（props の配列）も中身で見分ける
  assert.notEqual(issueKey({ kind: "code_required_missing", props: ["a"] }), issueKey({ kind: "code_required_missing", props: ["b"] }));
});

// ── PR の基準はベースブランチのコミットから読む ───────────────────────────────────────────
await test("pr-check: 基準（report と snapshot）は --baseline-ref のコミットから読み、PR のツリーで書き換えた report は効かない", () => {
  const hub = fs.mkdtempSync(path.join(os.tmpdir(), "ds-hub-"));
  const git = (...a) => execFileSync("git", ["-C", hub, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const repo = workCopy();
  // fixture を RN の設定（ds-sync.allow.json・typescript）で照合させる
  fs.renameSync(path.join(repo, "allow.json"), path.join(repo, "ds-sync.allow.json"));
  const snap = { fileKey: "FIXTURE", source: "test", ...snapshot() };
  const rn = JSON.parse(fs.readFileSync(path.join(sync, "platforms.json"), "utf8")).platforms.find((p) => p.id === "react-native");
  const baseReport = checkPlatform({ snapshot: snap, manifest: buildManifest({ repoDir: repo, platform: rn, snapshot: snap }) });
  // main の report から Inline Enum の option_added を消しておく → PR ではそれが「増えた」ことになる
  const strict = JSON.parse(JSON.stringify(baseReport));
  strict.results["1:1"].issues = strict.results["1:1"].issues.filter((i) => i.kind !== "option_added");
  fs.mkdirSync(path.join(hub, "sync", "state"), { recursive: true });
  fs.writeFileSync(path.join(hub, "sync", "state", "report.json"), JSON.stringify({ platforms: { "react-native": strict } }));
  fs.writeFileSync(path.join(hub, "sync", "state", "figma-snapshot.json"), JSON.stringify(snap));
  git("add", ".");
  git("commit", "-q", "-m", "base");
  // PR のツリーで report を緩めても（全部の不一致を書き込んでも）基準は main のまま
  fs.writeFileSync(path.join(hub, "sync", "state", "report.json"), JSON.stringify({ platforms: { "react-native": baseReport } }));
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "pr-check", "--platform", "react-native", "--dir", repo, ...args], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "", ...env } });
  const res = run(["--baseline-repo", hub, "--baseline-ref", "main"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /main より増えた不一致\n- Inline Enum \(1:1\)\n  - `Size` の値 Medium/);
  // React の PR の形: 照合コードはベースのコミットから別のディレクトリに取り出したもの（git の外）で動かし、
  // 基準は PR の checkout（--baseline-repo）から読む。照合コードの場所に依存しないこと
  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), "ds-base-sync-"));
  fs.cpSync(sync, path.join(extracted, "sync"), { recursive: true, filter: (f) => !f.includes(`${path.sep}node_modules`) && !f.includes(`${path.sep}state${path.sep}`) });
  fs.symlinkSync(path.join(sync, "node_modules"), path.join(extracted, "sync", "node_modules"));
  const fromBase = spawnSync(process.execPath, [path.join(extracted, "sync", "ds-sync.mjs"), "pr-check", "--platform", "react-native", "--dir", repo, "--baseline-repo", hub, "--baseline-ref", "main"], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });
  assert.equal(fromBase.status, 1, fromBase.stdout + fromBase.stderr);
  assert.match(fromBase.stdout, /main より増えた不一致\n- Inline Enum/);
  // GitHub Actions の中: 別リポジトリ（RN / Swift）の PR から呼ばれたら、照合役の origin/main を基準にする。
  // 浅い checkout で origin/main がまだ無ければ、読み取りだけで 1 回取ってくる
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), "ds-hubclone-"));
  execFileSync("git", ["clone", "-q", hub, clone]);
  execFileSync("git", ["-C", clone, "update-ref", "-d", "refs/remotes/origin/main"]);
  fs.writeFileSync(path.join(clone, "sync", "state", "report.json"), JSON.stringify({ platforms: { "react-native": baseReport } })); // 作業ツリーは緩めてある
  const actions = run(["--baseline-repo", clone], { GITHUB_ACTIONS: "true", DS_SYNC_BASELINE_REF: "", GITHUB_BASE_REF: "" });
  assert.equal(actions.status, 1, actions.stdout + actions.stderr);
  assert.match(actions.stdout, /基準: origin\/main/);
  assert.match(actions.stdout, /main より増えた不一致\n- Inline Enum/);
  // 基準のコミットが読めなければ止める（作業ツリーの report にはフォールバックしない）
  const missing = run(["--baseline-repo", hub, "--baseline-ref", "no-such-branch"], { GITHUB_ACTIONS: "true" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /基準のコミット no-such-branch/);
});

await test("基準の決め方: 同じリポジトリの PR は origin/<base_ref>、別リポジトリの PR は照合役の origin/main、Actions の外では指定が無ければ作業ツリー", async () => {
  const { baselineRef } = await import("../ds-sync.mjs");
  const react = path.resolve(sync, "..");
  assert.equal(baselineRef({ repo: react, dir: react, env: { GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "release" } }), "origin/release");
  assert.equal(baselineRef({ repo: react, dir: os.tmpdir(), env: { GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "main" } }), "origin/main");
  assert.equal(baselineRef({ repo: react, dir: react, env: {} }), null);
  assert.equal(baselineRef({ repo: react, dir: react, env: { DS_SYNC_BASELINE_REF: "abc123" } }), "abc123");
});

// ══ 漏れの修正（fix/checker-gaps）: 直す前の照合では落ち、直した後は通る ══════════════════════════
const { fetchSnapshot, diffSnapshots, carryRenames, layersOf } = await import("../lib/figma.mjs");
const { describeIssues, describeIssue } = await import("../lib/check.mjs");
const restFixture = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "rest-nodes.json"), "utf8"));

/** fetchSnapshot against the REST fixture (GET file nodes), published = the component sets in it. */
async function restSnapshot(mutate) {
  const rest = JSON.parse(JSON.stringify(restFixture));
  mutate?.(rest);
  const requested = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/component_sets"))
      return new Response(JSON.stringify({ meta: { component_sets: ["5:14752", "7:869", "7:832", "3:129"].map((id) => ({ node_id: id, key: `k-${id}`, name: rest.nodes[id].document.name, containing_frame: { pageName: "Components" } })) } }));
    if (u.pathname.endsWith("/components")) return new Response(JSON.stringify({ meta: { components: [] } }));
    requested.push(u.search);
    const ids = u.searchParams.get("ids").split(",");
    return new Response(JSON.stringify({ name: rest.name, nodes: Object.fromEntries(ids.map((id) => [id, rest.nodes[id] ?? null])) }));
  };
  try {
    const snap = await fetchSnapshot({ fileKey: "FIXTURE", token: "t", templateIds: ["7:894"] });
    return { snap, requested };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const writeTpl = (d, name, node, body, { component = "Badge", source = false } = {}) =>
  fs.writeFileSync(
    path.join(d, "templates", `${name}.template.ts`),
    `// url=https://www.figma.com/design/FIXTURE?node-id=${node.replace(":", "-")}\n${source ? "// source=https://github.com/example/fixture/blob/main/src/Badge.tsx\n" : ""}// component=${component}\nimport figma from "figma"\nconst instance = figma.selectedInstance\n${body}\n`,
  );

// Pricing Card のテンプレート（React の PricingCard.figma.ts と同じ読み方）を Badge で書いたもの
const PRICING = [
  'const priceLayer = instance.findInstance("Text Price")',
  'const currency = priceLayer.type === "INSTANCE" ? priceLayer.getString("Currency") : undefined',
  'const buttonLayer = instance.findInstance("Button")',
  'const tone = buttonLayer.type === "INSTANCE" ? buttonLayer.getEnum("Variant", { Primary: "info", Neutral: "info", Subtle: "danger" }) : "info"',
  'const heading = instance.findText("Heading Text")',
  'const list = figma.properties.children(["Text List"])',
  'export default { example: figma.code`<Badge label="${currency}" icon="x" tone="${tone}" dismissLabel="${heading.type === "TEXT" ? heading.textContent : ""}">${list}</Badge>` }',
].join("\n");

/** The REST snapshot plus the fixture's own components, with the Pricing Card template in a copy of the repo. */
async function pricingCase({ rest, snap: edit, body = PRICING } = {}) {
  const { snap } = await restSnapshot(rest);
  // The Pricing Card variants have a "Heading Text" text layer in this case (findText)
  const s = JSON.parse(JSON.stringify(snap));
  (s.components["5:14752"].layers ??= []).push({ type: "TEXT", name: "Heading Text" });
  edit?.(s);
  Object.assign(s.components, snapshot().components);
  const dir = workCopy((d) => writeTpl(d, "Pricing", "5:14752", body));
  return check(s, dir);
}

await test("修正 2（snapshot）: REST の GET file nodes（depth なし）から、部品ごと・variant ごとの入れ子のインスタンスとテキストのレイヤーを記録する。形式 2 への切り替えでは「変化あり」にしない", async () => {
  const { snap, requested } = await restSnapshot();
  assert.ok(requested.every((q) => !/depth=/.test(q)), "レイヤーまで読む（depth を付けない）");
  assert.equal(snap.format, 2);
  const pc = snap.components["5:14752"];
  assert.deepEqual(pc.variants, ["Device=Desktop, Variant=Brand", "Device=Desktop, Variant=Stroke", "Device=Mobile, Variant=Brand", "Device=Mobile, Variant=Stroke"]);
  assert.deepEqual(
    pc.layers.map((l) => [l.type, l.name, l.component, l.componentName]),
    [["INSTANCE", "Button", "3:129", "Button"], ["INSTANCE", "Text List", "7:832", "Text List"], ["INSTANCE", "Text Price", "7:869", "Text Price"], ["INSTANCE", "Text Heading", "7:894", "Line Clamp=None"]],
    "フレーム（Top・Title）の中も探し、インスタンスの中には入らない。テンプレートが指す variant（7:894）は、その ID で記録する",
  );
  assert.deepEqual(snap.components["7:832"].layers.find((l) => l.slot), { type: "INSTANCE", name: "Text List Item", component: "7:902", componentName: "Text List Item", slot: "Slot", count: 2 }, "slot の既定の中身には slot を付ける");
  assert.deepEqual(snap.components["7:869"].props.Currency, { type: "TEXT" });
  // 互換: hash は property だけ（今までと同じ値）。レイヤーは layersHash に分ける
  const old = JSON.parse(JSON.stringify(snap));
  for (const c of Object.values(old.components)) {
    delete c.layers;
    delete c.layersHash;
    delete c.variants;
  }
  delete old.format;
  assert.deepEqual(diffSnapshots(old, snap), { added: [], removed: [], changed: [], structure: [], renamed: [] }, "形式 1 → 2 の初回は、全部品が変化ありにはならない");
  // レイヤーの名前を変えると structure だけが変わる（property の hash は同じ）
  const { snap: renamed } = await restSnapshot((r) => {
    r.nodes["5:14752"].document.children.forEach((v) => (JSON.stringify(v).includes('"Text Price"') ? walkRename(v, "Text Price", "Price") : null));
  });
  assert.deepEqual(diffSnapshots(snap, renamed), { added: [], removed: [], changed: [], structure: ["5:14752"], renamed: [] });
  // 位置や入れ子のインスタンスの variant が変わっただけでは変わらない
  const { snap: moved } = await restSnapshot((r) => {
    const v = r.nodes["5:14752"].document.children[0];
    v.children[0].children[1].componentId = "7:875";
    v.children.reverse();
  });
  assert.deepEqual(diffSnapshots(snap, moved).structure, []);
});
function walkRename(node, from, to) {
  if (node.name === from) node.name = to;
  for (const c of node.children ?? []) walkRename(c, from, to);
}

await test("修正 2（入れ子の property）: findInstance(\"Text Price\").getString(\"Currency\") の Currency を Figma で改名すると、Pricing Card の行に missing_prop（どの入れ子からか）が出る", async () => {
  const clean = await pricingCase();
  assert.deepEqual(issues(clean, "5:14752").filter((i) => ["missing_prop", "missing_layer", "option_added", "option_removed", "type_mismatch"].includes(i.kind)), []);
  const r = await pricingCase({
    snap: (s) => {
      s.components["7:869"].props["Currency Symbol"] = s.components["7:869"].props.Currency;
      delete s.components["7:869"].props.Currency;
    },
  });
  assert.deepEqual(issues(r, "5:14752", "missing_prop"), [{ kind: "missing_prop", prop: "Currency", layer: "Text Price", component: "Text Price" }]);
  assert.match(describeIssue(issues(r, "5:14752", "missing_prop")[0]), /入れ子のレイヤー「Text Price」（部品 Text Price）の `Currency`/);
  // 種類が変わった、Variant の値が増えた（Button に Danger）も、入れ子から読んだものとして出る
  const r2 = await pricingCase({
    snap: (s) => {
      s.components["7:869"].props.Currency = { type: "BOOLEAN" };
      s.components["3:129"].props.Variant.options.push("Danger");
    },
  });
  assert.deepEqual(issues(r2, "5:14752", "type_mismatch").map((i) => [i.prop, i.layer, i.figma, i.template]), [["Currency", "Text Price", "BOOLEAN", "TEXT"]]);
  assert.deepEqual(issues(r2, "5:14752", "option_added"), [{ kind: "option_added", prop: "Variant", layer: "Button", component: "Button", values: ["Danger"] }]);
  // ラチェット: 入れ子からの missing_prop は、選択中の部品の missing_prop と別の不一致
  assert.notEqual(issueKey({ kind: "missing_prop", prop: "Currency", layer: "Text Price" }), issueKey({ kind: "missing_prop", prop: "Currency" }));
  assert.equal(issueKey({ kind: "missing_prop", prop: "Currency" }), "missing_prop::Currency::::::", "layer の無い不一致の鍵は今までと同じ");
});

await test("修正 2（子レイヤー）: findInstance・findText・figma.properties.children で探すレイヤーが、どの状態にも無ければ missing_layer。一部の variant にだけあるレイヤーは出さない", async () => {
  const r = await pricingCase({
    snap: (s) => {
      const pc = s.components["5:14752"];
      pc.layers = pc.layers.map((l) => (l.name === "Text Price" ? { ...l, name: "Price" } : l.name === "Heading Text" ? { ...l, name: "Heading" } : l.name === "Text List" ? { ...l, name: "List" } : l));
    },
  });
  assert.deepEqual(
    issues(r, "5:14752", "missing_layer").map((i) => [i.layer, i.method]).sort(),
    [["Heading Text", "findText"], ["Text List", "children"], ["Text Price", "findInstance"]],
  );
  // Mobile の variant にだけある Text Price: テンプレートは両方の場合を通っているので、ずれではない
  const partial = await pricingCase({
    snap: (s) => {
      const pc = s.components["5:14752"];
      pc.layers = pc.layers.map((l) => (l.name === "Text Price" ? { ...l, variants: ["Device=Mobile, Variant=Brand", "Device=Mobile, Variant=Stroke"] } : l));
    },
  });
  assert.deepEqual(issues(partial, "5:14752", "missing_layer"), []);
  // レイヤーを記録していない snapshot（形式 1）では、今までどおり「ある」として実行し、missing_layer は出さない
  const old = await pricingCase({
    snap: (s) => {
      for (const c of Object.values(s.components)) delete c.layers;
      s.components["7:869"].props = {};
    },
  });
  assert.deepEqual(issues(old, "5:14752", "missing_layer"), []);
  assert.deepEqual(issues(old, "5:14752", "missing_prop"), [], "入れ子の部品が分からなければ、その property も確かめない");
});

await test("修正 2（selector で探すもの）: findConnectedInstances・findLayers は記録したレイヤーから探し、そのプラットフォームにテンプレートのある部品だけを接続済みとする", async () => {
  const body = [
    "const kids = instance.findConnectedInstances((n) => true).map((n) => n.name)",
    'const texts = instance.findLayers((n) => n.type === "TEXT").map((n) => n.name)',
    'export default { example: figma.code`<Badge label="${kids.join("|")}" icon="${texts.join("|")}" tone="info" dismissLabel="x" />` }',
  ].join("\n");
  const { snap } = await restSnapshot();
  const s = JSON.parse(JSON.stringify(snap));
  Object.assign(s.components, snapshot().components);
  s.components["5:14752"].layers.push({ type: "TEXT", name: "Note" });
  const dir = workCopy((d) => {
    writeTpl(d, "Pricing", "5:14752", body);
    writeTpl(d, "Price", "7:869", 'export default { example: figma.code`<Badge label="p" icon="x" tone="info" dismissLabel="x" />` }');
  });
  const m = buildManifest({ repoDir: dir, platform, snapshot: s });
  const call = m.templates["5:14752"].run.runs[0].call;
  assert.equal(call.args.find((a) => a.prop === "label").value.value, "Text Price", "接続済み（テンプレートがある）のは Text Price だけ");
  assert.equal(call.args.find((a) => a.prop === "icon").value.value, "Note");
});

await test("修正 3: JavaScript として読めないテンプレートは、その部品の template_error になり、ほかの部品の照合は続ける", () => {
  const dir = workCopy((d) => writeTpl(d, "Syntax", "5:1", "const x = (\nexport default { example: figma.code`<Badge />` }"));
  const r = check(snapshot({ "5:1": component("Syntax", { Size: V("Small", "Medium") }) }), dir);
  const [i] = issues(r, "5:1", "template_error");
  assert.match(i?.message ?? "", /JavaScript として読めない（SyntaxError/);
  assert.deepEqual(notes(r, "5:1", "figma_prop_unjudged").map((n) => n.prop), ["Size"]);
  assert.equal(r.results["1:1"].status, base.results["1:1"].status, "ほかの部品は今までどおり照合される");
  assert.deepEqual(issues(r, "1:1"), issues(base, "1:1"));
});

await test("修正 4: 出力の一番外側の要素が部品と違えば code_root_mismatch（<Tagg>）。許容リストの $roots に書いた要素は参考（code_not_compared）だけ", () => {
  const dir = workCopy((d) => writeTpl(d, "Typo", "5:2", 'export default { example: figma.code`<Badgee label="x" icon="x" tone="info" dismissLabel="x" />` }', { source: true }));
  const r = check(snapshot({ "5:2": component("Typo", {}) }), dir);
  assert.deepEqual(issues(r, "5:2", "code_root_mismatch").map((i) => [i.root, i.component, JSON.stringify(i.when)]), [["Badgee", "Badge", "{}"]]);
  // 状態によって別の要素を出す（InputField → Input）: その状態だけ
  const dir2 = workCopy((d) =>
    writeTpl(d, "Switch", "5:3", 'const has = instance.getBoolean("Has Label")\nexport default { example: figma.code`<${has ? "Badge" : "Chip"} label="x" icon="x" tone="info" dismissLabel="x" />` }', { source: true }),
  );
  const r2 = check(snapshot({ "5:3": component("Switch", { "Has Label": B }) }), dir2);
  assert.deepEqual(issues(r2, "5:3", "code_root_mismatch").map((i) => [i.root, JSON.stringify(i.when)]), [["Chip", JSON.stringify({ any: { "Has Label": ["false"] } })]]);
  // 許容リストの $roots
  const dir3 = workCopy((d) => {
    writeTpl(d, "Typo", "5:2", 'export default { example: figma.code`<Section label="x" />` }', { source: true });
    fs.writeFileSync(path.join(d, "allow.json"), JSON.stringify({ Badge: { $code: { testID: "id" } }, Typo: { $roots: { Section: "余白は Section で包む" } }, Switch: { $roots: { Chip: "使わなくなった" } } }));
    writeTpl(d, "Switch", "5:3", 'export default { example: figma.code`<Badge size="small" label="x" icon="x" tone="info" dismissLabel="x" />` }', { source: true });
  });
  const r3 = check(snapshot({ "5:2": component("Typo", {}), "5:3": component("Switch", {}) }), dir3);
  assert.deepEqual(issues(r3, "5:2"), []);
  assert.deepEqual(notes(r3, "5:2", "code_not_compared").map((n) => n.roots), [["Section"]]);
  assert.deepEqual(issues(r3, "5:3").map((i) => [i.kind, i.side, i.prop]), [["stale_allow", "root", "Chip"]], "出さなくなった要素の $roots は古い");
});

await test("修正 5: テンプレートの imports の名前とモジュールを、TypeScript の型チェッカーで確かめる（パッケージ自身の名前・tsconfig の paths・相対パス）", () => {
  const dir = workCopy((d) => {
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "fixture-ds", types: "src/Badge.tsx" }));
    const tsconfig = JSON.parse(fs.readFileSync(path.join(d, "tsconfig.json"), "utf8"));
    tsconfig.compilerOptions.baseUrl = ".";
    tsconfig.compilerOptions.paths = { primitives: ["./src/Badge.tsx"] };
    fs.writeFileSync(path.join(d, "tsconfig.json"), JSON.stringify(tsconfig));
    const tpl = (name, node, imports) => writeTpl(d, name, node, `export default { imports: ${JSON.stringify(imports)}, example: figma.code\`<Badge label="x" icon="x" tone="info" dismissLabel="x" />\` }`);
    tpl("ImpOk", "6:1", ['import { Badge } from "primitives";', 'import { Action, type BadgeProps } from "fixture-ds";', 'import { Badge as B } from "./src/Badge";']);
    tpl("ImpTypo", "6:2", ['import { Badgee } from "primitives";']);
    tpl("ImpModule", "6:3", ['import { Badge } from "primitve";']);
  });
  const r = check(snapshot({ "6:1": component("Imp Ok", {}), "6:2": component("Imp Typo", {}), "6:3": component("Imp Module", {}) }), dir);
  assert.deepEqual(issues(r, "6:1", "import_missing"), []);
  assert.deepEqual(issues(r, "6:2", "import_missing").map((i) => [i.module, i.prop]), [["primitives", "Badgee"]]);
  assert.deepEqual(issues(r, "6:3", "import_missing").map((i) => [i.module, i.prop]), [["primitve", undefined]]);
  assert.match(describeIssue(issues(r, "6:2", "import_missing")[0]), /`Badgee` を、primitives が書き出していない/);
});

await test("修正 5（Swift）: import のモジュール名が、symbol graph のモジュール・Package.swift・Apple のフレームワークのどれかか", async () => {
  const { checkSwiftImports } = await import("../lib/code/imports.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-swift-imports-"));
  fs.mkdirSync(path.join(dir, "api"));
  fs.copyFileSync(path.join(here, "fixtures", "PulseDS.symbols.json"), path.join(dir, "api", "PulseDS.symbols.json"));
  const t = (nodeId, imports) => ({ nodeId, run: { runs: [{ exported: { imports } }] } });
  const out = checkSwiftImports(dir, [t("1", ["import SwiftUI", "import PulseDS"]), t("2", ["import SwiftUI", "import PulseDSS"])], { symbolGraph: "api/PulseDS.symbols.json" });
  assert.deepEqual(Object.keys(out), ["2"]);
  assert.deepEqual(out["2"].problems, [{ statement: "import PulseDSS", module: "PulseDSS" }]);
});

await test("修正 6（改名）: ノード ID が同じで Figma の名前が変わったら component_renamed。許容リストの $renamed で確認済みにでき、古い名前のキーは効かせたまま直すよう知らせる", () => {
  const prev = snapshot();
  const next = snapshot({ "1:1": component("Inline Size Enum", { Size: V("Small", "Medium", "Large") }) });
  carryRenames(prev, next);
  assert.deepEqual(next.components["1:1"].renamedFrom, ["Inline Enum"]);
  assert.deepEqual(diffSnapshots(prev, next).renamed, ["1:1"]);
  // 次の snapshot にも引き継ぐ。名前を戻すと、戻す前の名前が古い名前になる（元の名前は外れる）
  const later = carryRenames(next, snapshot({ "1:1": component("Inline Size Enum", { Size: V("Small", "Medium", "Large") }) }));
  assert.deepEqual(later.components["1:1"].renamedFrom, ["Inline Enum"]);
  assert.deepEqual(carryRenames(later, snapshot()).components["1:1"].renamedFrom, ["Inline Size Enum"]);
  assert.equal(carryRenames(snapshot(), snapshot()).components["1:1"].renamedFrom, undefined);
  let r = check(next);
  assert.deepEqual(issues(r, "1:1", "component_renamed"), [{ kind: "component_renamed", from: "Inline Enum", to: "Inline Size Enum" }]);
  assert.equal(r.results["1:1"].status, "drift");
  // 古い名前をキーにした許容リスト: 許容は効かせたまま、キーを直すよう出す（別の行の stale_allow にはしない）
  const dir = workCopy((d) => fs.writeFileSync(path.join(d, "allow.json"), JSON.stringify({ Badge: { $code: { testID: "id" } }, "Inline Enum": { Extra: "コードに無い" } })));
  const s2 = JSON.parse(JSON.stringify(next));
  s2.components["1:1"].props.Extra = { type: "BOOLEAN" };
  r = check(s2, dir);
  assert.deepEqual(issues(r, "1:1", "unaccounted"), [], "古い名前のキーの許容は効く");
  assert.deepEqual(issues(r, "1:1", "stale_allow").map((i) => [i.side, i.prop, i.renamedTo]), [["key", "Inline Enum", "Inline Size Enum"]]);
  assert.equal(r.results["allowlist:Inline Enum"], undefined);
  // $renamed で確認済みにする
  const dir2 = workCopy((d) => fs.writeFileSync(path.join(d, "allow.json"), JSON.stringify({ Badge: { $code: { testID: "id" } }, "Inline Size Enum": { $renamed: "Inline Enum" } })));
  r = check(next, dir2);
  assert.deepEqual(issues(r, "1:1", "component_renamed"), []);
});

await test("修正 6（code_prop_missing の文言）: 似た名前の prop がコードにあれば「名前が変わった可能性」、無ければ「コードから消えた」", () => {
  const dir = workCopy((d) => {
    writeTpl(d, "Renamed", "6:4", 'export default { example: figma.code`<Badge label="x" icon="x" tone="info" dismissLabel="x" sizeVariant="small" />` }', { source: true });
    writeTpl(d, "Removed", "6:5", 'export default { example: figma.code`<Badge label="x" icon="x" tone="info" dismissLabel="x" size="small" elevation="2" />` }', { source: true });
  });
  const r = check(snapshot({ "6:4": component("Renamed", {}), "6:5": component("Removed", {}) }), dir);
  const [renamed] = issues(r, "6:4", "code_prop_missing");
  assert.deepEqual(renamed.candidates, ["size"]);
  assert.match(describeIssue(renamed), /名前が変わった可能性: コードの `size`/);
  const [removed] = issues(r, "6:5", "code_prop_missing");
  assert.equal(removed.candidates, undefined);
  assert.match(describeIssue(removed), /コードから消えた/);
  assert.equal(issueKey(renamed), issueKey({ kind: "code_prop_missing", prop: "sizeVariant" }), "候補はラチェットの鍵に入れない");
});

await test("修正 6（表示）: 同じ引数の code_required_missing と code_prop_unmapped は、判定にはどちらも残し、人に見せる行は 1 つにまとめる", () => {
  const list = [
    { kind: "code_required_missing", prop: "icon", component: "Badge", when: {}, states: 2, of: 2, sample: "" },
    { kind: "code_prop_unmapped", prop: "icon", component: "Badge" },
    { kind: "code_prop_unmapped", prop: "size", component: "Badge" },
  ];
  const lines = describeIssues(list);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /`icon` を省略できないのに.*code_prop_unmapped も同じ prop/);
  assert.match(lines[1], /`size`/);
});

console.log(rows.join("\n"));
const failed = rows.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${rows.length} 件中、期待どおり ${rows.length - failed}`);
