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
//
// Layers looked up by name (findInstance, findText, findConnectedInstances, findLayers,
// figma.properties.children) come from the layers the snapshot recorded for the component, in the
// variant of the state being run (figma.mjs layersOf). A nested instance found that way knows its
// component, so the properties a template reads on it are checked against that component's own
// definitions in the snapshot. Each lookup is logged (found or not). A snapshot without layers
// (older format, or captures) keeps the old assumptions: named layers exist, selector lookups find
// nothing.
import { variantKey } from "../figma.mjs";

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
const short = (s) => (String(s).length > 40 ? `${String(s).slice(0, 40)}…` : String(s));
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
export function makeFigma({ name, defs, state, nested = {}, language, helpers, batch, fig, components = {}, connected }) {
  const reads = []; // reads of the selected instance's properties
  const nestedReads = []; // reads on nested layers (other components; they have their own template)
  const lookups = []; // layers looked up by name: { path, method, layer, found, judged }
  const warnings = [];
  const warn = (w) => warnings.includes(w) || warnings.push(w);
  let guid = 0;

  const tag = makeTag(language, warn);

  /**
   * A nested instance (instance swap, nested layer, slot content). `layer` is the recorded layer
   * it was found as ({ component, componentName }), when it was found in the snapshot's layers;
   * otherwise it is a representative instance whose component is not known.
   */
  function instance(path, layerName, layer) {
    return handle({ path, layerName, selected: false, layer });
  }

  // The variant of the selected instance in this state, from its VARIANT properties.
  const variantProps = Object.fromEntries(Object.entries(defs).filter(([, d]) => d.type === "VARIANT").map(([p]) => [p, state[p]]));
  const currentVariant = variantKey(variantProps);

  /**
   * The layers a lookup on this handle searches, or null when the snapshot has none (older
   * format, or a representative instance whose component is not known). judged: a layer that is
   * not there really is missing (the selected instance's variant exists in Figma, or a nested
   * instance's layer is in none of its component's variants, and the component has no slot).
   */
  function scopeOf(comp, selected) {
    if (!comp?.layers) return null;
    let variant = null;
    // A component with a SLOT property: a layer that is not there may be content the designer puts
    // in the slot (Menu → Menu Header), so a lookup that finds nothing is not judged.
    let judged = !Object.values(comp.props ?? {}).some((d) => d.type === "SLOT");
    if (selected && comp.variants) {
      if (comp.variants.includes(currentVariant)) variant = currentVariant;
      else judged = false; // a combination of values that is not a variant in Figma
    }
    return { list: comp.layers.filter((l) => !l.variants || variant === null || l.variants.includes(variant)), judged };
  }

  /** The recorded layers inside nested instances too (traverseInstances), a few levels deep. */
  function deepLayers(list, depth = 0) {
    if (depth > 4) return [];
    return list.flatMap((l) => {
      const inner = l.type === "INSTANCE" ? components[l.component]?.layers?.filter((x) => !x.slot) : null;
      return inner ? [...inner, ...deepLayers(inner, depth + 1)] : [];
    });
  }

  /** A layer only in a slot's default content: found (推定), but not judged and noted. */
  function inSlot(sc, type, layerName) {
    const hit = sc.list.find((l) => l.slot && l.type === type && l.name === layerName);
    if (hit) warn(`${short(layerName)}: slot（${hit.slot}）の既定の中身にしか無いレイヤーを、見つかるものとして実行した`);
    return hit ?? null;
  }

  const expand = (l) => Array.from({ length: l.count ?? 1 }, (_, i) => ({ l, i }));
  const wildcard = (pattern) => new RegExp(`^${pattern.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

  function slotResult(path, propName, value) {
    // Template API: an array holding the slot section (rendered as a clickable label), with
    // connectedInstances = the connected instances placed directly in it. 推定: an empty slot is the
    // same array with no connectedInstances (the docs do not say).
    const result = [{ type: "SLOT", guid: `slot-${++guid}`, propertyName: propName }];
    const inside = value === "<SLOT:empty>" ? [] : [instance(`${path}/slot:${propName}`, propName)];
    Object.defineProperty(result, "connectedInstances", { value: inside, enumerable: false });
    return result;
  }

  function handle({ path, layerName, selected, layer }) {
    const self = {};
    // The component of this handle in the snapshot: the selected one, or the component a nested
    // layer was recorded with. Its property definitions check what the template reads on it.
    const comp = selected ? fig : layer?.component ? components[layer.component] : undefined;
    const ownDefs = selected ? defs : comp?.props;
    const where = selected ? {} : { layer: layerName, component: layer?.component ?? null, componentName: comp?.name ?? layer?.componentName ?? null };
    const read = (method, prop, extra = {}) => {
      const entry = { method, prop, ...extra };
      (selected ? reads : nestedReads).push(selected ? entry : { path, ...where, ...entry, known: !!ownDefs });
      return entry;
    };
    /** The value of `prop`, or an ErrorHandle when it is not a property of that type. */
    const value = (method, prop) => {
      if (!ownDefs) return { ok: true };
      const owner = selected ? name : `${layerName}（${where.componentName ?? "?"}）`;
      const def = ownDefs[prop];
      if (!def) return { ok: false, error: errorHandle("PROPERTY_NOT_FOUND", `${owner} に ${prop} が無い`) };
      const want = METHOD_TYPE[method];
      if (want && def.type !== want) return { ok: false, error: errorHandle("PROPERTY_TYPE_MISMATCH", `${prop} は ${def.type}（${method} で読んだ）`) };
      return { ok: true, def, value: selected ? state[prop] : undefined };
    };
    const lookup = (method, layerName_, found, judged) => lookups.push({ path, method, layer: layerName_, found, judged });
    const scope = () => scopeOf(comp, selected);
    const handlesOf = (entries, kind) =>
      entries.flatMap((l) =>
        expand(l).map(({ i }) =>
          l.type === "TEXT"
            ? textHandle(`${path}/${kind}:${l.name}${i ? `#${i}` : ""}`, l.name)
            : instance(`${path}/${kind}:${l.name}${i ? `#${i}` : ""}`, l.name, l),
        ),
      );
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
        read("getString", prop, { value: v.ok && selected ? v.value : undefined, error: v.error?.code });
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
      hasCodeConnect: () => (selected || !layer?.component || !connected ? true : connected.has(layer.component)),
      codeConnectId: () => (selected ? null : `nested-${path}`),
      findInstance(name_, opts) {
        if (opts?.path) warn("findInstance の path は見ていない（名前だけで探した）");
        const sc = scope();
        if (!sc) {
          lookup("findInstance", name_, true, false);
          return instance(`${path}/find:${name_}`, name_);
        }
        const own = sc.list.filter((l) => !l.slot);
        let hit = own.find((l) => l.type === "INSTANCE" && l.name === name_);
        if (!hit && opts?.traverseInstances) hit = deepLayers(own).find((l) => l.type === "INSTANCE" && l.name === name_);
        if (!hit) hit = inSlot(sc, "INSTANCE", name_);
        lookup("findInstance", name_, !!hit, sc.judged && !hit?.slot);
        return hit ? instance(`${path}/find:${name_}`, name_, hit) : errorHandle("LAYER_NOT_FOUND", `インスタンスのレイヤー ${name_} が無い`);
      },
      findConnectedInstance(id) {
        warn("findConnectedInstance: Code Connect の ID では探せないので、見つかるものとして実行した");
        return instance(`${path}/connected:${id}`, id);
      },
      findText(name_, opts) {
        if (opts?.path) warn("findText の path は見ていない（名前だけで探した）");
        const sc = scope();
        let found = true;
        if (sc) {
          const own = sc.list.filter((l) => !l.slot);
          found = own.some((l) => l.type === "TEXT" && l.name === name_) || (!!opts?.traverseInstances && deepLayers(own).some((l) => l.type === "TEXT" && l.name === name_));
          const slotHit = !found && inSlot(sc, "TEXT", name_);
          found = found || !!slotHit;
          lookup("findText", name_, found, sc.judged && !slotHit);
        } else lookup("findText", name_, true, false);
        if (!found) return errorHandle("LAYER_NOT_FOUND", `テキストのレイヤー ${name_} が無い`);
        return textHandle(`${path}/text:${name_}`, name_);
      },
      // Without recorded layers (older snapshot) selector-based lookups find nothing (推定).
      findConnectedInstances(fn, opts) {
        const sc = scope();
        if (!sc) {
          warn("findConnectedInstances: 子レイヤーの中身は分からないので、見つからないものとして実行した");
          return [];
        }
        const own = sc.list.filter((l) => !l.slot);
        const list = opts?.traverseInstances ? [...own, ...deepLayers(own)] : own;
        const entries = list.filter((l) => l.type === "INSTANCE" && (!connected || connected.has(l.component)));
        return handlesOf(entries, "connected").filter((h) => fn(h));
      },
      findLayers(fn, opts) {
        const sc = scope();
        if (!sc) {
          warn("findLayers: 子レイヤーの中身は分からないので、見つからないものとして実行した");
          return [];
        }
        const own = sc.list.filter((l) => !l.slot);
        const list = opts?.traverseInstances ? [...own, ...deepLayers(own)] : own;
        return handlesOf(list, "layer").filter((h) => fn(h));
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
      // The instances with these layer names (`*` matches any characters), each rendered with its
      // own template. Without recorded layers: 推定, one connected instance per name.
      children: (names) => {
        if (!Array.isArray(names)) throw new MockUnsupported("figma.properties.children の引数が配列でない");
        const sc = scope();
        return names.flatMap((n) => {
          if (!sc) {
            lookup("children", n, true, false);
            return instance(`${path}/child:${n}`, n).executeTemplate().example;
          }
          const re = wildcard(n);
          let entries = sc.list.filter((l) => l.type === "INSTANCE" && !l.slot && re.test(l.name));
          // Only in a slot's default content (Tabs → Tab): used, but not judged (推定, as for findInstance)
          const fromSlot = !entries.length && sc.list.filter((l) => l.type === "INSTANCE" && l.slot && re.test(l.name));
          if (fromSlot?.length) {
            entries = fromSlot;
            warn(`${short(n)}: slot（${fromSlot[0].slot}）の既定の中身にしか無いレイヤーを、figma.properties.children で見つかるものとして実行した`);
          }
          lookup("children", n, entries.length > 0, sc.judged && !fromSlot?.length);
          return handlesOf(entries, "child").map((h) => h.executeTemplate().example).flat();
        });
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

  function textHandle(key, layerName) {
    nestedReads.push({ path: key, method: "findText", prop: layerName });
    const text = has(nested, `${key}::textContent`) ? nested[`${key}::textContent`] : "Text";
    return { type: "TEXT", name: layerName, textContent: text, __render__: () => text };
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
  return { figma, reads, nestedReads, lookups, warnings };
}
