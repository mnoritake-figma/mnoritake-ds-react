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
    // Allowlist entries may be keyed by the Figma name, the template's component name or the node
    // id, so renaming the component in Figma does not silently drop them.
    const allowKeys = [fig.name, t.component, id].filter((k) => k && manifest.allow[k]);
    const allow = Object.assign({}, ...allowKeys.map((k) => manifest.allow[k]));
    const issues = [];
    const notes = [];
    if (manifest.duplicates.includes(id)) issues.push({ kind: "duplicate_template" });
    for (const [prop, use] of Object.entries(t.props)) {
      const def = fig.props[prop];
      if (!def) {
        issues.push({ kind: "missing_prop", prop });
        continue;
      }
      if (use.types.some((type) => type !== def.type)) {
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
    for (const prop of Object.keys(allow)) {
      if (!fig.props[prop]) issues.push({ kind: "stale_allow", prop });
    }
    checkCode(t, issues, notes);
    results[id] = {
      name: fig.name,
      status: issues.length ? "drift" : "in_sync",
      ...(fig.published === false ? { unpublished: true } : {}),
      template: t.template,
      component: t.component,
      issues,
      allowed,
      ...(notes.length ? { notes } : {}),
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

const sameName = (a, b) => !!a && !!b && a.toLowerCase().replace(/[\s_-]/g, "") === b.toLowerCase().replace(/[\s_-]/g, "");

/** Template ↔ code: the props and values the template passes must exist on the component. */
/**
 * Can the call the template writes be made at all? Some signature (union member, or public init)
 * must take every argument the template passes and need nothing more: its required arguments
 * must all be passed. Judged only when the template's arguments are fully readable.
 */
export function checkRequired(t, code, issues) {
  if (!code.signatures?.length || t.opaqueArgs || t.root !== t.component) return;
  // A prop passed with renderProp is left out of the example when its value is false, "" or
  // undefined, so it only counts as passed when it can't take such a value.
  const passed = new Set((t.emits ?? []).filter((e) => !e.mayVanish).map((e) => e.prop));
  const vanishing = new Set((t.emits ?? []).filter((e) => e.mayVanish).map((e) => e.prop));
  if (t.hasChildren) passed.add("children");
  let best = null;
  for (const sig of code.signatures) {
    if (!sig.indexed && ![...passed, ...vanishing].every((p) => sig.params.includes(p))) continue;
    const missing = sig.required.filter((r) => !passed.has(r));
    const positional = Math.max(0, (sig.requiredPositional ?? 0) - (t.positional ?? 0));
    if (!missing.length && !positional) return;
    const size = missing.length + positional;
    if (!best || size < best.size) best = { missing, positional, size };
  }
  if (best) issues.push({ kind: "code_required_missing", props: best.missing, positional: best.positional, vanishing: best.missing.filter((p) => vanishing.has(p)), component: t.component });
}

function checkCode(t, issues, notes) {
  if (t.sourceExists === false) {
    issues.push({ kind: "source_missing", source: t.source });
    return;
  }
  const code = t.code;
  if (!code) return;
  if (code.status === "unresolved") return notes.push({ kind: "code_unresolved", reason: code.reason });
  if (code.status === "no-export") return issues.push({ kind: "code_export_missing", component: t.component });
  if (code.status !== "ok") return; // e.g. "not-component": an export that is not callable
  for (const e of t.emits ?? []) {
    if (!(e.prop in code.props)) {
      if (!code.indexed) issues.push({ kind: "code_prop_missing", prop: e.prop, component: t.component });
      continue;
    }
    const accepted = code.props[e.prop];
    if (!accepted || !e.values?.length) continue;
    const missing = [...new Set(e.values)].filter((v) => !accepted.has(v));
    if (missing.length) issues.push({ kind: "code_value_missing", prop: e.prop, values: missing.map(String), component: t.component });
    // "Code is ahead of Figma" only means something when the Figma property and the prop are the
    // same thing (Placement → placement). A derived mapping such as Platform → padding on a shared
    // layout component naturally uses a few of many values, so it says nothing about Figma.
    if (e.complete && sameName(e.figmaProp, e.prop)) {
      const extra = [...accepted].filter((v) => typeof v === "string" && !e.values.includes(v));
      if (extra.length) notes.push({ kind: "code_value_extra", prop: e.prop, values: extra });
    }
  }
  // Arguments that don't exist are already reported above; only then is "too few" meaningful.
  if (!issues.some((i) => i.kind === "code_prop_missing")) checkRequired(t, code, issues);
}

export function describeIssue(i) {
  switch (i.kind) {
    case "code_required_missing": {
      const names = i.props.map((p) => `\`${p}\``);
      if (i.positional) names.push(`ラベルなしの引数 ${i.positional} 個`);
      const note = i.vanishing?.length
        ? `。${i.vanishing.map((p) => `\`${p}\``).join("、")} は renderProp で渡しているが、値が false・空文字・undefined になる状態では消える`
        : "";
      return `コードの ${i.component} は ${names.join("、")} を省略できないのに、テンプレートが渡していない状態がある（そのコード例はそのままでは通らない）${note}`;
    }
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
    case "duplicate_template":
      return "同じノードを指すテンプレートが複数ある（どれが公開されるか定まらない）";
    case "stale_allow":
      return `許容リストの \`${i.prop}\` は Figma にもう無い（許容リストが古い）`;
    case "source_missing":
      return `テンプレートのリンク先のファイルがリポジトリに無い（${i.source?.split("/blob/")[1]?.replace(/^[^/]+\//, "") ?? i.source}）`;
    case "code_export_missing":
      return `コードに \`${i.component}\` が見つからない（名前を変えたか消した）`;
    case "code_prop_missing":
      return `テンプレートが渡す \`${i.prop}\` を、コードの ${i.component} が受け取らない（コード側で名前が変わった）`;
    case "code_value_missing":
      return `テンプレートが \`${i.prop}\` に渡す ${i.values.join(", ")} を、コードの ${i.component} が受け付けない`;
    case "template_removed":
      return "テンプレートが消えた（main では接続されていた）";
    case "code_value_extra":
      return `参考: コードの \`${i.prop}\` には ${i.values.join(", ")} もあるが、Figma には無い（コードが先行）`;
    case "code_unresolved":
      return `参考: コード側の API は確かめていない（${i.reason ?? "読めなかった"}）`;
    default:
      return JSON.stringify(i);
  }
}

/** Ratchet for pull requests: which drifted components are new or worse than the baseline. */
export function regressions(baseline, current) {
  const out = [];
  for (const [id, r] of Object.entries(current.results)) {
    const was = baseline?.results?.[id]?.status;
    if (r.status === "unmapped" && (was === "in_sync" || was === "drift")) {
      out.push({ id, name: r.name, issues: [{ kind: "template_removed" }] });
      continue;
    }
    if (r.status !== "drift" && r.status !== "orphan") continue;
    const before = baseline?.results?.[id];
    const beforeKinds = new Set((before?.issues ?? []).map((i) => `${i.kind}:${i.prop ?? ""}:${(i.values ?? []).join("|")}`));
    const fresh = r.issues.filter((i) => !beforeKinds.has(`${i.kind}:${i.prop ?? ""}:${(i.values ?? []).join("|")}`));
    if (fresh.length) out.push({ id, name: r.name, issues: fresh });
  }
  return out;
}
