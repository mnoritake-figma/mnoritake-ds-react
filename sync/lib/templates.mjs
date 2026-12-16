// Code side of ds-sync: find the parserless `.figma.ts` templates of one platform, read them the
// way the official CLI does (`figma connect parse`), and run each one in every Figma state of its
// component to record what it reads and what code it writes. No Figma access.
//
// Nothing here parses the template's own source: the CLI turns it into the JavaScript Figma runs,
// lib/run/execute.mjs runs that JavaScript against a mock of the template API, and the code
// example it returns is read with public parsers (TypeScript for JSX, tree-sitter for Swift).
import fs from "node:fs";
import path from "node:path";
import { checkImports, readCodeApi, sourcePath } from "./code/index.mjs";
import { cliVersion, isRawTemplate, parseRawFile } from "./run/cli.mjs";
import { executeTemplate } from "./run/execute.mjs";

function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

function walkFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

export function nodeIdOf(url) {
  try {
    return new URL(url).searchParams.get("node-id")?.replace("-", ":") ?? null;
  } catch {
    return null;
  }
}

/**
 * The templates of one platform repository, driven by its own figma.config.json so the checker
 * sees exactly the files the CLI would publish, each read with the CLI's own parseRawFile.
 * Icon batch files are counted, not read. Cheap: nothing is run.
 */
export function collectTemplates({ repoDir, platform }) {
  const configPath = path.join(repoDir, platform.figmaConfig ?? "figma.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8")).codeConnect;
  const root = path.dirname(configPath);
  const include = (config.include ?? []).map(globToRegExp);
  const exclude = (config.exclude ?? []).map(globToRegExp);
  const files = walkFiles(root)
    .filter((f) => include.some((r) => r.test(f)) && !exclude.some((r) => r.test(f)))
    .sort();
  const templates = {};
  const duplicates = [];
  const unreadable = [];
  let iconConnections = 0;
  for (const file of files) {
    if (file.endsWith(".figma.batch.json")) {
      iconConnections += JSON.parse(fs.readFileSync(path.join(root, file), "utf8")).components?.length ?? 0;
      continue;
    }
    if (!/\.(ts|tsx|js)$/.test(file)) continue;
    const full = path.join(root, file);
    if (!isRawTemplate(fs.readFileSync(full, "utf8"))) continue; // a parser-based file; parse-check covers it
    let doc;
    try {
      doc = parseRawFile(full, config, root);
    } catch (e) {
      unreadable.push({ template: file, error: String(e.message).split("\n")[0] });
      continue;
    }
    const nodeId = nodeIdOf(doc.figmaNode);
    if (!nodeId) {
      unreadable.push({ template: file, error: `node-id の無い URL: ${doc.figmaNode}` });
      continue;
    }
    if (templates[nodeId]) duplicates.push(nodeId);
    templates[nodeId] = {
      nodeId,
      template: file,
      component: doc.component ?? null,
      source: doc.source || null,
      language: doc.language,
      label: doc.label,
      js: doc.template,
    };
  }
  return { platform: platform.id, label: config.label, language: config.language, templates, duplicates, unreadable, iconConnections, cliVersion };
}

/**
 * Manifest of one platform: the templates, each run in every state of its Figma component
 * (snapshot), plus the API of the component it calls (TypeScript checker / Swift symbol graph)
 * and the allowlist.
 */
export function buildManifest({ repoDir, platform, snapshot }) {
  const m = collectTemplates({ repoDir, platform });
  // Nested instances are looked up in the snapshot; "connected" = has a template on this platform.
  const context = { components: snapshot?.components ?? {}, connected: new Set(Object.keys(m.templates)) };
  for (const t of Object.values(m.templates)) {
    const fig = snapshot?.components?.[t.nodeId];
    if (!fig) continue; // orphan: nothing to run against
    const r = executeTemplate({ template: t.js, file: t.template, fig, language: t.language, context });
    t.run = r;
    // Meta information the template exports itself (id, imports, metadata) comes from running it.
    const first = r.runs.find((x) => x.exported);
    if (first) t.exported = first.exported;
    t.roots = [...new Set(r.runs.map((x) => x.call?.root).filter(Boolean))];
  }
  // Does the file the template links to exist?
  const ownRepo = (platform.repo ?? "").toLowerCase();
  for (const t of Object.values(m.templates)) {
    if (t.source && t.source.toLowerCase().includes(`github.com/${ownRepo}/`)) {
      t.sourceExists = fs.existsSync(sourcePath(repoDir, t.source));
    }
  }
  // The modules and names the template's imports name (in any state that ran through).
  if (platform.codeCheck) {
    const imports = checkImports(platform, repoDir, Object.values(m.templates).filter((t) => t.run));
    for (const [id, r] of Object.entries(imports)) m.templates[id].importCheck = r;
  }
  // Code side, any language: the API of the component the example calls (in some state).
  if (platform.codeCheck) {
    const targets = Object.values(m.templates)
      .filter((t) => t.sourceExists && t.component && t.roots?.includes(t.component))
      .map((t) => ({ id: t.nodeId, file: sourcePath(repoDir, t.source), name: t.component }));
    const code = readCodeApi(platform, repoDir, targets);
    for (const [id, info] of Object.entries(code)) m.templates[id].code = info;
  }
  m.allow = platform.allowlist ? readAllowlist(path.join(repoDir, platform.allowlist)) : {};
  m.allowlistFile = platform.allowlist ?? null;
  return m;
}

export const ALLOW_CATEGORIES = {
  "code-only": "コードのみ",
  "pending-figma": "Figma の対応待ち",
};

/**
 * Allowlist of deliberate differences, keyed by component name or node id. Two sides:
 *
 *   {
 *     "Tag": {
 *       "State": "Hover は実行時の押下状態",                     ← Figma の property（従来の形）
 *       "Size": { "reason": "…" },                               ← 同じ、オブジェクトでも書ける
 *       "$code": {                                               ← コードの props（Swift は init の引数ラベル）
 *         "testID": { "category": "code-only", "reason": "テスト用の ID" },
 *         "size":   { "category": "pending-figma", "reason": "Figma に Size がまだ無い", "figmaProperty": "Size" },
 *         "style":  "見た目の上書き用"                               ← 文字列だけなら category は code-only
 *       }
 *     }
 *   }
 *
 * "$roots": { "Form": "理由" } … コード例の先頭に、部品と別の要素を出してよい（FormBox → Form）。
 * "$renamed": "古い名前" … Figma での部品の改名（component_renamed）を確認済みにする。
 * category: "code-only"（コードにしか無い。Figma に出す予定もない）/ "pending-figma"（Figma に
 * property ができたらテンプレートで対応する）。figmaProperty は pending-figma のとき、Figma に
 * 現れるはずの property 名（省略時は prop と同じ名前を、大文字小文字・空白・is/has を無視して探す）。
 * Returns { [key]: { figma: { prop: { reason } }, code: { prop: { reason, category, figmaProperty? } }, roots: { element: { reason } }, renamed: [name], problems: [] } }.
 */
export function readAllowlist(file) {
  if (!fs.existsSync(file)) return {};
  return parseAllowlist(JSON.parse(fs.readFileSync(file, "utf8")));
}

export function parseAllowlist(data) {
  const out = {};
  // keys starting with "$" are comments
  const text = (r) => (typeof r === "string" ? r : r && typeof r === "object" && typeof r.reason === "string" ? r.reason : JSON.stringify(r));
  for (const [k, v] of Object.entries(data ?? {})) {
    if (k.startsWith("$")) continue;
    const entry = { figma: {}, code: {}, roots: {}, renamed: [], problems: [] };
    for (const [p, r] of Object.entries(v ?? {})) {
      if (p === "$roots") {
        // Elements other than the component that the example may start with: { "Form": "理由" }
        if (r && typeof r === "object" && !Array.isArray(r)) for (const [name, why] of Object.entries(r)) entry.roots[name] = { reason: text(why) };
        else entry.problems.push(`$roots は { "要素名": "理由" } で書く`);
        continue;
      }
      if (p === "$renamed") {
        // Old Figma names of the component, acknowledged after a rename: "Old" or ["Old", …]
        const names = Array.isArray(r) ? r : [r];
        if (names.every((n) => typeof n === "string")) entry.renamed.push(...names);
        else entry.problems.push(`$renamed は古い名前の文字列（か、その配列）で書く`);
        continue;
      }
      if (p === "$code") {
        for (const [cp, cr] of Object.entries(r ?? {})) {
          const category = typeof cr === "string" ? "code-only" : cr?.category ?? "code-only";
          if (!ALLOW_CATEGORIES[category]) entry.problems.push(`$code.${cp}: category "${category}" は使えない（${Object.keys(ALLOW_CATEGORIES).join(" / ")}）`);
          entry.code[cp] = { reason: text(cr), category, ...(cr?.figmaProperty ? { figmaProperty: cr.figmaProperty } : {}) };
        }
        continue;
      }
      if (p.startsWith("$")) continue;
      entry.figma[p] = { reason: text(r) };
    }
    out[k] = entry;
  }
  return out;
}
