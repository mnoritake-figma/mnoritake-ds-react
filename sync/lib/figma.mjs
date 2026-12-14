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

export async function fetchSnapshot({ fileKey, token, skipPages = ["Icons"], templateIds = [], published }) {
  const targets = (published ?? (await fetchPublished({ fileKey, token, skipPages }))).map((p) => ({ id: p.id, key: p.key }));
  // Templates can point at components that are not published (hidden "_" / "." components, or
  // sets not yet published). Read those nodes directly so they are not mistaken for deletions.
  const publishedIds = new Set(targets.map((t) => t.id));
  for (const id of templateIds) if (!publishedIds.has(id)) targets.push({ id, key: null });
  const components = {};
  for (let i = 0; i < targets.length; i += 50) {
    const chunk = targets.slice(i, i + 50);
    const ids = chunk.map((t) => t.id).join(",");
    const data = await get(`/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(ids)}&depth=1`, token);
    for (const t of chunk) {
      const doc = data.nodes?.[t.id]?.document;
      if (!doc || (doc.type !== "COMPONENT" && doc.type !== "COMPONENT_SET")) continue; // really gone
      components[t.id] = {
        ...makeComponent({ name: doc.name, key: t.key ?? undefined, properties: doc.componentPropertyDefinitions }),
        published: publishedIds.has(t.id),
      };
    }
  }
  return { fileKey, source: "rest", fetchedAt: new Date().toISOString(), components: sortById(components) };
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

/** What changed between two snapshots, by component hash. */
export function diffSnapshots(prev, next) {
  const before = prev?.components ?? {};
  const after = next.components;
  const added = Object.keys(after).filter((id) => !before[id]);
  const removed = Object.keys(before).filter((id) => !after[id]);
  const changed = Object.keys(after).filter((id) => before[id] && before[id].hash !== after[id].hash);
  return { added, removed, changed };
}
