// The imports a template exports (`imports: ['import { Tag } from "primitives"']`) must name
// something that exists, or the code a developer copies from Dev Mode does not compile.
//
//   React / React Native: each import declaration is read with TypeScript's parser; the module is
//     resolved the way the repository's own code would resolve it (the package's own name →
//     package.json types/main, figma.config.json importPaths, then TypeScript's module resolution
//     with the repository's tsconfig, `paths` included), and each imported name must be an export
//     of that module (TypeScript's checker, so `export * from` and re-exports count).
//   SwiftUI: `import PulseDS` must name the module of the symbol graph, a product or target of
//     Package.swift, or an Apple framework.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const importsOf = (t) => [...new Set(t.run.runs.filter((r) => !r.error).flatMap((r) => r.exported?.imports ?? []))].filter((x) => typeof x === "string");

function compilerOptions(repoDir) {
  const configFile = ts.findConfigFile(repoDir, ts.sys.fileExists, "tsconfig.json");
  let options = { jsx: ts.JsxEmit.ReactJSX, skipLibCheck: true, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, allowImportingTsExtensions: true, noEmit: true };
  if (configFile) {
    const read = ts.readConfigFile(configFile, ts.sys.readFile);
    options = { ...ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configFile)).options, noEmit: true, skipLibCheck: true };
  }
  return options;
}

const EXT = ["", ".ts", ".tsx", ".d.ts", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.d.ts", "/index.js"];
const existing = (file) => EXT.map((e) => file + e).find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ?? null;

function globToRegExp(glob) {
  return new RegExp(`^${glob.split("**").map((p) => p.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*")}$`);
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

/** Files that make up `specifier` for code in `repoDir`, or null when it cannot be resolved. */
export function resolveModule(repoDir, specifier, options = compilerOptions(repoDir)) {
  // 1. The package's own name (React Native imports from "mnoritake-ds-react-native")
  const pkgFile = path.join(repoDir, "package.json");
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, "utf8")) : {};
  if (pkg.name && (specifier === pkg.name || specifier.startsWith(`${pkg.name}/`))) {
    const sub = specifier.slice(pkg.name.length + 1);
    const entry = sub ? existing(path.join(repoDir, sub)) : existing(path.join(repoDir, pkg.types ?? pkg.typings ?? pkg.main ?? "index"));
    return entry ? [entry] : null;
  }
  // 2. figma.config.json importPaths: { "src/ui/primitives/**": "primitives" } (files under the glob are imported from there)
  const cfgFile = path.join(repoDir, "figma.config.json");
  const importPaths = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, "utf8")).codeConnect?.importPaths ?? {} : {};
  const globs = Object.entries(importPaths).filter(([, spec]) => spec === specifier).map(([g]) => globToRegExp(g));
  if (globs.length) {
    const files = walk(repoDir).filter((f) => globs.some((g) => g.test(f)) && /\.(tsx?|jsx?)$/.test(f)).map((f) => path.join(repoDir, f));
    if (files.length) return files;
  }
  // 3. TypeScript's own resolution, from the repository root (tsconfig paths, node_modules)
  const r = ts.resolveModuleName(specifier, path.join(repoDir, "__ds_sync_imports__.tsx"), options, ts.sys);
  return r.resolvedModule?.resolvedFileName ? [r.resolvedModule.resolvedFileName] : null;
}

/** { statement, module, names: ["Tag", "default"] } per import declaration of one import string. */
export function parseImports(text) {
  const sf = ts.createSourceFile("imports.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const names = [];
    const c = st.importClause;
    if (c?.name) names.push("default");
    if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) names.push((e.propertyName ?? e.name).text);
    out.push({ statement: st.getText(sf).trim(), module: st.moduleSpecifier.text, names });
  }
  return out;
}

/** "react" / "@scope/pkg" from "react/jsx-runtime" / "@scope/pkg/sub". */
const packageOf = (spec) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");

export function checkTypeScriptImports(repoDir, templates) {
  const options = compilerOptions(repoDir);
  const pkgFile = path.join(repoDir, "package.json");
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, "utf8")) : {};
  // Packages the repository depends on: when one of them does not resolve, it is not installed
  // (only noted). Anything else that does not resolve is a module that is not there (a typo).
  const dependencies = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }));
  const decls = new Map(); // nodeId → declarations
  const modules = new Map(); // specifier → files | null
  for (const t of templates) {
    const list = importsOf(t).flatMap(parseImports);
    decls.set(t.nodeId, list);
    for (const d of list) if (!modules.has(d.module)) modules.set(d.module, resolveModule(repoDir, d.module, options));
  }
  const files = [...new Set([...modules.values()].flat().filter(Boolean))];
  const program = files.length ? ts.createProgram(files, options) : null;
  const checker = program?.getTypeChecker();
  const exportsOf = new Map();
  const exportNames = (specifier) => {
    if (exportsOf.has(specifier)) return exportsOf.get(specifier);
    let names = new Set();
    for (const f of modules.get(specifier) ?? []) {
      const sf = program.getSourceFile(f);
      const sym = sf && checker.getSymbolAtLocation(sf);
      if (sym) for (const e of checker.getExportsOfModule(sym)) names.add(e.name);
      else if (sf && /\.(js|jsx)$/.test(f)) names = null; // plain JavaScript without types: cannot tell
      if (names === null) break;
    }
    exportsOf.set(specifier, names);
    return names;
  };
  const out = {};
  for (const t of templates) {
    const problems = [];
    const unresolved = [];
    for (const d of decls.get(t.nodeId)) {
      if (!modules.get(d.module)) {
        const bare = !d.module.startsWith(".") && !d.module.startsWith("/");
        if (bare && dependencies.has(packageOf(d.module)) && !fs.existsSync(path.join(repoDir, "node_modules", packageOf(d.module)))) unresolved.push(d.module);
        else problems.push({ statement: d.statement, module: d.module });
        continue;
      }
      const names = exportNames(d.module);
      if (!names) continue;
      for (const n of d.names) if (!names.has(n)) problems.push({ statement: d.statement, module: d.module, name: n });
    }
    if (problems.length || unresolved.length) out[t.nodeId] = { problems, unresolved: [...new Set(unresolved)] };
  }
  return out;
}

// Modules every Apple platform has; a template may import them besides the package's own module.
const APPLE = new Set(["SwiftUI", "Foundation", "UIKit", "AppKit", "Combine", "CoreGraphics", "CoreText", "CoreImage", "Observation", "Charts", "MapKit", "PhotosUI", "AVKit", "WebKit", "Swift"]);

/** The modules a Swift template may import: the symbol graph's module, Package.swift's products and targets, Apple's frameworks. */
export function swiftModules(repoDir, platform) {
  const names = new Set(APPLE);
  const graph = platform.symbolGraph ? path.join(repoDir, platform.symbolGraph) : null;
  if (graph && fs.existsSync(graph)) {
    const m = JSON.parse(fs.readFileSync(graph, "utf8")).module?.name;
    if (m) names.add(m);
  }
  const manifest = path.join(repoDir, "Package.swift");
  if (fs.existsSync(manifest)) for (const m of fs.readFileSync(manifest, "utf8").matchAll(/\.(?:library|target|executableTarget)\(\s*name:\s*"([^"]+)"/g)) names.add(m[1]);
  return names;
}

export function checkSwiftImports(repoDir, templates, platform) {
  const known = swiftModules(repoDir, platform);
  const out = {};
  for (const t of templates) {
    const problems = [];
    for (const line of importsOf(t)) {
      const m = /^\s*(?:@\w+\s+)*import\s+(?:(?:struct|class|enum|protocol|typealias|func|let|var)\s+)?([A-Za-z_]\w*)/.exec(line);
      if (!m) problems.push({ statement: line, module: line });
      else if (!known.has(m[1])) problems.push({ statement: line.trim(), module: m[1] });
    }
    if (problems.length) out[t.nodeId] = { problems, unresolved: [] };
  }
  return out;
}
