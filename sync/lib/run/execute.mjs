// Run one Code Connect template in every Figma state and record what it did.
//
// The template is the JavaScript the CLI produces (`parseRawFile`, as `figma connect parse`),
// run under the runtime contract the CLI's own tests use: `require('figma')` is the only module,
// and the last `export default` becomes `return` inside a function. It runs in a separate V8
// context (node:vm) with a time limit; the `figma` it sees is the mock in figma-mock.mjs.
import vm from "node:vm";
import { REACT_HELPER_BINDINGS, reactHelpersSource } from "./cli.mjs";
import { makeFigma, MockUnsupported } from "./figma-mock.mjs";
import { readOutput, renderSections } from "./read-output.mjs";
import { enumerateStates, figmaDimensions, STATE_LIMIT } from "./states.mjs";

const TIMEOUT_MS = 1000;
const MAX_ROUNDS = 3;

/** The runnable body, as in the CLI's e2e test of the runtime contract. */
export function runnableSource(template) {
  const i = template.lastIndexOf("export default");
  const body = i === -1 ? template : template.slice(0, i) + "return" + template.slice(i + "export default".length);
  return `(function (require) {\n${body}\n})(__fccRequire)`;
}

/** Compile once; returns run(figmaModule, batch) → the exported value. */
export function compileTemplate(template, filename) {
  const script = new vm.Script(runnableSource(template), { filename });
  const context = vm.createContext({ console: { log() {}, warn() {}, error() {} } });
  // The CLI's React helpers, defined in the template's own context: they call `figma.tsx`.
  const names = Object.values(REACT_HELPER_BINDINGS);
  const helpers = vm.runInContext(`${reactHelpersSource}\n;({ ${names.join(", ")} })`, context);
  const react = Object.fromEntries(Object.entries(REACT_HELPER_BINDINGS).map(([k, fn]) => [k, helpers[fn]]));
  return {
    react,
    run(figma, batch) {
      context.figma = figma;
      context.__fccRequire = (m) => {
        if (m === "figma") return figma;
        throw new Error(`require('${m}') はテンプレートでは使えない`);
      };
      if (batch !== undefined) context.__FIGMA_BATCH = batch;
      return script.runInContext(context, { timeout: TIMEOUT_MS });
    },
  };
}

function errorText(e) {
  const msg = e?.message ?? String(e);
  return `${e?.name && e.name !== "Error" ? `${e.name}: ` : ""}${msg}`.split("\n")[0].slice(0, 300);
}

/**
 * Run in every state. fig: the snapshot entry ({ name, props, layers?, variants? }); defs = fig.props.
 * context: { components (the snapshot's, for nested instances), connected (component ids with a
 * template on this platform, for findConnectedInstances) }.
 * Returns { dims, mode, total, runs: [{ state, error?, reads, nestedReads, lookups, warnings, exported, text, call }] }.
 */
export function executeTemplate({ template, file, fig, language, limit = STATE_LIMIT, context = {} }) {
  const defs = fig?.props ?? {};
  let compiled;
  try {
    compiled = compileTemplate(template, file);
  } catch (e) {
    // JavaScript that does not compile (the CLI's TypeScript transpile accepts more than V8 does):
    // this component cannot be checked (template_error); the other components still are.
    return { dims: [], mode: "all", total: 0, compileError: true, runs: [{ state: {}, error: `テンプレートを JavaScript として読めない（${errorText(e)}）`, reads: [], nestedReads: [], lookups: [], warnings: [] }] };
  }
  const base = figmaDimensions(defs);
  let nestedDims = [];
  let result;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const dims = [...base, ...nestedDims];
    const { states, mode, total } = enumerateStates(dims, limit);
    const runs = states.map((state) => runOne(compiled, { fig, defs, state, language, context }));
    result = { dims, mode, total, runs };
    // Nested layers whose properties the template read: give them their own dimensions too.
    const known = new Set(dims.map((d) => d.key));
    const found = new Map();
    for (const r of runs)
      for (const n of r.nestedReads) {
        const key = n.method === "findText" ? `${n.path}::textContent` : `${n.path}::${n.prop}`;
        if (known.has(key) || found.has(key) || n.error) continue;
        if (n.method === "getEnum" && n.keys?.length > 1) found.set(key, { key, nested: true, prop: `${n.path}::${n.prop}`, values: n.keys });
        else if (n.method === "getBoolean") found.set(key, { key, nested: true, prop: `${n.path}::${n.prop}`, values: [true, false] });
      }
    if (!found.size) break;
    nestedDims = [...nestedDims, ...found.values()];
  }
  return result;
}

function runOne(compiled, { fig, defs, state, language, context }) {
  const selectedState = {};
  const nested = {};
  for (const [k, v] of Object.entries(state)) (k.includes("::") ? nested : selectedState)[k] = v;
  const mock = makeFigma({ name: fig?.name ?? "?", defs, state: selectedState, nested, language, helpers: { react: compiled.react }, fig, components: context.components, connected: context.connected });
  const run = { state, reads: mock.reads, nestedReads: mock.nestedReads, lookups: mock.lookups, warnings: mock.warnings };
  let exported;
  try {
    exported = compiled.run(mock.figma);
  } catch (e) {
    run.error = errorText(e);
    run.unsupported = e instanceof MockUnsupported;
    return run;
  }
  const example = exported?.type === "SECTIONS" ? exported : exported?.example;
  run.exported = exported && exported.type !== "SECTIONS" ? { id: exported.id, imports: exported.imports, metadata: plain(exported.metadata) } : {};
  if (!example || !Array.isArray(example.sections)) {
    run.error = "export default に example（figma.code の結果）が無い";
    return run;
  }
  run.errorSections = example.sections.filter((s) => s.type === "ERROR").map((s) => s.message);
  // What the template produced, for "does this Figma property change the output?": the code, which
  // nested instance / slot each placeholder stands for, the imports and the metadata.
  run.signature = JSON.stringify({
    sections: example.sections.map((s) => (s.type === "CODE" ? s.code : s.type === "INSTANCE" ? { instance: s.symbolId } : s.type === "SLOT" ? { slot: s.propertyName } : { error: s.message })),
    imports: run.exported.imports,
    metadata: run.exported.metadata,
  });
  run.text = renderSections(example.sections, language);
  run.call = readOutput(run.text, language);
  return run;
}

function plain(v) {
  try {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  } catch {
    return undefined;
  }
}
