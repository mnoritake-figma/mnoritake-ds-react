// Code reader for SwiftUI: the public API of the module as the Swift compiler sees it, read from
// its symbol graph (`swift package dump-symbol-graph`, the same data Xcode's documentation and
// DocC use). Types are resolved by the compiler; this file only looks things up in the JSON.
//
// The symbol graph is built on macOS (SwiftUI only exists there) by the Swift repository's CI and
// committed as e.g. api/PulseDS.symbols.json, so this reader itself runs anywhere.
import fs from "node:fs";
import path from "node:path";

const TYPE_KINDS = new Set(["swift.struct", "swift.class", "swift.enum", "swift.actor"]);
const strip = (s) => s.replace(/`/g, "");

/** Argument labels of an initializer from its name: `init(_:label:scheme:)` → [null, "label", "scheme"]. */
function labelsOf(component) {
  const m = /^init\??\((.*)\)$/.exec(component);
  if (!m || !m[1]) return [];
  return m[1]
    .split(":")
    .slice(0, -1)
    .map((l) => (l === "_" ? null : strip(l)));
}

/**
 * The type a parameter (or a typealias) refers to, when it is exactly one declared type, possibly
 * optional: `scheme: SchemeValue`, `scheme: PulseTag.SchemeValue?` (the compiler writes a nested
 * type as one identifier per level, so the last one of a dotted chain is the type). Arrays,
 * closures, tuples and generic types are not a single choice of values, so they return null.
 */
function singleType(fragments, after) {
  let started = after === undefined;
  let shape = "";
  let id = null;
  for (const f of fragments ?? []) {
    if (!started) {
      if (f.kind === "text" && f.spelling.includes(after)) {
        started = true;
        shape += f.spelling.slice(f.spelling.indexOf(after) + after.length);
      }
      continue;
    }
    if (f.kind === "typeIdentifier") {
      id = f.preciseIdentifier ?? null;
      shape += "T";
    } else if (f.kind === "identifier" || f.kind === "externalParam" || f.kind === "internalParam") continue;
    else shape += f.spelling;
  }
  shape = shape.split("=")[0];
  return id && /^\s*T(?:\.T)*[?!]?\s*\)?\s*$/.test(shape) ? id : null;
}

export function loadSymbolGraph(file) {
  const graph = JSON.parse(fs.readFileSync(file, "utf8"));
  const byId = new Map();
  const byPath = new Map();
  for (const s of graph.symbols ?? []) {
    const p = (s.pathComponents ?? []).map(strip);
    const entry = { kind: s.kind?.identifier, path: p, symbol: s };
    byId.set(s.identifier?.precise, entry);
    const key = p.join(".");
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key).push(entry);
  }
  const children = (p, kind) =>
    graph.symbols
      .filter((s) => s.kind?.identifier === kind && s.pathComponents?.length === p.length + 1 && p.every((c, i) => strip(s.pathComponents[i]) === c))
      .map((s) => ({ path: s.pathComponents.map(strip), symbol: s }));
  return { module: graph.module?.name, byId, byPath, children };
}

/** Follow typealiases until a declared type; null when it leaves the module or is not a single type. */
function resolve(g, id, hops = 0) {
  const e = id && g.byId.get(id);
  if (!e || hops > 5) return null;
  if (e.kind === "swift.typealias") return resolve(g, singleType(e.symbol.declarationFragments, "="), hops + 1);
  return TYPE_KINDS.has(e.kind) ? e : null;
}

/**
 * Which parameters of an init have a default value, from the init's full declaration fragments
 * (`init(removable: Bool = true, label: String, …)`): each parameter starts at an externalParam
 * fragment, and a default shows as ` = …` text before the next one. Returns null when the
 * declaration is not in the symbol graph (an older one), so nothing is judged from a guess.
 */
function defaultsOf(fragments) {
  if (!fragments?.length) return null;
  const params = [];
  for (const f of fragments) {
    if (f.kind === "externalParam") params.push({ text: "" });
    else if (params.length) params[params.length - 1].text += f.spelling ?? "";
  }
  return params.map((p) => {
    // " = …" at bracket depth 0 of this parameter's own text
    let depth = 0;
    for (let i = 0; i < p.text.length; i++) {
      const c = p.text[i];
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
      else if (c === "=" && depth === 0 && p.text[i + 1] !== "=" && p.text[i - 1] !== "=" && p.text[i - 1] !== "!") return true;
    }
    return false;
  });
}

/** The parameter's type is a function type: `->` at the top level of the type after the colon. */
function isClosure(fragments) {
  const text = (fragments ?? []).map((f) => f.spelling ?? "").join("");
  const type = text.slice(text.indexOf(":") + 1).split("=")[0];
  return type.includes("->");
}

function enumCases(g, e) {
  if (e?.kind !== "swift.enum") return null;
  const cases = g.children(e.path, "swift.enum.case").map((c) => c.path.at(-1).replace(/\(.*$/, ""));
  return cases.length ? new Set(cases) : null;
}

/**
 * For each { id, file, name }, return { status, props } in the same shape as the TypeScript
 * reader: props maps an init argument label to the enum case names it accepts (Set), or null when
 * any value of its type is accepted. Labels from every public init of the type are merged.
 */
export function readSwiftSymbolGraph(repoDir, targets, platform) {
  const out = {};
  const file = path.join(repoDir, platform.symbolGraph ?? "api/symbols.json");
  for (const t of targets) if (!t.file || !fs.existsSync(t.file)) out[t.id] = { status: "missing" };
  const rest = targets.filter((t) => !out[t.id]);
  if (!rest.length) return out;
  if (!fs.existsSync(file)) {
    for (const t of rest) out[t.id] = { status: "unresolved", reason: `symbol graph（${platform.symbolGraph}）がまだ無い` };
    return out;
  }
  const g = loadSymbolGraph(file);
  for (const t of rest) {
    const declared = (g.byPath.get(t.name) ?? []).find((e) => TYPE_KINDS.has(e.kind) || e.kind === "swift.typealias");
    const type = declared && (declared.kind === "swift.typealias" ? resolve(g, declared.symbol.identifier.precise) : declared);
    if (!type) {
      out[t.id] = { status: "no-export" };
      continue;
    }
    const props = {};
    const info = {};
    // One signature per public init: the labels it takes and the ones without a default value.
    // Unlabelled parameters without a default are counted, since a template passes them by position.
    let signatures = [];
    for (const init of g.children(type.path, "swift.init")) {
      const labels = labelsOf(init.path.at(-1));
      const params = init.symbol.functionSignature?.parameters ?? [];
      const defaults = defaultsOf(init.symbol.declarationFragments);
      if (!defaults || defaults.length !== labels.length) signatures = null;
      else if (signatures) {
        signatures.push({
          params: labels.filter(Boolean),
          required: labels.filter((l, i) => l && !defaults[i]),
          requiredPositional: labels.filter((l, i) => !l && !defaults[i]).length,
          own: labels.filter(Boolean),
        });
      }
      labels.forEach((label, i) => {
        if (!label) return; // unlabelled argument: nothing for a template to name
        // A closure (`action: @escaping () -> Void`, `(() -> Void)?`) is a callback.
        const fn = isClosure(params[i]?.declarationFragments);
        info[label] = info[label] ? { own: true, function: info[label].function && fn } : { own: true, function: fn };
        const values = enumCases(g, resolve(g, singleType(params[i]?.declarationFragments, ":")));
        if (!(label in props)) props[label] = values;
        else if (props[label] && values) props[label] = new Set([...props[label], ...values]);
        else props[label] = null;
      });
    }
    out[t.id] = { status: "ok", props, info, indexed: false, ...(signatures ? { signatures } : {}) };
  }
  return out;
}
