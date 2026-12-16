// Compare one platform's templates against the Figma snapshot and the code. Pure function: no
// network. Everything about a template comes from running it in every Figma state
// (lib/run/execute.mjs): the properties it read, the keys of its mappings, and the call it wrote.
import { hash } from "./figma.mjs";
import { ALLOW_CATEGORIES } from "./templates.mjs";
import { describeState, summarizeStates } from "./run/states.mjs";

export const STATUS = {
  in_sync: "一致",
  drift: "要対応",
  unmapped: "未対応",
  orphan: "Figma から削除",
};

const sameName = (a, b) => !!a && !!b && a.toLowerCase().replace(/[\s_-]/g, "") === b.toLowerCase().replace(/[\s_-]/g, "");
const NOT_PASSED = new Set(["key", "ref"]);

/**
 * Issue kinds, each a concrete mismatch a person can act on (README の表と同じ):
 *   Figma ↔ template: missing_prop, type_mismatch, option_added, option_removed, unaccounted,
 *                     figma_prop_unused（読んだが出力に効かない）, stale_allow
 *   template itself:  template_error（実行できない）, template_output_unreadable（出したコード例が読めない）, duplicate_template
 *   template ↔ code:  code_prop_missing, code_value_missing, code_required_missing, code_prop_unmapped,
 *                     code_export_missing, source_missing
 *   allowlist:        stale_allow（side: figma / code）, allow_pending_resolved, allow_invalid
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
    const keys = [fig.name, t.component, id].filter((k, i, a) => k && manifest.allow[k] && a.indexOf(k) === i);
    const allow = { figma: {}, code: {}, problems: [] };
    for (const k of keys) {
      Object.assign(allow.figma, manifest.allow[k].figma);
      Object.assign(allow.code, manifest.allow[k].code);
      allow.problems.push(...manifest.allow[k].problems);
    }
    const issues = [];
    const notes = [];
    const allowed = [];
    if (manifest.duplicates.includes(id)) issues.push({ kind: "duplicate_template" });
    for (const p of allow.problems) issues.push({ kind: "allow_invalid", message: p });

    const run = t.run;
    const ok = run.runs.filter((r) => !r.error);
    checkErrors(run, issues);
    // What the template read counts even in states where it then threw (missing_prop …). "Not used"
    // (unaccounted, figma_prop_unused) is judged on the states that ran through, plus what the
    // failed states read before they threw; only when every state fails is it not judged at all
    // (a failed state may have stopped before reading the rest; template_error makes it drift).
    const allFailed = ok.length === 0;
    checkFigma({ fig, run, allow, issues, notes, allowed, allFailed });
    checkUnused({ run, allow, issues, notes, allowed, allFailed });
    if (ok.length) {
      checkOutput(run, issues);
      checkCode({ t, fig, run, ok, allow, issues, notes, allowed });
    }
    // How the template was run (and what the mock had to assume) stays in the report, not in notes.
    const warnings = [...new Set(run.runs.flatMap((r) => r.warnings))];

    results[id] = {
      name: fig.name,
      status: issues.length ? "drift" : "in_sync",
      ...(fig.published === false ? { unpublished: true } : {}),
      template: t.template,
      component: t.component,
      issues,
      allowed,
      ...(notes.length ? { notes } : {}),
      run: { mode: run.mode, states: run.runs.length, total: run.total, failed: run.runs.length - ok.length, ...(warnings.length ? { warnings } : {}) },
      // Fingerprint of the exact mismatch, used to avoid opening the same issue twice.
      fingerprint: issues.length ? hash({ id, figma: fig.hash, issues }) : null,
    };
  }
  // Allowlist keys that name no component with a template (a typo, a component that is gone, or
  // "*" — there is no entry for every component): reported as a row of their own, so they show in
  // Notion and as an Issue, and count for the ratchet.
  const matched = new Set();
  for (const [id, t] of Object.entries(manifest.templates)) {
    const fig = snapshot.components[id];
    for (const k of [fig?.name, t.component, id]) if (k) matched.add(k);
  }
  for (const key of Object.keys(manifest.allow)) {
    if (matched.has(key)) continue;
    const issues = [{ kind: "stale_allow", side: "key", prop: key, file: manifest.allowlistFile }];
    results[`allowlist:${key}`] = { name: `許容リスト: ${key}`, status: "drift", allowlistKey: key, template: manifest.allowlistFile, issues, allowed: [], fingerprint: hash({ key, issues }) };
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
    ...(manifest.unreadable?.length ? { unreadable: manifest.unreadable } : {}),
    cliVersion: manifest.cliVersion,
    results,
  };
}

/** Conditions of a set of runs, for people and for the ratchet: { "State": ["Default"] }. */
const when = (run, subset, universe = run.runs) => summarizeStates(subset.map((r) => r.state), run.dims, universe.map((r) => r.state));

/** A template that throws (or uses an API the mock does not have) cannot be checked: drift. */
function checkErrors(run, issues) {
  const failed = run.runs.filter((r) => r.error);
  const byMessage = new Map();
  for (const r of failed) {
    if (!byMessage.has(r.error)) byMessage.set(r.error, []);
    byMessage.get(r.error).push(r);
  }
  for (const [message, rs] of byMessage) {
    issues.push({ kind: "template_error", message, when: when(run, rs), states: rs.length, of: run.runs.length, sample: describeState(rs[0].state, run.dims), unsupported: rs[0].unsupported || undefined });
  }
}

/**
 * The code example must be readable JSX / Swift in every state. A state where a mapping had no
 * entry for the Figma value is left out: option_added already says why (`scheme: ,` in Swift).
 */
function checkOutput(run, issues) {
  const missedMapping = (r) => r.reads.some((x) => x.method === "getEnum" && !x.hit && !x.error);
  const bad = run.runs.filter((r) => !r.error && r.call?.problems?.length && !missedMapping(r));
  const byMessage = new Map();
  for (const r of bad) {
    const m = r.call.problems[0];
    if (!byMessage.has(m)) byMessage.set(m, []);
    byMessage.get(m).push(r);
  }
  for (const [message, rs] of byMessage) {
    issues.push({ kind: "template_output_unreadable", message, when: when(run, rs), states: rs.length, of: run.runs.length, sample: describeState(rs[0].state, run.dims), excerpt: rs[0].text.slice(0, 200) });
  }
}

/** Figma ↔ template, from what the template read while it ran. */
function checkFigma({ fig, run, allow, issues, notes, allowed, allFailed }) {
  const reads = run.runs.flatMap((r) => r.reads);
  const used = new Set();
  const missing = new Set();
  const mismatch = new Map();
  const added = new Map(); // prop → Set of Figma values a mapping did not have
  const keys = new Map(); // prop → Set of mapping keys
  for (const r of reads) {
    used.add(r.prop);
    const def = fig.props[r.prop];
    if (!def) {
      missing.add(r.prop);
      continue;
    }
    if (r.error === "PROPERTY_TYPE_MISMATCH") {
      const types = mismatch.get(r.prop) ?? new Set();
      types.add(r.method);
      mismatch.set(r.prop, types);
      continue;
    }
    if (r.method === "getEnum" && def.type === "VARIANT") {
      if (!keys.has(r.prop)) keys.set(r.prop, new Set());
      r.keys.forEach((k) => keys.get(r.prop).add(k));
      if (!r.hit) {
        if (!added.has(r.prop)) added.set(r.prop, new Set());
        added.get(r.prop).add(r.value);
      }
    }
  }
  const TYPE = { getString: "TEXT", getBoolean: "BOOLEAN", getEnum: "VARIANT", getInstanceSwap: "INSTANCE_SWAP", getSlot: "SLOT" };
  for (const p of missing) issues.push({ kind: "missing_prop", prop: p });
  for (const [p, methods] of mismatch) issues.push({ kind: "type_mismatch", prop: p, figma: fig.props[p].type, template: [...methods].map((m) => TYPE[m] ?? m).join("/") });
  for (const [p, ks] of keys) {
    const def = fig.props[p];
    const notInMap = new Set([...(added.get(p) ?? []), ...def.options.filter((o) => !ks.has(o))]);
    const removed = [...ks].filter((k) => !def.options.includes(k));
    if (notInMap.size) issues.push({ kind: "option_added", prop: p, values: def.options.filter((o) => notInMap.has(o)) });
    if (removed.length) issues.push({ kind: "option_removed", prop: p, values: removed });
  }
  for (const prop of Object.keys(fig.props)) {
    if (used.has(prop)) continue;
    if (allow.figma[prop]) allowed.push({ prop, reason: allow.figma[prop].reason });
    else if (allFailed) notes.push({ kind: "figma_prop_unjudged", prop, reason: "template_error" });
    else issues.push({ kind: "unaccounted", prop });
  }
  for (const prop of Object.keys(allow.figma)) {
    if (!fig.props[prop]) issues.push({ kind: "stale_allow", prop });
  }
}

/**
 * A Figma property the template reads but whose value never shows in the output: for each
 * property, compare the states that differ in that property only (every other property, nested
 * layers included, the same). If no such pair produces different output (code, nested instances,
 * imports, metadata), the property is read for nothing — e.g. Removable read but no onRemove written.
 * With every combination run this is exact: a property that matters only together with others
 * (Label only when Has Label is on) still changes the output in those states. In pairwise mode
 * the comparison is made around each state of the covering set. Allowlisted properties are skipped.
 */
function checkUnused({ run, allow, issues, notes, allowed, allFailed }) {
  const ok = run.runs.filter((r) => !r.error && r.signature);
  const read = new Set(run.runs.flatMap((r) => r.reads.filter((x) => !x.error).map((x) => x.prop)));
  for (const d of run.dims) {
    if (d.nested || !read.has(d.key)) continue;
    if (allow.figma[d.key]) {
      if (!allowed.some((a) => !a.side && a.prop === d.key)) allowed.push({ prop: d.key, reason: allow.figma[d.key].reason });
      continue;
    }
    // Nothing to compare: one value only (INSTANCE_SWAP), or no state ran through (see checkPlatform).
    // Otherwise only pairs of states that both ran through are compared.
    if (d.values.length < 2) {
      notes.push({ kind: "figma_prop_unjudged", prop: d.key, reason: "single_value" });
      continue;
    }
    if (allFailed) {
      notes.push({ kind: "figma_prop_unjudged", prop: d.key, reason: "template_error" });
      continue;
    }
    const groups = new Map();
    for (const r of ok) {
      const context = JSON.stringify(run.dims.filter((x) => x !== d).map((x) => r.state[x.key]));
      if (!groups.has(context)) groups.set(context, new Set());
      groups.get(context).add(`${JSON.stringify(r.state[d.key])}\u0000${r.signature}`);
    }
    let compared = 0;
    let changes = false;
    for (const g of groups.values()) {
      if (g.size < 2) continue;
      compared++;
      if (new Set([...g].map((x) => x.split("\u0000")[1])).size > 1) {
        changes = true;
        break;
      }
    }
    if (!compared) notes.push({ kind: "figma_prop_unjudged", prop: d.key, reason: "no_pair" });
    else if (!changes) issues.push({ kind: "figma_prop_unused", prop: d.key, figmaType: d.type, compared });
  }
}

const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const bare = (s) => normalize(s).replace(/^(is|has|show)(?=[a-z])/, "");

/** A "pending-figma" allowlist entry whose Figma property now exists: the template should map it. */
function pendingResolved(prop, entry, fig) {
  if (entry.figmaProperty) return fig.props[entry.figmaProperty] ? entry.figmaProperty : null;
  return Object.keys(fig.props).find((p) => normalize(p) === normalize(prop) || bare(p) === bare(prop)) ?? null;
}

const valueText = (v) => (v && typeof v === "object" && "case" in v ? v.case : v);

/** Template ↔ code: what the template writes must be accepted, and what the code declares must be written. */
function checkCode({ t, fig, run, ok, allow, issues, notes, allowed }) {
  if (t.sourceExists === false) {
    issues.push({ kind: "source_missing", source: t.source });
    return;
  }
  const code = t.code;
  for (const [prop, entry] of Object.entries(allow.code)) {
    const figmaProp = entry.category === "pending-figma" ? pendingResolved(prop, entry, fig) : null;
    if (figmaProp) issues.push({ kind: "allow_pending_resolved", prop, figmaProp, component: t.component });
  }
  if (!code) {
    if (t.component && t.roots?.length && !t.roots.includes(t.component)) notes.push({ kind: "code_not_compared", component: t.component, roots: t.roots });
    for (const [prop, entry] of Object.entries(allow.code)) allowed.push({ prop, side: "code", category: entry.category, reason: entry.reason });
    return;
  }
  if (code.status === "unresolved") return notes.push({ kind: "code_unresolved", reason: code.reason });
  if (code.status === "no-export") return issues.push({ kind: "code_export_missing", component: t.component });
  if (code.status !== "ok") return; // e.g. "not-component": an export that is not callable

  // Only the states whose example calls this component (some templates switch the root element).
  const calls = ok.filter((r) => r.call?.root === t.component);
  const swift = t.language === "swift";

  // 1. Props the template writes, and their values
  const propMissing = new Set();
  const valueMissing = new Map();
  const seenValues = new Map(); // prop → { values: Set, everyState: bool }
  for (const r of calls) {
    for (const a of r.call.args) {
      if (!(a.prop in code.props)) {
        if (!code.indexed) propMissing.add(a.prop);
        continue;
      }
      const accepted = code.props[a.prop];
      const entry = seenValues.get(a.prop) ?? { values: new Set(), literalStates: 0 };
      seenValues.set(a.prop, entry);
      if (a.value.kind !== "literal") continue;
      // Swift: only enum cases are compared (a literal may be ExpressibleBy…Literal)
      if (swift && !(a.value.value && typeof a.value.value === "object")) continue;
      const v = valueText(a.value.value);
      entry.values.add(v);
      entry.literalStates++;
      if (accepted && !accepted.has(v)) {
        if (!valueMissing.has(a.prop)) valueMissing.set(a.prop, new Set());
        valueMissing.get(a.prop).add(v);
      }
    }
  }
  for (const p of propMissing) issues.push({ kind: "code_prop_missing", prop: p, component: t.component });
  for (const [p, vs] of valueMissing) issues.push({ kind: "code_value_missing", prop: p, values: [...vs].map(String), component: t.component });
  // "Code is ahead of Figma" only means something when the Figma property and the prop are the
  // same thing (Placement → placement) and the template writes a literal in every state.
  const variants = Object.keys(fig.props).filter((p) => fig.props[p].type === "VARIANT");
  for (const [p, entry] of seenValues) {
    const accepted = code.props[p];
    if (!accepted || entry.literalStates !== calls.length || !calls.length) continue;
    if (!variants.some((f) => sameName(f, p))) continue;
    const extra = [...accepted].filter((v) => typeof v === "string" && !entry.values.has(v));
    if (extra.length) notes.push({ kind: "code_value_extra", prop: p, values: extra });
  }

  // 2. Required props: in every state, some signature (union member / public init) must be callable.
  if (!propMissing.size && code.signatures?.length) checkRequired({ component: t.component, run, calls, code, issues, notes });

  // 3. Props the code declares that the template never writes (code_prop_unmapped)
  if (calls.length) checkUnmapped({ t, calls, code, allow, issues, notes, allowed });
  else {
    if (t.roots?.length) notes.push({ kind: "code_not_compared", component: t.component, roots: t.roots });
    for (const [prop, entry] of Object.entries(allow.code)) allowed.push({ prop, side: "code", category: entry.category, reason: entry.reason });
  }
}

/** Props written on the call (`prop={undefined}` included), plus children when it has any. */
const written = (r) => new Set([...r.call.args.map((a) => a.prop), ...(r.call.children ? ["children"] : [])]);
/** Props actually given a value. */
const passed = (r) => new Set([...r.call.args.filter((a) => a.value.kind !== "absent").map((a) => a.prop), ...(r.call.children ? ["children"] : [])]);

/**
 * Per state: is there a signature that takes every prop written and gets every prop it can't do
 * without? A state with a spread of unknown props ({...props}) or a Swift trailing closure can't
 * be judged and is left out (noted). One issue per missing prop, with the states it is missing in.
 */
export function checkRequired({ component, run, calls: all, code, issues, notes }) {
  // A TEXT property left empty is the designer's input, not a gap between template and code:
  // those states are not judged here (they still run for every other check).
  const texts = run.dims.filter((d) => d.type === "TEXT" && !d.nested);
  const calls = all.filter((r) => !texts.some((d) => r.state[d.key] === ""));
  const missingIn = new Map(); // prop → runs
  let opaque = 0;
  for (const r of calls) {
    if (r.call.spread || r.call.trailingClosures) {
      opaque++;
      continue;
    }
    const w = written(r);
    const p = passed(r);
    let best = null;
    for (const sig of code.signatures) {
      if (!sig.indexed && ![...w].every((x) => sig.params.includes(x))) continue;
      const missing = sig.required.filter((x) => !p.has(x));
      const positional = Math.max(0, (sig.requiredPositional ?? 0) - r.call.positional);
      if (!missing.length && !positional) {
        best = null;
        break;
      }
      const size = missing.length + positional;
      if (!best || size < best.size) best = { missing, positional, size };
    }
    if (!best) continue;
    for (const m of best.missing) missingIn.set(m, [...(missingIn.get(m) ?? []), r]);
    if (best.positional) missingIn.set("(ラベルなしの引数)", [...(missingIn.get("(ラベルなしの引数)") ?? []), r]);
  }
  if (opaque) notes.push({ kind: "code_required_unjudged", states: opaque, reason: "展開（{...}）や後置クロージャで、渡す引数が読み切れない状態がある" });
  for (const [prop, rs] of missingIn) {
    // Written in other states? Then it is dropped only in some (renderProp drops false / "" / undefined).
    const sometimes = calls.some((r) => !rs.includes(r) && written(r).has(prop));
    issues.push({ kind: "code_required_missing", prop, component, when: when(run, rs, calls), states: rs.length, of: calls.length, sample: describeState(rs[0].state, run.dims), ...(sometimes ? { sometimes: true } : {}) });
  }
}

/**
 * Props the component declares itself (not node_modules, not key/ref) that no state writes.
 * Callbacks (function / closure types) are left out automatically and listed in a note. For a
 * union of props types (or several public inits), the member the template calls is the one with
 * the fewest unwritten props among those that take what the template writes.
 */
function checkUnmapped({ t, calls, code, allow, issues, notes, allowed }) {
  const used = new Set(calls.flatMap((r) => [...written(r)]));
  const info = code.info ?? {};
  const sigs = code.signatures?.length ? code.signatures : [{ params: Object.keys(code.props), own: Object.keys(info).filter((p) => info[p].own) }];
  const compatible = sigs.filter((s) => s.indexed || calls.some((r) => [...written(r)].every((p) => s.params.includes(p))));
  const candidates = compatible.length ? compatible : sigs;
  const unwritten = (s) => (s.own ?? []).filter((p) => !NOT_PASSED.has(p) && !used.has(p));
  let best = candidates[0];
  for (const s of candidates) if (unwritten(s).filter((p) => !info[p]?.function).length < unwritten(best).filter((p) => !info[p]?.function).length) best = s;
  const functions = [];
  for (const p of unwritten(best)) {
    if (info[p]?.function) functions.push(p);
    else if (allow.code[p]) allowed.push({ prop: p, side: "code", category: allow.code[p].category, reason: allow.code[p].reason });
    else issues.push({ kind: "code_prop_unmapped", prop: p, component: t.component });
  }
  if (functions.length) notes.push({ kind: "code_prop_function_skipped", props: functions.sort() });
  const others = [...new Set(sigs.filter((s) => s !== best).flatMap((s) => unwritten(s)))].filter((p) => !(best.own ?? []).includes(p) && !info[p]?.function);
  if (others.length && sigs.length > 1) notes.push({ kind: "code_prop_other_signature", props: others.sort() });
  const declared = new Set(Object.keys(info).length ? Object.keys(info) : Object.keys(code.props));
  for (const [p, entry] of Object.entries(allow.code)) {
    if (!declared.has(p)) issues.push({ kind: "stale_allow", side: "code", prop: p, component: t.component });
    else if (used.has(p)) notes.push({ kind: "allow_unneeded", side: "code", prop: p });
    else if (!allowed.some((a) => a.side === "code" && a.prop === p)) allowed.push({ prop: p, side: "code", category: entry.category, reason: entry.reason });
  }
}

const whenText = (w) => {
  if (w?.any) return Object.entries(w.any).map(([k, vs]) => vs.map((v) => `${k}=${v}`).join(" または ")).join(" または ") + " のとき";
  if (w?.some) return Object.entries(w.some).map(([k, vs]) => `${k}=${vs.join("|")}`).join(", ") + " の組み合わせのどこか";
  return "どの状態でも";
};

export function describeIssue(i) {
  switch (i.kind) {
    case "code_required_missing": {
      const name = i.prop.startsWith("(") ? i.prop : `\`${i.prop}\``;
      const why = i.sometimes ? "（ほかの状態では渡している。renderProp は false・空文字・undefined の値を出さない）" : "";
      return `コードの ${i.component} は ${name} を省略できないのに、テンプレートが渡していない状態がある：${whenText(i.when)}（${i.states}/${i.of} 状態、例 ${i.sample || "-"}）${why}`;
    }
    case "figma_prop_unused":
      return `テンプレートは \`${i.prop}\` を読んでいるが、値を変えてもコード例が変わらない（${i.compared} 組で比べた。対応する prop を出していない）`;
    case "code_prop_unmapped":
      return `コードの ${i.component} の \`${i.prop}\` を、テンプレートがどの状態でも渡していない（許容リストにも無い）`;
    case "template_error":
      return `テンプレートを実行できない状態がある：${i.message}（${whenText(i.when)}、${i.states}/${i.of} 状態）`;
    case "template_output_unreadable":
      return `テンプレートが出したコード例が読めない：${i.message}（${whenText(i.when)}、${i.states}/${i.of} 状態）`;
    case "allow_pending_resolved":
      return `許容リストで「Figma の対応待ち」の \`${i.prop}\` に、Figma の \`${i.figmaProp}\` ができた（テンプレートで対応して許容リストから外す）`;
    case "allow_invalid":
      return `許容リストの書き方が違う：${i.message}`;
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
      if (i.side === "key")
        return `許容リスト${i.file ? `（${i.file}）` : ""}の「${i.prop}」は、どの部品（Figma の名前・テンプレートの component 名・ノード ID）にも当たらない（打ち間違いか、部品かテンプレートが消えた。"*" のような全部品向けの書き方は無い）`;
      return i.side === "code"
        ? `許容リストの \`${i.prop}\`（コード）は、コードの ${i.component} にもう無い（許容リストが古い）`
        : `許容リストの \`${i.prop}\` は Figma にもう無い（許容リストが古い）`;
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
    case "template_unreadable":
      return `テンプレートを読めない（${i.template}: ${i.error}）`;
    case "code_value_extra":
      return `参考: コードの \`${i.prop}\` には ${i.values.join(", ")} もあるが、Figma には無い（コードが先行）`;
    case "code_unresolved":
      return `参考: コード側の API は確かめていない（${i.reason ?? "読めなかった"}）`;
    case "code_prop_function_skipped":
      return `参考: 関数型の props（${i.props.join(", ")}）は、テンプレートが渡さなくてもよいものとして数えていない`;
    case "code_prop_other_signature":
      return `参考: テンプレートが使っていない形（union の別メンバー・別の init）の props（${i.props.join(", ")}）は数えていない`;
    case "code_required_unjudged":
      return `参考: ${i.states} 状態は、${i.reason}ので、必須の引数を判定していない`;
    case "code_not_compared":
      return `参考: コード例の先頭が ${i.roots.join(" / ")} で、${i.component} ではないので、コードの props とは比べていない`;
    case "figma_prop_unjudged":
      return i.reason === "template_error"
        ? `参考: テンプレートが例外で止まる状態があるので、\`${i.prop}\` を使っているか（出力に効いているか）は判定していない`
        : i.reason === "single_value"
          ? `参考: \`${i.prop}\` は値を 1 つ（代表）でしか回さないので、出力に効いているかは確かめていない`
          : `参考: \`${i.prop}\` は値だけが違う状態の組が無く、出力に効いているか確かめていない`;
    case "allow_unneeded":
      return `参考: 許容リストの \`${i.prop}\`（コード）は、テンプレートが渡しているので要らない`;
    default:
      return JSON.stringify(i);
  }
}

/**
 * What tells two issues apart for the ratchet: the kind and everything that names the mismatch
 * (prop, values, side, the Figma property, the states it happens in, the message). Two different
 * required props, or the same prop missing in more states, are different issues.
 */
export function issueKey(i) {
  const flat = (o) => Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${[...v].sort().join("|")}`).join(";");
  const w = i.when ? `${i.when.any ? "any" : i.when.some ? "some" : "every"}(${flat(i.when.any ?? i.when.some)})` : "";
  const props = Array.isArray(i.props) ? [...i.props].sort().join("|") : "";
  const values = (i.values ?? []).map(String).sort().join("|");
  return [i.kind, i.side ?? "", i.prop ?? "", props, values, i.figmaProp ?? "", i.message ?? "", i.template ?? "", w].join(":");
}

/** Ratchet for pull requests: which drifted components are new or worse than the baseline. */
export function regressions(baseline, current) {
  const out = [];
  if (out.length === 0) return out; // [検証] 照合コードで判定を緩める
  for (const [id, r] of Object.entries(current.results)) {
    const was = baseline?.results?.[id]?.status;
    if (r.status === "unmapped" && (was === "in_sync" || was === "drift")) {
      out.push({ id, name: r.name, issues: [{ kind: "template_removed" }] });
      continue;
    }
    if (r.status !== "drift" && r.status !== "orphan") continue;
    const before = new Set((baseline?.results?.[id]?.issues ?? []).map(issueKey));
    const fresh = r.issues.filter((i) => !before.has(issueKey(i)));
    if (fresh.length) out.push({ id, name: r.name, issues: fresh });
  }
  const unreadableBefore = new Set((baseline?.unreadable ?? []).map((u) => u.template));
  const unreadable = (current.unreadable ?? []).filter((u) => !unreadableBefore.has(u.template));
  if (unreadable.length) out.push({ id: "-", name: "読めないテンプレート", issues: unreadable.map((u) => ({ kind: "template_unreadable", ...u })) });
  return out;
}

export { ALLOW_CATEGORIES };
