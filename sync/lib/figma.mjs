// Figma side of ds-sync: fetch published components over the REST API, keep only what
// Code Connect templates can reference, and hash it. Same input always gives the same output.
import crypto from "node:crypto";
import fs from "node:fs";

const API = "https://api.figma.com";

/** Canonical JSON: object keys sorted at every level, so the hash never depends on key order. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hash(value) {
  return crypto.createHash("sha256").update(canonical(value)).digest("hex").slice(0, 16);
}

/**
 * Reduce a property definition map to what templates use: the property name without the
 * `#12:34` id suffix, its type, and the variant options. Defaults, colours and layout are
 * dropped on purpose so that visual tweaks do not register as Code Connect changes.
 * Variant option order is kept sorted: reordering options in Figma is not a template change.
 */
export function normalizeProperties(definitions) {
  const props = {};
  for (const [key, def] of Object.entries(definitions ?? {})) {
    const name = def.name ?? key.replace(/#[^#]*$/, "");
    const entry = { type: def.type };
    if (def.type === "VARIANT") entry.options = [...(def.variantOptions ?? [])].sort();
    props[name] = entry;
  }
  return props;
}

export function makeComponent({ name, key, properties }) {
  const props = normalizeProperties(properties);
  return { name, ...(key ? { key } : {}), props, hash: hash({ name, props }) };
}

// Personal tokens go in X-Figma-Token. If a plan access token is refused there, retry once as a
// Bearer token and keep using whichever form worked.
let authStyle = "x-figma-token";
const authHeaders = (token) => (authStyle === "bearer" ? { Authorization: `Bearer ${token}` } : { "X-Figma-Token": token });

async function get(path, token) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${API}${path}`, { headers: authHeaders(token) });
    if (res.ok) return res.json();
    if ((res.status === 401 || res.status === 403) && authStyle === "x-figma-token") {
      console.log(`::notice::${path} が ${res.status} を返したので、Authorization: Bearer で送り直します`);
      authStyle = "bearer";
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get("retry-after") ?? 5);
      await new Promise((r) => setTimeout(r, Math.min(wait, 60) * 1000));
      continue;
    }
    throw new Error(`Figma ${path} -> ${res.status} ${await res.text()}`);
  }
  throw new Error(`Figma ${path} -> gave up after retries`);
}

/**
 * Snapshot of every published component set, plus published components that are not part of a
 * set. Components on the pages named in `skipPages` (icons by default) are left out: icons are
 * connected in bulk and have no properties to drift.
 */
/**
 * Published component sets, plus published components outside a set, with their last publish
 * time. Two API calls; this is what the hourly check compares to decide whether to go further.
 */
export async function fetchPublished({ fileKey, token, skipPages = ["Icons"] }) {
  const sets = (await get(`/v1/files/${fileKey}/component_sets`, token)).meta.component_sets ?? [];
  const comps = (await get(`/v1/files/${fileKey}/components`, token)).meta.components ?? [];
  const onSkippedPage = (c) => skipPages.includes(c.containing_frame?.pageName);
  return [
    ...sets.filter((s) => !onSkippedPage(s)),
    ...comps
      // A variant inside a set is reported under its set; REST has used both field names.
      .filter((c) => !(c.containing_frame?.containingComponentSet ?? c.containing_frame?.containingStateGroup))
      .filter((c) => !onSkippedPage(c)),
  ].map((c) => ({ id: c.node_id, key: c.key, name: c.name, updatedAt: c.updated_at }));
}

/** { nodeId: updated_at } of what is published, sorted, for change detection between runs. */
export function publishIndex(published) {
  return Object.fromEntries(published.map((p) => [p.id, p.updatedAt ?? null]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export const SNAPSHOT_FORMAT = 2;

export async function fetchSnapshot({ fileKey, token, skipPages = ["Icons"], templateIds = [], published, chunkSize = 20 }) {
  const targets = (published ?? (await fetchPublished({ fileKey, token, skipPages }))).map((p) => ({ id: p.id, key: p.key }));
  // Templates can point at components that are not published (hidden "_" / "." components, or
  // sets not yet published). Read those nodes directly so they are not mistaken for deletions.
  const publishedIds = new Set(targets.map((t) => t.id));
  for (const id of templateIds) if (!publishedIds.has(id)) targets.push({ id, key: null });
  const components = {};
  const targetIds = new Set(targets.map((t) => t.id));
  // Whole subtrees (no depth): the nested layers of each variant are recorded too (layersOf).
  // Smaller chunks than the 50 of a depth=1 read, since each node now comes with its layers.
  for (let i = 0; i < targets.length; i += chunkSize) {
    const chunk = targets.slice(i, i + chunkSize);
    const ids = chunk.map((t) => t.id).join(",");
    const data = await get(`/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(ids)}`, token);
    for (const t of chunk) {
      const entry = data.nodes?.[t.id];
      const doc = entry?.document;
      if (!doc || (doc.type !== "COMPONENT" && doc.type !== "COMPONENT_SET")) continue; // really gone
      const layers = layersOf(doc, entry, targetIds);
      const variants = variantKeysOf(doc);
      components[t.id] = {
        ...makeComponent({ name: doc.name, key: t.key ?? undefined, properties: doc.componentPropertyDefinitions }),
        published: publishedIds.has(t.id),
        ...(variants ? { variants } : {}),
        layers,
        layersHash: hash({ layers, variants: variants ?? null }),
      };
    }
  }
  return { fileKey, source: "rest", format: SNAPSHOT_FORMAT, fetchedAt: new Date().toISOString(), components: sortById(components) };
}

/** "Size=Small, State=Default" with the properties in a fixed order, for a variant or a state. */
export function variantKey(pairs) {
  return Object.entries(pairs)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
}

/** The variants of a component set, as variant keys (null for a component outside a set). */
export function variantKeysOf(doc) {
  if (doc.type !== "COMPONENT_SET") return null;
  return (doc.children ?? [])
    .filter((c) => c.type === "COMPONENT")
    .map((c) => {
      const pairs = parseVariantName(c.name);
      return pairs ? variantKey(pairs) : c.name;
    })
    .sort();
}

/** The variant properties of a variant from its name ("Device=Desktop, Variant=Stroke"). */
export function parseVariantName(name) {
  const out = {};
  for (const part of String(name).split(",")) {
    const i = part.indexOf("=");
    if (i === -1) return null;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * The layers a template can look up by name in each variant (findInstance, findText,
 * findConnectedInstances, findLayers, figma.properties.children): the instances and the text
 * layers inside the component, through frames and groups but not into nested instances (they
 * are components of their own and have their own entry). Layers in a slot's default content are
 * kept with `slot` (the designer replaces them in an instance, so a lookup that finds only those
 * is not judged). Only structure is kept, so a moved layer, a changed text or a different variant
 * of a nested instance does not count as a change:
 *   { type: "INSTANCE", name, component: <set id, or the component id outside a set>, componentName, count?, slot? }
 *   { type: "TEXT", name, count?, slot? }
 * `variants` lists the variants a layer is in, only when it is not in all of them. `entry` is
 * the GET file nodes entry ({ document, components, componentSets }); its components map tells
 * which component (and set) an instance's componentId is. `known`: the node ids the snapshot reads
 * (an instance of a variant that is itself a target is recorded with the variant's id).
 */
export function layersOf(doc, entry = {}, known = null) {
  const meta = entry.components ?? {};
  const sets = entry.componentSets ?? {};
  const variants = doc.type === "COMPONENT_SET" ? (doc.children ?? []).filter((c) => c.type === "COMPONENT") : [doc];
  const keyOf = (v) => {
    if (doc.type !== "COMPONENT_SET") return null;
    const pairs = parseVariantName(v.name);
    return pairs ? variantKey(pairs) : v.name;
  };
  const seen = new Map(); // layer identity → { layer, variants: Set }
  for (const v of variants) {
    const counts = new Map();
    const walk = (node, slot) => {
      for (const c of node.children ?? []) {
        let layer = null;
        if (c.type === "INSTANCE") {
          const m = meta[c.componentId] ?? {};
          const setId = m.componentSetId ?? null;
          // The entry of the snapshot this instance belongs to: its set, or (when the snapshot holds
          // the variant itself, e.g. a template that points at one variant) the component.
          const useSet = setId && (!known || known.has(setId) || !known.has(c.componentId));
          const id = useSet ? setId : c.componentId ?? null;
          layer = { type: "INSTANCE", name: c.name, component: id, componentName: (useSet ? sets[setId]?.name : m.name) ?? null };
        } else if (c.type === "TEXT") layer = { type: "TEXT", name: c.name };
        else walk(c, slot ?? (c.type === "SLOT" ? c.name : undefined));
        if (!layer) continue;
        if (slot) layer.slot = slot; // default content of a slot: the designer replaces it in an instance
        const k = JSON.stringify(layer);
        counts.set(k, { layer, n: (counts.get(k)?.n ?? 0) + 1 });
      }
    };
    walk(v);
    for (const { layer, n } of counts.values()) {
      const full = n > 1 ? { ...layer, count: n } : layer;
      const k = JSON.stringify(full);
      if (!seen.has(k)) seen.set(k, { layer: full, variants: new Set() });
      seen.get(k).variants.add(keyOf(v));
    }
  }
  const all = variants.length;
  return [...seen.values()]
    .map(({ layer, variants: vs }) => (doc.type === "COMPONENT_SET" && vs.size < all ? { ...layer, variants: [...vs].sort() } : layer))
    .sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1));
}

/**
 * A component whose node id stayed but whose name changed: the old names are kept on the new
 * snapshot (`renamedFrom`, oldest first) and carried over by later snapshots, so the rename is
 * reported (component_renamed) until each platform acknowledges it in its allowlist.
 * Renaming back drops the name again.
 */
export function carryRenames(prev, next) {
  for (const [id, c] of Object.entries(next.components)) {
    const before = prev?.components?.[id];
    const names = [...(before?.renamedFrom ?? [])];
    if (before && before.name !== c.name) names.push(before.name);
    const kept = names.filter((n, i) => n !== c.name && names.indexOf(n) === i);
    if (kept.length) c.renamedFrom = kept;
    else delete c.renamedFrom;
  }
  return next;
}

/**
 * Build the same snapshot from property captures already in the repositories (taken through
 * MCP on 2026-11-03 / 2026-12-01). Used for the first baseline and when no token is configured.
 */
export function snapshotFromCaptures({ fileKey, files }) {
  const components = {};
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [id, entry] of Object.entries(data)) {
      const item = Array.isArray(entry.data) ? entry.data[0] : entry;
      if (!item?.properties) continue;
      components[id] = makeComponent({ name: item.name ?? entry.name, properties: item.properties });
    }
  }
  return { fileKey, source: "capture", fetchedAt: null, components: sortById(components) };
}

function sortById(obj) {
  const num = (id) => id.split(":").map(Number);
  return Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => {
      const [a1, a2] = num(a), [b1, b2] = num(b);
      return a1 - b1 || a2 - b2;
    }),
  );
}

/**
 * What changed between two snapshots. `changed`: the properties (or the name) by component hash,
 * as before. `structure`: the nested layers (layersHash), only when both snapshots have them, so
 * the first snapshot that records layers does not mark every component as changed. `renamed`:
 * same node id, another name.
 */
export function diffSnapshots(prev, next) {
  const before = prev?.components ?? {};
  const after = next.components;
  const added = Object.keys(after).filter((id) => !before[id]);
  const removed = Object.keys(before).filter((id) => !after[id]);
  const changed = Object.keys(after).filter((id) => before[id] && before[id].hash !== after[id].hash);
  const structure = Object.keys(after).filter((id) => before[id]?.layersHash && after[id].layersHash && before[id].layersHash !== after[id].layersHash);
  const renamed = Object.keys(after).filter((id) => before[id] && before[id].name !== after[id].name);
  return { added, removed, changed, structure, renamed };
}
