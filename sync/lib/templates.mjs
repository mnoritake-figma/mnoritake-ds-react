// Code side of ds-sync: read the parserless `.figma.ts` templates of one platform and list
// which Figma properties each one reads, with the variant values it maps. No Figma access.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const METHOD_TYPE = {
  getEnum: "VARIANT",
  getString: "TEXT",
  getBoolean: "BOOLEAN",
  getInstanceSwap: "INSTANCE_SWAP",
  getSlot: "SLOT",
  getPropertyValue: null, // any type
};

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

function nodeIdFromUrl(url) {
  const m = /node-id=([0-9]+[-:][0-9]+)/.exec(url);
  return m ? m[1].replace("-", ":") : null;
}

/** Parse one template file into { nodeId, component, source, props }. */
export function readTemplate(file, text, substitutions = {}) {
  const header = (k) => new RegExp(`^//\\s*${k}=(.+)$`, "m").exec(text)?.[1].trim();
  let url = header("url") ?? "";
  for (const [k, v] of Object.entries(substitutions)) url = url.replaceAll(k, v);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const props = {};

  // Only the selected instance's own properties count. Nested layers found with findInstance()
  // carry their own component's properties and are checked by that component's template.
  const selected = new Set(["figma.selectedInstance"]);
  const collectAliases = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer?.getText(sf) === "figma.selectedInstance") {
      selected.add(node.name.text);
    }
    ts.forEachChild(node, collectAliases);
  };
  collectAliases(sf);
  const isSelectedCall = (node) =>
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text in METHOD_TYPE &&
    selected.has(node.expression.expression.getText(sf));

  // Helpers such as `function swapped(name) { instance.getInstanceSwap(name) }` read the
  // property named by their argument; a call `swapped("Icon End")` is a read of "Icon End".
  const helpers = {};
  const collectHelpers = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const params = node.parameters.map((p) => p.name.getText(sf));
      const find = (n) => {
        if (isSelectedCall(n) && n.arguments[0] && ts.isIdentifier(n.arguments[0])) {
          const index = params.indexOf(n.arguments[0].text);
          if (index !== -1) helpers[node.name.text] = { method: n.expression.name.text, index };
        }
        ts.forEachChild(n, find);
      };
      find(node);
    }
    ts.forEachChild(node, collectHelpers);
  };
  collectHelpers(sf);

  const record = (method, name, map) => {
    const entry = (props[name] ??= { types: [], values: null });
    const type = METHOD_TYPE[method];
    if (type && !entry.types.includes(type)) entry.types.push(type);
    if (method === "getEnum" && map && ts.isObjectLiteralExpression(map)) {
      const keys = map.properties
        .map((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null))
        .filter(Boolean);
      entry.values = [...new Set([...(entry.values ?? []), ...keys])].sort();
    }
  };
  const visit = (node) => {
    if (isSelectedCall(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      record(node.expression.name.text, node.arguments[0].text, node.arguments[1]);
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && helpers[node.expression.text]) {
      const h = helpers[node.expression.text];
      const arg = node.arguments[h.index];
      if (arg && ts.isStringLiteralLike(arg)) record(h.method, arg.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return {
    nodeId: nodeIdFromUrl(url),
    component: header("component") ?? null,
    source: header("source") ?? null,
    template: file,
    props,
  };
}

/**
 * Manifest of one platform repository, driven by its own figma.config.json so the checker sees
 * exactly the files the Code Connect CLI would publish. Icon batch files are counted, not read.
 */
export function buildManifest({ repoDir, platform }) {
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
  let iconConnections = 0;
  for (const file of files) {
    if (file.endsWith(".figma.batch.json")) {
      iconConnections += JSON.parse(fs.readFileSync(path.join(root, file), "utf8")).components?.length ?? 0;
      continue;
    }
    if (!file.endsWith(".figma.ts") && !file.endsWith(".figma.tsx")) continue;
    const t = readTemplate(file, fs.readFileSync(path.join(root, file), "utf8"), config.documentUrlSubstitutions);
    if (!t.nodeId) continue;
    if (templates[t.nodeId]) duplicates.push(t.nodeId);
    templates[t.nodeId] = t;
  }
  const allow = platform.allowlist ? readAllowlist(path.join(repoDir, platform.allowlist)) : {};
  return { platform: platform.id, label: config.label, templates, duplicates, iconConnections, allow };
}

/**
 * Allowlist of properties deliberately not mapped, keyed by component name or node id:
 * { "Header": { "State": "runtime state" } }. Reasons end up in the report and in Notion.
 */
function readAllowlist(file) {
  if (!fs.existsSync(file)) return {};
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (k.startsWith("$")) continue;
    out[k] = Object.fromEntries(Object.entries(v).map(([p, r]) => [p, typeof r === "string" ? r : JSON.stringify(r)]));
  }
  return out;
}
