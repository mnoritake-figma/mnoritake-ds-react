// End-to-end scenarios for ds-sync, without network: each one changes one side on purpose and
// checks that the checker, the PR gate, the Notion writer and the issue writer react correctly.
//   node sync/test/scenarios.mjs [--swift ../mnoritake-ds-swift] [--rn ../mnoritake-ds-reactNative]
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, regressions } from "../lib/check.mjs";
import { diffSnapshots, makeComponent } from "../lib/figma.mjs";
import { buildManifest } from "../lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const config = JSON.parse(fs.readFileSync(path.join(sync, "platforms.json"), "utf8"));
const arg = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const dirs = {
  react: path.resolve(sync, ".."),
  swift: path.resolve(arg("swift", path.join(sync, "..", "..", "mnoritake-ds-swift"))),
  "react-native": path.resolve(arg("rn", path.join(sync, "..", "..", "mnoritake-ds-reactnative"))),
};
const platform = (id) => config.platforms.find((p) => p.id === id);
const snapshot = JSON.parse(fs.readFileSync(path.join(sync, "state", "figma-snapshot.json"), "utf8"));
const clone = (v) => JSON.parse(JSON.stringify(v));
const checkAll = (snap) =>
  Object.fromEntries(
    Object.keys(dirs)
      .filter((id) => fs.existsSync(dirs[id]))
      .map((id) => [id, checkPlatform({ snapshot: snap, manifest: buildManifest({ repoDir: dirs[id], platform: platform(id), snapshot: snap }) })]),
  );
const results = [];
const scenario = async (name, fn) => {
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${e.message.split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
};

/** Re-hash a component after editing its props, as the REST snapshot would. */
function edit(snap, id, mutate) {
  const c = snap.components[id];
  const props = clone(c.props);
  mutate(props);
  const definitions = Object.fromEntries(
    Object.entries(props).map(([name, p]) => [name, { name, type: p.type, variantOptions: p.options }]),
  );
  snap.components[id] = makeComponent({ name: c.name, key: c.key, properties: definitions });
}

const TAG = "7:654";
const BUTTON = "3:129";
const ICON_BUTTON = "5:133";
// What main reports today (code-only props, required props missing in some states …): the
// scenarios look at what changes relative to it, as the PR gate does.
const base = checkAll(snapshot);
const fresh = (all) => Object.fromEntries(Object.entries(all).map(([id, r]) => [id, regressions(base[id], r)]));
const FIGMA_KINDS = new Set(["missing_prop", "type_mismatch", "option_added", "option_removed", "unaccounted", "stale_allow", "template_error", "template_output_unreadable", "duplicate_template", "orphan"]);

await scenario("1. 何も変えなければ、3 プラットフォームとも Figma 側の不一致と実行できないテンプレートは 0 件で、2 回照合しても同じ結果", () => {
  for (const [id, r] of Object.entries(base)) {
    const figmaSide = Object.values(r.results).flatMap((x) => (x.issues ?? []).filter((i) => FIGMA_KINDS.has(i.kind)));
    assert.deepEqual(figmaSide, [], id);
    assert.equal(r.counts.orphan, 0, id);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(checkAll(snapshot))), JSON.parse(JSON.stringify(base)), "実行の結果が毎回同じ");
});

await scenario("2. Figma で Tag の Scheme に Info を足すと、Tag だけハッシュが変わり、3 プラットフォームとも Tag にだけ option_added が増える", () => {
  const next = clone(snapshot);
  edit(next, TAG, (p) => p.Scheme.options.push("Info"));
  const diff = diffSnapshots(snapshot, next);
  assert.deepEqual(diff, { added: [], removed: [], changed: [TAG], structure: [], renamed: [] });
  for (const [id, f] of Object.entries(fresh(checkAll(next)))) {
    assert.deepEqual(f.map((x) => x.id), [TAG], `${id}: Tag 以外は巻き込まない`);
    assert.deepEqual(f[0].issues, [{ kind: "option_added", prop: "Scheme", values: ["Info"] }], id);
  }
});

await scenario("3. Figma で Button の Label を Text に改名すると、改名前の参照と未使用の新プロパティの両方が出る", () => {
  const next = clone(snapshot);
  edit(next, BUTTON, (p) => {
    p.Text = p.Label;
    delete p.Label;
  });
  const f = fresh(checkAll(next)).react;
  const kinds = f.flatMap((x) => x.issues.map((i) => `${x.id} ${i.kind}:${i.prop}`)).sort();
  assert.deepEqual(kinds, [`${BUTTON} missing_prop:Label`, `${BUTTON} unaccounted:Text`]);
});

await scenario("4. Figma で色だけ変えた想定（プロパティは同じ）では、ハッシュも照合結果も変わらない", () => {
  const next = clone(snapshot);
  edit(next, TAG, () => {});
  assert.deepEqual(diffSnapshots(snapshot, next).changed, []);
});

await scenario("5. Figma から部品を消すと、テンプレートが残っているプラットフォームで「Figma から削除」になる", () => {
  const next = clone(snapshot);
  delete next.components[TAG];
  for (const [id, r] of Object.entries(checkAll(next))) assert.equal(r.results[TAG].status, "orphan", id);
});

await scenario("6. RN の PR で Tag の Warning の対応を消すと PR チェックが落ち、無関係の PR は通る", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ds-sync-rn-"));
  fs.cpSync(dirs["react-native"], work, { recursive: true, filter: (s) => !s.includes("node_modules") });
  const baseline = checkPlatform({ snapshot, manifest: buildManifest({ repoDir: work, platform: platform("react-native"), snapshot }) });
  const file = path.join(work, "code-connect", "Tag.figma.ts");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(', Warning: "warning"', ""));
  const pr = checkPlatform({ snapshot, manifest: buildManifest({ repoDir: work, platform: platform("react-native"), snapshot }) });
  const fresh = regressions(baseline, pr);
  assert.equal(fresh.length, 1);
  assert.deepEqual(fresh[0].issues, [{ kind: "option_added", prop: "Scheme", values: ["Warning"] }]);
  assert.equal(regressions(baseline, baseline).length, 0);
  fs.rmSync(work, { recursive: true, force: true });
});

await scenario("7. 許容リストに理由を書いた差分は不一致にならず、理由が残る", () => {
  const tag = base["react-native"].results[TAG];
  assert.ok(!tag.issues.some((i) => i.prop === "State"), JSON.stringify(tag.issues));
  assert.deepEqual(tag.allowed.map((a) => a.prop), ["State"]);
});

await scenario("8. Notion: 同期キーが同じ行は書き換えず、変わった行だけ更新する", async () => {
  const { rowFor, syncNotion } = await import("../lib/notion.mjs");
  const report = { checkedAt: "2026-12-14T00:00:00Z", platforms: checkAll(snapshot) };
  const ids = [...new Set([...Object.keys(snapshot.components), ...Object.values(report.platforms).flatMap((r) => Object.keys(r.results))])];
  const rows = ids.map((id, n) => ({
    id: `page-${n}`,
    properties: {
      "Node ID": { rich_text: [{ plain_text: id }] },
      同期キー: { rich_text: [{ plain_text: id === TAG ? "stale" : rowFor({ id, config, report, snapshot }).key }] },
    },
  }));
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    const body = url.includes("/query") ? { results: rows, has_more: false } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  };
  Object.assign(process.env, { NOTION_TOKEN: "test", NOTION_DATA_SOURCE_ID: "ds" });
  try {
    await syncNotion({ config, report });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.NOTION_TOKEN;
    delete process.env.NOTION_DATA_SOURCE_ID;
  }
  assert.deepEqual(calls, ["POST /v1/data_sources/ds/query", "PATCH /v1/pages/page-" + ids.indexOf(TAG)]);
});

await scenario("9. Issue: 不一致で起票し、同じ不一致では二重に起票せず、一致したら閉じる", async () => {
  const { syncIssues } = await import("../lib/issues.mjs");
  // Icon Button は RN で一致している部品。Variant に Danger を足して、その部品だけの Issue を見る
  assert.equal(base["react-native"].results[ICON_BUTTON].status, "in_sync");
  const pick = (r) => ({ ...r, results: { [ICON_BUTTON]: r.results[ICON_BUTTON] } });
  const next = clone(snapshot);
  edit(next, ICON_BUTTON, (p) => p.Variant.options.push("Danger"));
  const only = { platforms: { "react-native": pick(checkAll(next)["react-native"]) } };
  const issues = [];
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(url);
    calls.push(`${init.method} ${pathname}`);
    if (init.method === "GET") return new Response(JSON.stringify(issues.filter((i) => i.state === "open")), { status: 200 });
    if (init.method === "POST" && pathname.endsWith("/issues")) {
      const body = JSON.parse(init.body);
      issues.push({ number: issues.length + 1, state: "open", ...body });
      return new Response("{}", { status: 201 });
    }
    if (init.method === "PATCH") {
      const n = Number(pathname.split("/").pop());
      Object.assign(issues[n - 1], JSON.parse(init.body));
    }
    return new Response("{}", { status: 200 });
  };
  process.env.DS_SYNC_GITHUB_TOKEN = "test";
  try {
    await syncIssues({ config, report: only });
    await syncIssues({ config, report: only });
    assert.equal(issues.length, 1, "同じ不一致で 2 件目を作らない");
    assert.match(issues[0].body, /Variant.*Danger/);
    await syncIssues({ config, report: { platforms: { "react-native": pick(base["react-native"]) } } });
    assert.equal(issues[0].state, "closed");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DS_SYNC_GITHUB_TOKEN;
  }
});

await scenario("10. REST: 未公開でもテンプレートが指す部品は読み、ノードが無いものだけを落とす", async () => {
  const { fetchSnapshot } = await import("../lib/figma.mjs");
  const set = (name, props) => ({ type: "COMPONENT_SET", name, componentPropertyDefinitions: props });
  const nodes = {
    "3:129": { document: set("Button", { "Label#1:0": { type: "TEXT" }, Size: { type: "VARIANT", variantOptions: ["Small", "Medium"] } }) },
    "7:931": { document: set("Tooltip", { Placement: { type: "VARIANT", variantOptions: ["Top", "Bottom"] } }) },
    "9:999": null, // deleted in Figma
  };
  const requested = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers["X-Figma-Token"], "t");
    const u = new URL(url);
    if (u.pathname.endsWith("/component_sets")) {
      return new Response(JSON.stringify({ meta: { component_sets: [{ node_id: "3:129", key: "k-button", containing_frame: { pageName: "Buttons" } }] } }));
    }
    if (u.pathname.endsWith("/components")) return new Response(JSON.stringify({ meta: { components: [] } }));
    const ids = u.searchParams.get("ids").split(",");
    requested.push(...ids);
    return new Response(JSON.stringify({ nodes: Object.fromEntries(ids.map((id) => [id, nodes[id] ?? null])) }));
  };
  try {
    const snap = await fetchSnapshot({ fileKey: "f", token: "t", templateIds: ["3:129", "7:931", "9:999"] });
    assert.deepEqual(requested.sort(), ["3:129", "7:931", "9:999"]);
    assert.deepEqual(Object.keys(snap.components), ["3:129", "7:931"]);
    assert.equal(snap.components["3:129"].published, true);
    assert.equal(snap.components["7:931"].published, false);
    assert.deepEqual(snap.components["3:129"].props.Label, { type: "TEXT" });
    assert.deepEqual(snap.components["3:129"].props.Size.options, ["Medium", "Small"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("11. 毎時の確認: 公開日時が変わった部品だけを拾い、変化が無ければ照合に進まない", async () => {
  const { fetchPublished, publishIndex } = await import("../lib/figma.mjs");
  const meta = (updated) => ({
    component_sets: [
      { node_id: "3:129", key: "a", name: "Button", updated_at: updated, containing_frame: { pageName: "Buttons" } },
      { node_id: "9:1", key: "i", name: "Icon Set", updated_at: "x", containing_frame: { pageName: "Icons" } },
    ],
    components: [
      { node_id: "3:130", key: "v", name: "Variant=Primary", updated_at: "x", containing_frame: { containingStateGroup: { nodeId: "3:129" } } },
      { node_id: "7:931", key: "t", name: "Tooltip", updated_at: "2026-12-01", containing_frame: { pageName: "Tooltip" } },
    ],
  });
  const realFetch = globalThis.fetch;
  let updated = "2026-12-01";
  globalThis.fetch = async (url) => {
    const m = meta(updated);
    return new Response(JSON.stringify({ meta: url.endsWith("/component_sets") ? { component_sets: m.component_sets } : { components: m.components } }));
  };
  try {
    const first = publishIndex(await fetchPublished({ fileKey: "f", token: "t" }));
    assert.deepEqual(Object.keys(first), ["3:129", "7:931"], "アイコンのページと、セットの中のバリアントは数えない");
    const same = publishIndex(await fetchPublished({ fileKey: "f", token: "t" }));
    assert.deepEqual(same, first);
    updated = "2026-12-14";
    const next = publishIndex(await fetchPublished({ fileKey: "f", token: "t" }));
    assert.deepEqual(Object.keys(next).filter((id) => next[id] !== first[id]), ["3:129"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("12. 公開ログ: 画面で付けた接続を拾い、IconButton をアイコンと取り違えない", async () => {
  const { parseUiMappingWarning, syncUiMappingIssue } = await import("../lib/ui-mappings.mjs");
  const log = fs.readFileSync(path.join(here, "fixtures", "publish-ui-warning.log"), "utf8");
  const found = parseUiMappingWarning(log);
  assert.equal(found.label, "React");
  assert.deepEqual(found.nodes.map((n) => n.nodeId), ["6:533", "6:508", "6:483", "5:133", "5:683"]);
  assert.equal(parseUiMappingWarning("Successfully uploaded to Figma, for React:\n-> Button https://x?node-id=3-129\n"), null);

  const issues = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init.method === "GET") return new Response(JSON.stringify(issues.filter((i) => i.state === "open")));
    if (init.method === "POST" && url.endsWith("/issues")) issues.push({ number: issues.length + 1, state: "open", ...JSON.parse(init.body) });
    if (init.method === "PATCH") Object.assign(issues[Number(url.split("/").pop()) - 1], JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  };
  process.env.GITHUB_TOKEN = "test";
  try {
    const icons = new Set(["5:683"]);
    assert.equal(await syncUiMappingIssue({ repo: "o/r", label: "React", found, icons }), "opened");
    assert.match(issues[0].body, /### 部品（4 件）[\s\S]*IconButton[\s\S]*### アイコン（1 件）\nIconActivity/);
    assert.equal(await syncUiMappingIssue({ repo: "o/r", label: "React", found, icons }), "updated");
    assert.equal(issues.length, 1);
    assert.equal(await syncUiMappingIssue({ repo: "o/r", label: "React", found: null, icons }), "closed");
    assert.equal(issues[0].state, "closed");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GITHUB_TOKEN;
  }
});

console.log(results.join("\n"));
