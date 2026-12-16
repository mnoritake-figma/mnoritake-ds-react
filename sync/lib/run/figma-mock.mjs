// A stand-in for the `figma` module that Code Connect templates `require`, for one Figma state.
//
// Follows the public contract of the template API: the types the CLI ships
// (@figma/code-connect/figma-types.d.ts) and the Template API reference on developers.figma.com.
// Where Figma's own runtime is not public, the choice made here is marked "推定" and listed in
// sync/README.md. Anything a template calls that is not implemented throws, so the template is
// reported as not runnable instead of passing by accident.
//
// Every read of a property of the selected instance is logged (method, property, the value it
// had, the keys of the mapping), so "which Figma properties does the template use" is what the
// template did, not what a parser thinks it does.

const SECTION_TYPES = new Set(["CODE", "INSTANCE", "SLOT", "ERROR"]);
const METHOD_TYPE = {
  getString: "TEXT",
  getBoolean: "BOOLEAN",
  getEnum: "VARIANT",
  getInstanceSwap: "INSTANCE_SWAP",
  getSlot: "SLOT",
  getPropertyValue: null,
  properties: null,
};
const has = (o, k) => o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

export class MockUnsupported extends Error {
  constructor(what) {
    super(`ds-sync のモックが未対応の API: ${what}`);
    this.name = "MockUnsupported";
  }
}

/** ErrorHandle: what the API hands back instead of a value (PROPERTY_NOT_FOUND など). */
function errorHandle(code, message) {
  const section = { type: "ERROR", message: `${code}: ${message}` };
  return {
    type: "ERROR",
    code,
    message: section.message,
    __render__: () => [section],
    executeTemplate: () => ({ example: [section], metadata: { __props: {} } }),
  };
}

/**
 * The tagged template (figma.code / tsx / swift …). Returns { type: "SECTIONS", sections, language }
 * as typed in figma-types.d.ts. How each interpolated value becomes sections (推定):
 *   string / number / true    → CODE with String(value)
 *   undefined / null / false   → nothing (the docs write `${showIcon ? iconSnippet : null}`;
 *                                 false is assumed to behave the same, and is noted when it happens)
 *   a result of a tag          → its sections, spliced in
 *   an array                   → each element, flattened (arrays of sections from executeTemplate())
 *   a section or handle         → that section (INSTANCE / SLOT / ERROR)
 *   any other object           → CODE "[object Object]" and a warning (Figma would print that too)
 */
function makeTag(language, warn) {
  return (strings, ...values) => {
    const sections = [];
    const code = (s) => {
      if (!s) return;
      const last = sections[sections.length - 1];
      if (last?.type === "CODE") last.code += s;
      else sections.push({ type: "CODE", code: s });
    };
    const add = (v) => {
      if (v === undefined || v === null) return;
      if (v === false) return warn("false をそのまま埋め込んでいる（何も出さないものとして扱った。Figma 側の表示は推定）");
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return code(String(v));
      if (Array.isArray(v)) return v.forEach(add);
      if (v.type === "SECTIONS" && Array.isArray(v.sections)) return v.sections.forEach(add);
      if (v.type === "ERROR") return sections.push({ type: "ERROR", message: v.message });
      if (v.type === "CODE" && typeof v.code === "string") return code(v.code);
      if (SECTION_TYPES.has(v.type)) return sections.push({ ...v });
      if (v.type === "TEXT" && typeof v.textContent === "string") return code(v.textContent);
      warn(`オブジェクトをそのまま埋め込んでいる（${JSON.stringify(v).slice(0, 80)}）`);
      code(String(v));
    };
    strings.forEach((s, i) => {
      code(s);
      if (i < values.length) add(values[i]);
    });
    return { type: "SECTIONS", sections, language };
  };
}

/**
 * Build `figma` for one run.
 *   defs:    the selected component's property definitions from figma-snapshot.json
 *   state:   { [property]: value } for the selected instance
 *   nested:  { [key]: value } for properties of nested layers (key = `${path}::${property}`)
 *   helpers: the CLI's React helpers, bound inside the template's context
 */
export function makeFigma({ name, defs, state, nested = {}, language, helpers, batch }) {
  const reads = []; // reads of the selected instance's properties
  const nestedReads = []; // reads on nested layers (other components; they have their own template)
  const warnings = [];
  const warn = (w) => warnings.includes(w) || warnings.push(w);
  let guid = 0;

  const tag = makeTag(language, warn);

  /** A representative connected instance (instance swap, nested layer, slot content). */
  function instance(path, layerName) {
    return handle({ path, layerName, selected: false });
  }

  function slotResult(path, propName, value) {
    // Template API: an array holding the slot section (rendered as a clickable label), with
    // connectedInstances = the connected instances placed directly in it. 推定: an empty slot is the
    // same array with no connectedInstances (the docs do not say).
    const result = [{ type: "SLOT", guid: `slot-${++guid}`, propertyName: propName }];
    const inside = value === "<SLOT:empty>" ? [] : [instance(`${path}/slot:${propName}`, propName)];
    Object.defineProperty(result, "connectedInstances", { value: inside, enumerable: false });
    return result;
  }

  function handle({ path, layerName, selected }) {
    const self = {};
    const read = (method, prop, extra = {}) => {
      const entry = { method, prop, ...extra };
      (selected ? reads : nestedReads).push(selected ? entry : { path, ...entry });
      return entry;
    };
    /** The selected instance's value of `prop`, or an ErrorHandle when it is not a property of that type. */
    const value = (method, prop) => {
      if (!selected) return { ok: true };
      const def = defs[prop];
      if (!def) return { ok: false, error: errorHandle("PROPERTY_NOT_FOUND", `${name} に ${prop} が無い`) };
      const want = METHOD_TYPE[method];
      if (want && def.type !== want) return { ok: false, error: errorHandle("PROPERTY_TYPE_MISMATCH", `${prop} は ${def.type}（${method} で読んだ）`) };
      return { ok: true, def, value: state[prop] };
    };
    const nestedValue = (prop, fallback) => {
      const key = `${path}::${prop}`;
      return has(nested, key) ? nested[key] : fallback;
    };

    Object.assign(self, {
      type: "INSTANCE",
      name: selected ? name : layerName,
      symbolId: selected ? "selected" : `nested-${path}`,
      path: path ? path.split("/") : [],
      children: [],
      getString(prop) {
        const v = value("getString", prop);
        read("getString", prop, { value: v.ok ? v.value : undefined, error: v.error?.code });
        if (!v.ok) return v.error;
        return selected ? v.value : nestedValue(prop, "Text");
      },
      getBoolean(prop, map) {
        const v = value("getBoolean", prop);
        const current = selected ? v.value : nestedValue(prop, true);
        const key = String(current);
        read("getBoolean", prop, { value: v.ok ? current : undefined, mapped: map !== undefined, keys: map ? Object.keys(map) : undefined, hit: map ? has(map, key) : undefined, error: v.error?.code });
        if (!v.ok) return v.error;
        if (map === undefined) return current;
        return has(map, key) ? map[key] : undefined;
      },
      getEnum(prop, map) {
        const v = value("getEnum", prop);
        const keys = map && typeof map === "object" ? Object.keys(map) : [];
        const current = selected ? v.value : nestedValue(prop, keys[0]);
        read("getEnum", prop, { value: v.ok ? current : undefined, keys, hit: has(map, current), error: v.error?.code });
        if (!v.ok) return v.error;
        return has(map, current) ? map[current] : undefined;
      },
      getInstanceSwap(prop) {
        const v = value("getInstanceSwap", prop);
        read("getInstanceSwap", prop, { error: v.error?.code });
        if (!v.ok) return v.error;
        return instance(`${path}/swap:${prop}`, prop);
      },
      getSlot(prop) {
        const v = value("getSlot", prop);
        read("getSlot", prop, { value: v.ok ? v.value : undefined, error: v.error?.code });
        // Template API: "undefined if the slot property is not found or has no valid reference"
        if (!v.ok) return undefined;
        return slotResult(path, prop, selected ? v.value : "<SLOT:content>");
      },
      getPropertyValue(prop) {
        const v = value("getPropertyValue", prop);
        read("getPropertyValue", prop, { value: v.ok ? v.value : undefined, error: v.error?.code });
        if (!v.ok) return v.error;
        if (!selected) return nestedValue(prop, "Text");
        if (v.def.type === "INSTANCE_SWAP" || v.def.type === "SLOT") throw new MockUnsupported(`getPropertyValue("${prop}")（${v.def.type}）`);
        return v.value;
      },
      hasCodeConnect: () => true,
      codeConnectId: () => (selected ? null : `nested-${path}`),
      findInstance(layer) {
        return instance(`${path}/find:${layer}`, layer);
      },
      findConnectedInstance(id) {
        return instance(`${path}/connected:${id}`, id);
      },
      findText(layer) {
        const key = `${path}/text:${layer}`;
        nestedReads.push({ path: key, method: "findText", prop: layer });
        const text = has(nested, `${key}::textContent`) ? nested[`${key}::textContent`] : "Text";
        return { type: "TEXT", name: layer, textContent: text, __render__: () => text };
      },
      // 推定: ds-sync has no layer tree of the component, so selector-based lookups find nothing.
      findConnectedInstances() {
        warn("findConnectedInstances: 子レイヤーの中身は分からないので、見つからないものとして実行した");
        return [];
      },
      findLayers() {
        warn("findLayers: 子レイヤーの中身は分からないので、見つからないものとして実行した");
        return [];
      },
      executeTemplate() {
        if (selected) throw new MockUnsupported("selectedInstance.executeTemplate()");
        const section = { type: "INSTANCE", guid: `nested-${++guid}`, symbolId: `nested-${path}` };
        return { example: [section], metadata: { nestable: true, props: {}, __props: {} } };
      },
      __render__() {
        return self.executeTemplate().example;
      },
    });

    // `instance.properties["Size"]`: a read too.
    self.properties = new Proxy(
      {},
      {
        get(_, prop) {
          if (typeof prop !== "string") return undefined;
          if (!selected) return { value: nestedValue(prop, "Text") };
          const v = value("properties", prop);
          read("properties", prop, { value: v.ok ? v.value : undefined, error: v.error?.code });
          return v.ok ? { value: v.value } : undefined;
        },
      },
    );

    // Legacy API (figma.properties / __properties__), same reads.
    self.__properties__ = {
      string: (p) => self.getString(p),
      boolean: (p, map) => self.getBoolean(p, map),
      enum: (p, map) => self.getEnum(p, map),
      slot: (p) => self.getSlot(p),
      __instance__: (p) => self.getInstanceSwap(p),
      instance: (p) => {
        const node = self.getInstanceSwap(p);
        return node?.type === "INSTANCE" ? node.executeTemplate().example : node;
      },
      // 推定: the named child layers exist and are connected instances, one per name.
      children: (layers) => {
        if (!Array.isArray(layers)) throw new MockUnsupported("figma.properties.children の引数が配列でない");
        return layers.flatMap((l) => instance(`${path}/child:${l}`, l).executeTemplate().example);
      },
    };

    return new Proxy(self, {
      get(target, prop) {
        if (prop in target || typeof prop !== "string") return target[prop];
        warn(`InstanceHandle.${prop} はモックに無い`);
        return undefined;
      },
    });
  }

  const selected = handle({ path: "", layerName: name, selected: true });
  const unsupported = (what) => () => {
    throw new MockUnsupported(what);
  };
  const react = {};
  for (const [k, fn] of Object.entries(helpers?.react ?? {})) react[k] = fn;

  const figma = {
    selectedInstance: selected,
    currentLayer: selected,
    properties: selected.__properties__,
    code: tag,
    tsx: tag,
    html: tag,
    swift: tag,
    kotlin: tag,
    value: unsupported("figma.value"),
    batch,
    helpers: {
      react,
      swift: { renderChildren: unsupported("figma.helpers.swift.renderChildren") },
      kotlin: { renderChildren: unsupported("figma.helpers.kotlin.renderChildren") },
    },
  };
  return { figma, reads, nestedReads, warnings };
}
