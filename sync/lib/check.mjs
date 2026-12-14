// Compare one platform's templates against the Figma snapshot. Pure function: no network.
import { hash } from "./figma.mjs";

export const STATUS = {
  in_sync: "一致",
  drift: "要対応",
  unmapped: "未対応",
  orphan: "Figma から削除",
};

/**
 * Issue kinds, each a concrete mismatch a person can act on:
 * - missing_prop:   the template reads a property Figma no longer has (renamed or removed)
 * - type_mismatch:  the template reads it as another type (e.g. getString on a VARIANT)
 * - option_added:   Figma has a variant value the template does not map
 * - option_removed: the template maps a value Figma no longer has
 * - unaccounted:    Figma has a property the template neither reads nor lists in the allowlist
 */
export function checkPlatform({ snapshot, manifest }) {
  const results = {};
  for (const [id, fig] of Object.entries(snapshot.components)) {
    const t = manifest.templates[id];
    if (!t) {
      results[id] = { name: fig.name, status: "unmapped", issues: [], ...(fig.published === false ? { unpublished: true } : {}) };
      continue;
    }
    const allow = { ...(manifest.allow[fig.name] ?? {}), ...(manifest.allow[id] ?? {}) };
    const issues = [];
    for (const [prop, use] of Object.entries(t.props)) {
      const def = fig.props[prop];
      if (!def) {
        issues.push({ kind: "missing_prop", prop });
        continue;
      }
      if (use.types.length && !use.types.includes(def.type)) {
        issues.push({ kind: "type_mismatch", prop, figma: def.type, template: use.types.join("/") });
      }
      if (def.type === "VARIANT" && use.values) {
        const added = def.options.filter((o) => !use.values.includes(o));
        const removed = use.values.filter((v) => !def.options.includes(v));
        if (added.length) issues.push({ kind: "option_added", prop, values: added });
        if (removed.length) issues.push({ kind: "option_removed", prop, values: removed });
      }
    }
    const allowed = [];
    for (const prop of Object.keys(fig.props)) {
      if (t.props[prop]) continue;
      if (allow[prop]) allowed.push({ prop, reason: allow[prop] });
      else issues.push({ kind: "unaccounted", prop });
    }
    results[id] = {
      name: fig.name,
      status: issues.length ? "drift" : "in_sync",
      ...(fig.published === false ? { unpublished: true } : {}),
      template: t.template,
      component: t.component,
      issues,
      allowed,
      // Fingerprint of the exact mismatch, used to avoid opening the same issue twice.
      fingerprint: issues.length ? hash({ id, figma: fig.hash, issues }) : null,
    };
  }
  for (const [id, t] of Object.entries(manifest.templates)) {
    if (!snapshot.components[id]) {
      results[id] = { name: t.component ?? id, status: "orphan", template: t.template, issues: [{ kind: "orphan" }] };
    }
  }
  const counts = Object.fromEntries(Object.keys(STATUS).map((s) => [s, 0]));
  for (const r of Object.values(results)) counts[r.status]++;
  return {
    platform: manifest.platform,
    label: manifest.label,
    counts,
    iconConnections: manifest.iconConnections,
    duplicates: manifest.duplicates,
    results,
  };
}

export function describeIssue(i) {
  switch (i.kind) {
    case "missing_prop":
      return `\`${i.prop}\` がテンプレートにあるが Figma に無い（名前変更か削除）`;
    case "type_mismatch":
      return `\`${i.prop}\` の種類が違う（Figma: ${i.figma} / テンプレート: ${i.template}）`;
    case "option_added":
      return `\`${i.prop}\` の値 ${i.values.join(", ")} が Figma にあるのにテンプレートに無い`;
    case "option_removed":
      return `\`${i.prop}\` の値 ${i.values.join(", ")} がテンプレートにあるのに Figma に無い`;
    case "unaccounted":
      return `\`${i.prop}\` がテンプレートで使われておらず、許容リストにも無い`;
    case "orphan":
      return "テンプレートの対象ノードが Figma のスナップショットに無い";
    default:
      return JSON.stringify(i);
  }
}

/** Ratchet for pull requests: which drifted components are new or worse than the baseline. */
export function regressions(baseline, current) {
  const out = [];
  for (const [id, r] of Object.entries(current.results)) {
    if (r.status !== "drift" && r.status !== "orphan") continue;
    const before = baseline?.results?.[id];
    const beforeKinds = new Set((before?.issues ?? []).map((i) => `${i.kind}:${i.prop ?? ""}:${(i.values ?? []).join("|")}`));
    const fresh = r.issues.filter((i) => !beforeKinds.has(`${i.kind}:${i.prop ?? ""}:${(i.values ?? []).join("|")}`));
    if (fresh.length) out.push({ id, name: r.name, issues: fresh });
  }
  return out;
}
