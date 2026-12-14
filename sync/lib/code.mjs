// Code side of ds-sync for TypeScript platforms: read the props a component really accepts with
// the TypeScript checker, so a template that passes a renamed prop or an unknown value is caught
// even when Figma did not change at all.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/** Map a template's `source=` GitHub URL to a file in the repository checkout. */
export function sourcePath(repoDir, sourceUrl) {
  const m = /\/blob\/[^/]+\/(.+)$/.exec(sourceUrl ?? "");
  return m ? path.join(repoDir, m[1]) : null;
}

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
 * For each { id, file, exportName }, return { status, props } where props maps a prop name to
 * its literal values (Set) or null when any value is allowed. status is "ok", "missing" (the
 * file is not there), "no-export", or "unresolved" (the types depend on packages that are not
 * installed, so the result would be guesswork and is skipped).
 */
export function readComponentProps(repoDir, targets) {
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
      out[t.id] = { status: "unresolved" };
      continue;
    }
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    const exp = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find((s) => s.name === t.exportName);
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
    let indexed = false;
    for (const m of members) {
      if (checker.getIndexInfosOfType(m).some((i) => i.keyType.flags & ts.TypeFlags.String)) indexed = true;
      for (const p of checker.getPropertiesOfType(checker.getApparentType(m))) {
        const values = literalValues(checker, checker.getTypeOfSymbolAtLocation(p, sf));
        const prev = props[p.name];
        if (prev === undefined) props[p.name] = values;
        else if (prev && values) props[p.name] = new Set([...prev, ...values]);
        else props[p.name] = null;
      }
    }
    out[t.id] = { status: "ok", props, indexed };
  }
  return out;
}
