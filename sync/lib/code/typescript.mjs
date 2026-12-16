// Code reader for React and React Native: the props a component really accepts, read with the
// TypeScript checker (the same compiler API that tsserver uses in the editor).
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

function loadProgram(repoDir, files) {
  const configFile = ts.findConfigFile(repoDir, ts.sys.fileExists, "tsconfig.json");
  let options = { jsx: ts.JsxEmit.ReactJSX, strict: true, skipLibCheck: true, esModuleInterop: true, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 };
  if (configFile) {
    const read = ts.readConfigFile(configFile, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configFile));
    options = { ...parsed.options, noEmit: true, skipLibCheck: true };
  }
  return ts.createProgram(files, options);
}

// Props React supplies itself; a template never writes them.
const NOT_PASSED = new Set(["key", "ref"]);

/** A prop whose every (non-nullish) member is callable: a callback such as onPress. */
function isFunctionType(type) {
  const parts = (type.isUnion() ? type.types : [type]).filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)));
  return parts.length > 0 && parts.every((t) => t.getCallSignatures().length > 0);
}

const NULLISH = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void | ts.TypeFlags.Never;
const onlyNullish = (type) => (type.isUnion() ? type.types : [type]).every((t) => t.flags & NULLISH);

/** Declared in the repository (not inherited from a package in node_modules, e.g. HTML attributes). */
const declaredInRepo = (symbol) =>
  (symbol.declarations ?? []).some((d) => !d.getSourceFile().fileName.split(/[\\/]/).includes("node_modules"));

function literalValues(checker, type) {
  const parts = type.isUnion() ? type.types : [type];
  const values = new Set();
  let open = false; // a plain `string` or other non-literal member: any value is accepted
  for (const t of parts) {
    if (t.flags & ts.TypeFlags.StringLiteral) values.add(t.value);
    else if (t.flags & ts.TypeFlags.BooleanLiteral) values.add(checker.typeToString(t) === "true");
    else if (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
    else open = true;
  }
  return open || !values.size ? null : values;
}

/**
 * For each { id, file, name }, return { status, props, signatures } where props maps a prop name
 * to its literal values (Set) or null when any value is allowed, and signatures lists, per member
 * of a union props type, the props it takes, the ones that are not optional and the ones the
 * component declares itself (`own`). info maps a prop to { own, function }: declared in the
 * repository (not node_modules), and typed as a function (a callback). status is "ok", "missing" (the
 * file is not there), "no-export", or "unresolved" (the types depend on packages that are not
 * installed, so the result would be guesswork and is skipped).
 */
export function readTypeScript(repoDir, targets) {
  const out = {};
  const existing = targets.filter((t) => t.file && fs.existsSync(t.file));
  for (const t of targets) if (!t.file || !fs.existsSync(t.file)) out[t.id] = { status: "missing" };
  if (!existing.length) return out;
  const program = loadProgram(repoDir, [...new Set(existing.map((t) => t.file))]);
  const checker = program.getTypeChecker();
  for (const t of existing) {
    const sf = program.getSourceFile(t.file);
    const unresolved = program
      .getSemanticDiagnostics(sf)
      .concat(program.getSyntacticDiagnostics(sf))
      .some((d) => d.code === 2307 || d.code === 2792); // cannot find module
    if (unresolved) {
      out[t.id] = { status: "unresolved", reason: "依存が入っていない" };
      continue;
    }
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    const exp = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find((s) => s.name === t.name);
    if (!exp) {
      out[t.id] = { status: "no-export" };
      continue;
    }
    const type = checker.getTypeOfSymbolAtLocation(exp, sf);
    const sig = checker.getSignaturesOfType(type, ts.SignatureKind.Call)[0];
    if (!sig) {
      out[t.id] = { status: "not-component" };
      continue;
    }
    const param = sig.getParameters()[0];
    if (!param) {
      out[t.id] = { status: "ok", props: {}, indexed: false }; // takes no props at all
      continue;
    }
    const propsType = checker.getTypeOfSymbolAtLocation(param, sf);
    // Union props (e.g. anchor-or-button): a prop accepted by any member is accepted.
    const members = propsType.isUnion() ? propsType.types : [propsType];
    const props = {};
    const info = {};
    let indexed = false;
    // One signature per union member: which props it takes and which of them can't be left out.
    const signatures = [];
    for (const m of members) {
      const memberIndexed = checker.getIndexInfosOfType(m).some((i) => i.keyType.flags & ts.TypeFlags.String);
      if (memberIndexed) indexed = true;
      const memberProps = checker.getPropertiesOfType(checker.getApparentType(m));
      signatures.push({
        params: memberProps.map((p) => p.name),
        required: memberProps.filter((p) => !(p.flags & ts.SymbolFlags.Optional) && !NOT_PASSED.has(p.name)).map((p) => p.name),
        // `src?: undefined` in one member of a union only says "not in this member": nothing to pass
        own: memberProps.filter((p) => !NOT_PASSED.has(p.name) && declaredInRepo(p) && !onlyNullish(checker.getTypeOfSymbolAtLocation(p, sf))).map((p) => p.name),
        indexed: memberIndexed,
      });
      for (const p of memberProps) {
        const propType = checker.getTypeOfSymbolAtLocation(p, sf);
        const fn = isFunctionType(propType);
        const own = declaredInRepo(p);
        info[p.name] = info[p.name] ? { own: info[p.name].own || own, function: info[p.name].function && fn } : { own, function: fn };
        const values = literalValues(checker, propType);
        const prev = props[p.name];
        if (prev === undefined) props[p.name] = values;
        else if (prev && values) props[p.name] = new Set([...prev, ...values]);
        else props[p.name] = null;
      }
    }
    out[t.id] = { status: "ok", props, indexed, signatures, info };
  }
  return out;
}
