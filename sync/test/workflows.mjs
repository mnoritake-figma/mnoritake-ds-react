// The gates (the checks that pass or fail a pull request) must run the checker of the hub's main,
// never a branch that happens to have the same name: otherwise pushing a loosened checker to a
// branch of mnoritake-ds-react with the PR's branch name would let a Swift / RN PR through.
// The checker's own tests are the only place where same-named branches are paired.
//   node sync/test/workflows.mjs [--swift ../mnoritake-ds-swift] [--rn ../mnoritake-ds-reactNative]
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const react = path.resolve(here, "..", "..");
const arg = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const dirs = {
  swift: path.resolve(arg("swift", path.join(react, "..", "mnoritake-ds-swift"))),
  "react-native": path.resolve(arg("rn", path.join(react, "..", "mnoritake-ds-reactnative"))),
};

/** Every `uses: actions/checkout` step: { repository, ref } as written (no YAML library needed). */
export function checkouts(text) {
  const lines = text.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)- uses: actions\/checkout@/.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    const step = { repository: null, ref: null, line: i + 1 };
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === "" || l.trim().startsWith("#")) continue;
      const lead = l.length - l.trimStart().length;
      if (lead <= indent) break; // next step (or the end of the steps)
      const kv = /^\s*(repository|ref):\s*(.+?)\s*(#.*)?$/.exec(l);
      if (kv) step[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
    }
    out.push(step);
  }
  return out;
}

const read = (dir, wf) => fs.readFileSync(path.join(dir, ".github", "workflows", wf), "utf8");
const rows = [];
function test(name, fn) {
  try {
    fn();
    rows.push(`ok   ${name}`);
  } catch (e) {
    rows.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
}

for (const [id, dir] of Object.entries(dirs)) {
  if (!fs.existsSync(dir)) {
    rows.push(`skip ${id}: ${dir} が無い`);
    continue;
  }
  for (const wf of ["ds-sync-pr.yml", "validate.yml"]) {
    test(`${id} の ${wf}: 照合役（mnoritake-ds-react）は main だけを取ってきて判定し、同じ名前のブランチを探さない`, () => {
      const text = read(dir, wf);
      const hub = checkouts(text).filter((c) => /mnoritake-figma\/mnoritake-ds-react$/i.test(c.repository ?? ""));
      assert.ok(hub.length > 0, "照合役を取ってくる checkout が無い");
      for (const c of hub) assert.equal(c.ref, "main", `${wf}:${c.line} の照合役の ref が ${c.ref ?? "（既定のブランチ）"}`);
      assert.doesNotMatch(text, /head_ref|ls-remote/, "PR のブランチ名で照合役のブランチを選んでいる");
    });
  }
}

test("React の ds-sync.yml（本番の照合）: Swift / RN は main を取ってくる", () => {
  const text = read(react, "ds-sync.yml");
  const platforms = checkouts(text).filter((c) => /mnoritake-ds-(swift|reactNative)$/i.test(c.repository ?? ""));
  assert.equal(platforms.length, 2);
  for (const c of platforms) assert.equal(c.ref, "main", `${c.repository} の ref が ${c.ref}`);
  assert.doesNotMatch(text, /head_ref/);
});

test("React の ds-sync-pr.yml（React の PR のゲート）: 照合コードはベースブランチのコミットから取り出す", () => {
  const text = read(react, "ds-sync-pr.yml");
  assert.match(text, /git archive "origin\/\$\{BASE_REF\}" sync/);
  assert.match(text, /node "\$HUB\/sync\/ds-sync\.mjs" pr-check/);
  assert.doesNotMatch(text, /head_ref/);
});

test("React のテスト（ds-sync-test.yml・ds-sync-swift-test.yml）: Swift / RN の同じ名前のブランチがあれば組み合わせる", () => {
  for (const wf of ["ds-sync-test.yml", "ds-sync-swift-test.yml"]) {
    const text = read(react, wf);
    const platforms = checkouts(text).filter((c) => /mnoritake-ds-(swift|reactNative)$/i.test(c.repository ?? ""));
    assert.ok(platforms.length > 0, wf);
    for (const c of platforms) assert.match(c.ref ?? "", /steps\.pair\.outputs/, `${wf}: ${c.repository}`);
    assert.match(text, /head_ref/, wf);
  }
});

console.log(rows.join("\n"));
const failed = rows.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${rows.length} 件中、期待どおり ${rows.length - failed}`);
