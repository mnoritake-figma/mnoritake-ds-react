// Code side of ds-sync: read the parserless `.figma.ts` templates of one platform and list
// which Figma properties each one reads, with the variant values it maps. No Figma access.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { readCodeApi, sourcePath } from "./code/index.mjs";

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
export function readTemplate(file, text, substitutions = {}, { language } = {}) {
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
    ...readExample(sf, selected, language),
  };
}

const literal = (n) =>
  ts.isStringLiteralLike(n) ? n.text : n.kind === ts.SyntaxKind.TrueKeyword ? true : n.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;

/**
 * What the template hands to the code: the root element of `figma.code`…`` and the props
 * written on it, with the values each prop can take when it comes from a getEnum/getBoolean map.
 * Returns { root, emits: [{ prop, values, complete }] } or {} when there is no code example.
 */
/** A value renderProp drops (prints no attribute for): false, "", undefined, null. */
function vanishes(e) {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return (
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(e) && e.text === "undefined") ||
    (ts.isStringLiteralLike(e) && e.text === "")
  );
}

function readExample(sf, selected, language) {
  // Variables that hold the result of a map: const size = instance.getEnum("Size", { Medium: "medium" })
  const vars = {};
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      const call = node.initializer;
      const method = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : null;
      const onSelected = method && selected.has(call.expression.expression.getText(sf));
      const map = call.arguments[1];
      const source = call.arguments[0];
      const figmaProp = source && ts.isStringLiteralLike(source) ? source.text : null;
      if (onSelected && (method === "getEnum" || method === "getBoolean") && map && ts.isObjectLiteralExpression(map)) {
        const inits = map.properties.filter(ts.isPropertyAssignment).map((p) => p.initializer);
        const values = inits.map((i) => literal(i));
        vars[node.name.text] = {
          figmaProp,
          values: values.filter((v) => v !== undefined),
          // getEnum with only literal values is the full list the template can produce
          complete: method === "getEnum" && values.every((v) => v !== undefined),
          // renderProp leaves the prop out when the value is false, "" or undefined
          mayVanish: inits.some(vanishes),
        };
      } else if (onSelected && method === "getBoolean" && !map) {
        vars[node.name.text] = { figmaProp, values: null, complete: false, mayVanish: true };
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  // The example of the default export comes first: helper functions in a template can hold
  // other figma.code`…` fragments (Swift templates build children with figma.code``).
  let tagged;
  const findExample = (node) => {
    if (
      !tagged &&
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === "example" &&
      ts.isTaggedTemplateExpression(node.initializer) &&
      /^figma\.(code|tsx)$/.test(node.initializer.tag.getText(sf))
    )
      tagged = node.initializer;
    ts.forEachChild(node, findExample);
  };
  findExample(sf);
  const findTagged = (node) => {
    if (!tagged && ts.isTaggedTemplateExpression(node) && /^figma\.(code|tsx)$/.test(node.tag.getText(sf))) tagged = node;
    ts.forEachChild(node, findTagged);
  };
  findTagged(sf);
  if (!tagged || !ts.isTemplateExpression(tagged.template)) {
    const raw = tagged?.template.text;
    if (raw === undefined) return {};
    return language === "swift" ? parseSwiftCall(raw, []) : parseRoot(raw, []);
  }
  const t = tagged.template;
  let text = t.head.text;
  const exprs = [];
  t.templateSpans.forEach((span, i) => {
    exprs.push(span.expression);
    text += `__E${i}__` + span.literal.text;
  });
  return language === "swift" ? parseSwiftCall(text, exprs, vars) : parseRoot(text, exprs, vars, sf);
}

/** `.\`warning\`` → "warning": the enum case a Swift template writes for a variant value. */
const swiftCase = (v) => (typeof v === "string" ? /^\s*\.?`?([A-Za-z_]\w*)`?\s*$/.exec(v)?.[1] ?? null : null);

/**
 * Swift counterpart of parseRoot: the example starts with a call `PulseTag(label: …, scheme: …)`.
 * Only the labelled arguments of that outer call count; calls nested in an argument such as
 * `AnyView(VStack(alignment: .leading) { … })` belong to other types.
 */
function parseSwiftCall(text, exprs, vars = {}) {
  const open = /^\s*([A-Z][A-Za-z0-9_]*(?:\.[A-Z][A-Za-z0-9_]*)*)\s*\(/.exec(text);
  if (!open) return {};
  const root = open[1];
  const args = [];
  let depth = 1;
  let quote = false;
  let current = "";
  for (let i = open[0].length; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") {
        current += c + (text[i + 1] ?? "");
        i++;
        continue;
      }
      if (c === '"') quote = false;
    } else if (c === '"') quote = true;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      depth--;
      if (depth === 0) break;
    } else if (c === "," && depth === 1) {
      args.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  if (current.trim()) args.push(current);
  const emits = [];
  let positional = 0;
  let opaqueArgs = false;
  for (const arg of args) {
    const m = /^\s*`?([A-Za-z_]\w*)`?\s*:\s*([\s\S]*?)\s*$/.exec(arg);
    if (!m) {
      // unlabelled argument: a value in position, or a placeholder that may hold several arguments
      if (/^\s*__E\d+__\s*$/.test(arg)) opaqueArgs = true;
      else if (arg.trim()) positional++;
      continue;
    }
    const [, prop, value] = m;
    const placeholder = /^__E(\d+)__$/.exec(value);
    const e = placeholder ? exprs[Number(placeholder[1])] : null;
    const v = e && ts.isIdentifier(e) ? vars[e.text] : undefined;
    let values = null;
    if (v?.values) {
      const cases = v.values.map(swiftCase);
      values = cases.every(Boolean) ? cases : null;
    } else if (!placeholder && swiftCase(value) && value.trim().startsWith(".")) values = [swiftCase(value)];
    emits.push({ prop, values, complete: (v?.complete ?? false) && values !== null, figmaProp: v?.figmaProp ?? null });
  }
  return { root, rootCandidates: [], emits, positional, opaqueArgs };
}

function parseRoot(text, exprs, vars = {}, sf) {
  // Root tag: <Button …, or a placeholder choosing between names: <${hasLabel ? "InputField" : "Input"}
  const open = /<(?:([A-Z][A-Za-z0-9.]*)|__E(\d+)__)/.exec(text);
  if (!open) return {};
  let root = open[1] ?? null;
  const rootCandidates = [];
  if (open[2] !== undefined) {
    const walk = (n) => {
      if (ts.isStringLiteralLike(n)) rootCandidates.push(n.text);
      ts.forEachChild(n, walk);
    };
    if (exprs[Number(open[2])]) walk(exprs[Number(open[2])]);
  }
  // Scan the opening tag up to its closing ">" at brace depth 0 (values can contain "=>").
  let i = open.index + open[0].length;
  let depth = 0;
  let quote = null;
  const start = i;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) break;
  }
  // Only attributes of the root element count: blank out what sits inside {…} (values, nested
  // JSX such as asset={<Image src=… />}), except a brace that holds just one ${…} placeholder.
  const raw = text.slice(start, i);
  let tag = "";
  depth = 0;
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k];
    if (c === "{") {
      const close = raw.indexOf("}", k);
      const inner = close === -1 ? "" : raw.slice(k + 1, close);
      if (depth === 0 && /^\s*__E\d+__\s*$/.test(inner)) {
        tag += raw.slice(k, close + 1);
        k = close;
        continue;
      }
      depth++;
      tag += depth === 1 ? "{" : " ";
      continue;
    }
    if (c === "}") {
      depth--;
      tag += depth === 0 ? "}" : " ";
      continue;
    }
    tag += depth > 0 ? " " : c;
  }
  // Children: anything between the opening tag and the closing tag counts as passing `children`.
  const selfClosing = text[i - 1] === "/";
  const close = text.lastIndexOf("</");
  const hasChildren = !selfClosing && close > i && /\S/.test(text.slice(i + 1, close));
  // A spread ({...props}) or a placeholder that is neither an attribute value nor renderProp may
  // pass props we cannot see, so "required prop not passed" is not judged for such a template.
  let opaqueArgs = /\{\s*\.\.\./.test(raw);
  const conditional = [];
  const emits = [];
  const fromVar = (idx) => {
    const e = exprs[idx];
    return e && ts.isIdentifier(e) ? vars[e.text] : undefined;
  };
  // Attributes written directly: name="..." / name={...}
  const attr = /(?<=^|\s)([A-Za-z_][\w-]*)\s*=\s*("(__E(\d+)__|[^"]*)"|\{\s*__E(\d+)__\s*\}|\{)/g;
  let m;
  while ((m = attr.exec(tag))) {
    const idx = m[4] ?? m[5];
    const v = idx !== undefined ? fromVar(Number(idx)) : undefined;
    const staticValue = m[2].startsWith('"') && idx === undefined ? m[3] : undefined;
    emits.push({ prop: m[1], values: v?.values ?? (staticValue !== undefined ? [staticValue] : null), complete: v?.complete ?? false, figmaProp: v?.figmaProp ?? null });
  }
  // Props spread by the renderProp helper: ${rp("variant", variant)}
  for (const [, idx] of tag.matchAll(/(?<![="{])\s__E(\d+)__/g)) {
    const e = exprs[Number(idx)];
    if (!e || !ts.isCallExpression(e) || !/renderProp$|^rp$/.test(e.expression.getText(sf))) {
      // ${cond ? figma.code`size="${size}"` : ""}: attributes written only in some states
      const names = e && conditionalAttributes(e, sf);
      if (names) conditional.push(...names);
      else opaqueArgs = true;
      continue;
    }
    const [name, value] = e.arguments;
    if (!name || !ts.isStringLiteralLike(name)) continue;
    const v = value && ts.isIdentifier(value) ? vars[value.text] : undefined;
    const mayVanish = v ? !!v.mayVanish : !!value && vanishes(value);
    emits.push({ prop: name.text, values: v?.values ?? null, complete: v?.complete ?? false, figmaProp: v?.figmaProp ?? null, via: "renderProp", mayVanish });
  }
  return { root, rootCandidates, emits, hasChildren, opaqueArgs, conditional };
}

/**
 * Attribute names in `cond ? figma.code\`a="…" b={…}\` : ""` (or `cond && figma.code\`…\``): each
 * branch must be empty or a figma.code fragment made only of attributes. Anything else → null.
 */
function conditionalAttributes(e, sf) {
  const branches = ts.isConditionalExpression(e)
    ? [e.whenTrue, e.whenFalse]
    : ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? [e.right]
      : null;
  if (!branches) return null;
  const names = [];
  for (let b of branches) {
    while (ts.isParenthesizedExpression(b)) b = b.expression;
    if (ts.isStringLiteralLike(b) && !b.text.trim()) continue;
    if (!ts.isTaggedTemplateExpression(b) || !/^figma\.(code|tsx)$/.test(b.tag.getText(sf))) return null;
    const t = b.template;
    const text = ts.isNoSubstitutionTemplateLiteral(t) ? t.text : [t.head.text, ...t.templateSpans.map((x) => "__E__" + x.literal.text)].join("");
    const attrs = [...text.matchAll(/([A-Za-z_][\w-]*)\s*=\s*("[^"]*"|\{[^}]*\}|__E__)/g)];
    const rest = text.replace(/([A-Za-z_][\w-]*)\s*=\s*("[^"]*"|\{[^}]*\}|__E__)/g, "").trim();
    if (!attrs.length || rest) return null;
    names.push(...attrs.map((m) => m[1]));
  }
  return names;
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
    const t = readTemplate(file, fs.readFileSync(path.join(root, file), "utf8"), config.documentUrlSubstitutions, { language: config.language });
    if (!t.nodeId) continue;
    if (templates[t.nodeId]) duplicates.push(t.nodeId);
    templates[t.nodeId] = t;
  }
  // Does the file the template links to exist?
  const ownRepo = (platform.repo ?? "").toLowerCase();
  for (const t of Object.values(templates)) {
    if (t.source && t.source.toLowerCase().includes(`github.com/${ownRepo}/`)) {
      t.sourceExists = fs.existsSync(sourcePath(repoDir, t.source));
    }
  }
  // Code side, any language: does the component the example calls accept those arguments and values?
  if (platform.codeCheck) {
    const targets = Object.values(templates)
      .filter((t) => t.sourceExists && t.component && (t.root === t.component || t.rootCandidates?.includes(t.component)))
      .map((t) => ({ id: t.nodeId, file: sourcePath(repoDir, t.source), name: t.component }));
    const code = readCodeApi(platform, repoDir, targets);
    for (const [id, info] of Object.entries(code)) templates[id].code = info;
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
