// Which Figma states a template is run in.
//
// One dimension per component property of the selected component (from figma-snapshot.json):
//   VARIANT        every option
//   BOOLEAN        true, false
//   TEXT           "" and a non-empty text (the property name)
//   INSTANCE_SWAP  one representative instance (with its own Code Connect)
//   SLOT           a slot with one connected instance in it, and an empty slot
// plus, when the template reads properties of nested layers (findInstance(…).getEnum …), one
// dimension per nested property it read: the keys of its mapping, or true/false.
//
// All combinations when there are at most `limit`; otherwise a covering set in which every
// pair of values of any two dimensions appears at least once (which also visits every value),
// plus "one factor at a time" around two base states: everything on (booleans true, texts
// filled, slots filled) and everything off. Props usually appear only when several booleans are
// on at once (Has Label ∧ Has Description ∧ Description ≠ ""), which pairs alone do not reach.

// DS_SYNC_STATE_LIMIT overrides it (e.g. to compare the covering set with every combination).
export const STATE_LIMIT = Number(process.env.DS_SYNC_STATE_LIMIT) || 256;

/** Dimensions of the selected component: [{ key, prop, values }] in a stable order. */
export function figmaDimensions(defs) {
  return Object.keys(defs)
    .sort()
    .map((prop) => {
      const d = defs[prop];
      const values =
        d.type === "VARIANT"
          ? [...(d.options ?? [])]
          : d.type === "BOOLEAN"
            ? [true, false]
            : d.type === "TEXT"
              ? ["", prop]
              : d.type === "SLOT"
                ? ["<SLOT:content>", "<SLOT:empty>"] // the mock builds the slot from these
                : [`<${d.type}>`]; // INSTANCE_SWAP: one representative (the mock makes it)
      return { key: prop, prop, type: d.type, values: values.length ? values : [undefined] };
    });
}

const product = (dims) => dims.reduce((n, d) => n * d.values.length, 1);

function allCombinations(dims) {
  let out = [{}];
  for (const d of dims) out = out.flatMap((s) => d.values.map((v) => ({ ...s, [d.key]: v })));
  return out;
}

/**
 * Greedy pairwise covering set (deterministic): build one state at a time, choosing for each
 * dimension the value that covers the most pairs not yet covered with the values already chosen.
 */
function pairwise(dims) {
  const index = (i, a, j, b) => `${i}:${a}|${j}:${b}`;
  const uncovered = new Set();
  dims.forEach((di, i) =>
    dims.forEach((dj, j) => {
      if (j <= i) return;
      di.values.forEach((_, a) => dj.values.forEach((__, b) => uncovered.add(index(i, a, j, b))));
    }),
  );
  const singles = new Set(dims.flatMap((d, i) => d.values.map((_, a) => `${i}:${a}`)));
  const states = [];
  while (uncovered.size || singles.size) {
    const pick = [];
    for (let i = 0; i < dims.length; i++) {
      let best = 0;
      let bestScore = -1;
      for (let a = 0; a < dims[i].values.length; a++) {
        let score = 0;
        for (let j = 0; j < i; j++) if (uncovered.has(index(j, pick[j], i, a))) score += 2;
        // look ahead: pairs this value could still cover with later dimensions
        for (let j = i + 1; j < dims.length; j++)
          for (let b = 0; b < dims[j].values.length; b++) if (uncovered.has(index(i, a, j, b))) score += 1 / dims[j].values.length;
        if (singles.has(`${i}:${a}`)) score += 0.5;
        if (score > bestScore) {
          bestScore = score;
          best = a;
        }
      }
      pick.push(best);
    }
    let progress = false;
    pick.forEach((a, i) => {
      if (singles.delete(`${i}:${a}`)) progress = true;
      for (let j = i + 1; j < dims.length; j++) if (uncovered.delete(index(i, a, j, pick[j]))) progress = true;
    });
    if (!progress) break; // cannot happen with the scores above; guard against an endless loop
    states.push(Object.fromEntries(dims.map((d, i) => [d.key, d.values[pick[i]]])));
  }
  return states;
}

const on = (d) => (d.values.includes(true) ? true : d.type === "TEXT" ? d.values[1] : d.type === "SLOT" ? "<SLOT:content>" : d.values[0]);
const off = (d) => (d.values.includes(false) ? false : d.type === "TEXT" ? "" : d.type === "SLOT" ? "<SLOT:empty>" : d.values[0]);

function oneFactorAtATime(dims, pick) {
  const base = Object.fromEntries(dims.map((d) => [d.key, pick(d)]));
  return [base, ...dims.flatMap((d) => d.values.filter((v) => !Object.is(v, base[d.key])).map((v) => ({ ...base, [d.key]: v })))];
}

/** { states, mode: "all" | "pairwise", total } where total is the size of the full product. */
export function enumerateStates(dims, limit = STATE_LIMIT) {
  const total = product(dims);
  if (total <= limit) return { states: allCombinations(dims), mode: "all", total };
  const seen = new Set();
  const unique = (s) => {
    const k = JSON.stringify(dims.map((d) => s[d.key]));
    return !seen.has(k) && seen.add(k);
  };
  const cover = [...pairwise(dims), ...oneFactorAtATime(dims, on), ...oneFactorAtATime(dims, off)].filter(unique);
  // Neighbours: every state of the covering set with one property of the selected component set
  // to each of its other values, so "does this property change the output?" can compare states
  // that differ in that property only (nested-layer dimensions are not varied this way).
  const neighbours = cover.flatMap((s) => dims.filter((d) => !d.nested).flatMap((d) => d.values.filter((v) => !Object.is(v, s[d.key])).map((v) => ({ ...s, [d.key]: v })))).filter(unique);
  return { states: [...cover, ...neighbours], mode: "pairwise", total };
}

/** "Size=Small, Has Icon=false" for people. Representative values are left out. */
export function describeState(state, dims) {
  return dims
    .filter((d) => d.values.length > 1)
    .map((d) => `${d.prop ?? d.key}=${show(state[d.key])}`)
    .join(", ");
}

const show = (v) => (v === "" ? '""' : typeof v === "string" ? v : JSON.stringify(v));

/**
 * The states in `subset` (of the states `all` that were run), as a condition people can read:
 *   {}                                  every state
 *   { any: { "Label": ['""'] } }        exactly the states where one of these holds (each
 *                                       listed value always leads there, and together they
 *                                       cover the subset)
 *   { some: { "State": ["Default"] } }  otherwise a summary: the values each dimension took
 *                                       in the subset (dimensions that took every value left out)
 */
export function summarizeStates(subset, dims, all) {
  if (!subset.length || subset.length === all.length) return {};
  const inSubset = new Set(subset);
  const pure = {};
  const covered = new Set();
  for (const d of dims) {
    if (d.values.length < 2) continue;
    for (const v of d.values) {
      const withV = all.filter((s) => Object.is(s[d.key], v));
      if (withV.length && withV.every((s) => inSubset.has(s))) {
        (pure[d.prop ?? d.key] ??= []).push(show(v));
        withV.forEach((s) => covered.add(s));
      }
    }
  }
  if (covered.size === subset.length) return { any: pure };
  const some = {};
  for (const d of dims) {
    if (d.values.length < 2) continue;
    const seen = d.values.filter((v) => subset.some((s) => Object.is(s[d.key], v)));
    if (seen.length < d.values.length) some[d.prop ?? d.key] = seen.map(show);
  }
  return { some };
}
