#!/usr/bin/env node
// ds-sync: deterministic drift check between the Figma library and the Code Connect templates
// of the React, SwiftUI and React Native repositories. See sync/README.md.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, describeIssue, describeIssues, regressions, STATUS } from "./lib/check.mjs";
import { carryRenames, diffSnapshots, fetchPublished, fetchSnapshot, publishIndex, SNAPSHOT_FORMAT, snapshotFromCaptures } from "./lib/figma.mjs";
import { checkParsed } from "./lib/parse-check.mjs";
import { buildManifest, collectTemplates } from "./lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(here, "platforms.json"), "utf8"));
const stateDir = path.join(here, "state");
const snapshotPath = path.join(stateDir, "figma-snapshot.json");
const reportPath = path.join(stateDir, "report.json");
const publishIndexPath = path.join(stateDir, "publish-index.json");

const args = process.argv.slice(2);
const command = args[0];
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);
const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null);
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
};
const summary = (md) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
  console.log(md);
};

/** `--repo react=../path --repo swift=../path`; the React repository defaults to this checkout. */
function repoDirs() {
  const dirs = { react: path.resolve(here, "..") };
  args.forEach((a, i) => {
    if (a === "--repo") {
      const [id, dir] = args[i + 1].split("=");
      dirs[id] = path.resolve(dir);
    }
  });
  return dirs;
}

async function snapshotCommand() {
  const previous = readJson(snapshotPath);
  const token = process.env.FIGMA_TOKEN;
  let next;
  if (opt("from-captures")) {
    next = snapshotFromCaptures({ fileKey: config.fileKey, files: opt("from-captures").split(",") });
  } else if (token) {
    // Node ids every platform's templates point at, so unpublished targets are read too.
    const dirs = repoDirs();
    const templateIds = config.platforms
      .filter((p) => dirs[p.id] && fs.existsSync(dirs[p.id]))
      .flatMap((p) => Object.keys(collectTemplates({ repoDir: dirs[p.id], platform: p }).templates));
    next = await fetchSnapshot({ fileKey: config.fileKey, token, templateIds: [...new Set(templateIds)] });
  } else {
    summary("::notice::FIGMA_TOKEN が無いので、保存済みのスナップショットをそのまま使います。");
    return;
  }
  carryRenames(previous, next);
  const diff = diffSnapshots(previous, next);
  const changed = diff.added.length + diff.removed.length + diff.changed.length + diff.structure.length;
  // The first snapshot with nested layers (format 2) is written even when nothing else changed;
  // it is not reported as a change of every component (diffSnapshots compares layers only when
  // both sides have them).
  const upgraded = next.source === "rest" && (previous?.format ?? 1) !== SNAPSHOT_FORMAT;
  const name = (id) => next.components[id]?.name ?? previous?.components?.[id]?.name ?? id;
  const lines = [
    `### Figma スナップショット（${next.source}）`,
    `部品 ${Object.keys(next.components).length} 件（うちライブラリ未公開 ${Object.values(next.components).filter((c) => c.published === false).length} 件）。前回からの変化: 追加 ${diff.added.length} / 削除 ${diff.removed.length} / 変更 ${diff.changed.length}（うち改名 ${diff.renamed.length}） / 入れ子のレイヤーの変更 ${diff.structure.length}`,
    ...(upgraded ? [`- 形式 ${previous?.format ?? 1} → ${SNAPSHOT_FORMAT}: 入れ子のレイヤーを記録し始めた（今回はレイヤーの変化を数えない）`] : []),
    ...diff.added.map((id) => `- 追加: ${name(id)} (${id})`),
    ...diff.removed.map((id) => `- 削除: ${name(id)} (${id})`),
    ...diff.changed.map((id) => `- 変更: ${name(id)} (${id})${diff.renamed.includes(id) ? `（名前: ${previous.components[id].name} → ${name(id)}）` : ""}`),
    ...diff.structure.map((id) => `- 入れ子のレイヤーの変更: ${name(id)} (${id})`),
  ];
  summary(lines.join("\n"));
  if (changed || upgraded || !previous) writeJson(snapshotPath, next);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed > 0 || !previous}\n`);
}

/**
 * Hourly check that replaces a webhook: compare the publish time of every published component
 * with the last run. Writes `changed=true|false` to GITHUB_OUTPUT; the workflow stops when false.
 */
async function pollCommand() {
  const token = process.env.FIGMA_TOKEN;
  const output = (v) => process.env.GITHUB_OUTPUT && fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${v}\n`);
  if (!token) {
    summary("::notice::FIGMA_TOKEN が無いので、公開の有無を確かめられません。照合は続けます。");
    return output(true);
  }
  const published = await fetchPublished({ fileKey: config.fileKey, token });
  const previous = readJson(publishIndexPath);
  const next = publishIndex(published);
  const names = Object.fromEntries(published.map((p) => [p.id, p.name]));
  const ids = new Set([...Object.keys(next), ...Object.keys(previous ?? {})]);
  const changed = [...ids].filter((id) => previous?.[id] !== next[id]);
  if (previous && !changed.length) {
    summary(`### 公開の確認\n前回から公開に変化はありません（公開済み ${published.length} 件）。`);
    return output(false);
  }
  const label = (id) => (!(id in next) ? "公開をやめた" : !previous?.[id] ? "新しく公開" : "公開し直した");
  summary(
    [
      "### 公開の確認",
      previous ? `前回から ${changed.length} 件の公開に変化があります。` : "初回の記録です。",
      ...(previous ? changed.slice(0, 50).map((id) => `- ${label(id)}: ${names[id] ?? id} (${id}) ${next[id] ?? ""}`) : []),
    ].join("\n"),
  );
  writeJson(publishIndexPath, next);
  output(true);
}

function checkAll() {
  // --snapshot <file>: check against another snapshot (e.g. a copy in /tmp), with --dry-run
  const snapshot = readJson(opt("snapshot") ? path.resolve(opt("snapshot")) : snapshotPath);
  if (!snapshot) throw new Error("スナップショットがありません。先に snapshot を実行してください。");
  const dirs = repoDirs();
  const platforms = {};
  for (const p of config.platforms) {
    if (!dirs[p.id] || !fs.existsSync(dirs[p.id])) {
      console.warn(`skip ${p.id}: repository not checked out`);
      continue;
    }
    const started = Date.now();
    platforms[p.id] = checkPlatform({ snapshot, manifest: buildManifest({ repoDir: dirs[p.id], platform: p, snapshot }) });
    console.warn(`${p.id}: ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  }
  return { snapshotSource: snapshot.source, snapshotFetchedAt: snapshot.fetchedAt, platforms };
}

function printReport(report, title) {
  const rows = Object.entries(report.platforms).map(([id, r]) => {
    const name = config.platforms.find((p) => p.id === id).name;
    return `| ${name} | ${r.counts.in_sync} | ${r.counts.drift} | ${r.counts.unmapped} | ${r.counts.orphan} |`;
  });
  const lines = [
    `### ${title}`,
    `| プラットフォーム | ${STATUS.in_sync} | ${STATUS.drift} | ${STATUS.unmapped} | ${STATUS.orphan} |`,
    "|---|---|---|---|---|",
    ...rows,
  ];
  for (const [id, r] of Object.entries(report.platforms)) {
    const drift = Object.entries(r.results).filter(([, x]) => x.status === "drift" || x.status === "orphan");
    if (r.unreadable?.length) lines.push("", `**${config.platforms.find((p) => p.id === id).name}: 読めないテンプレート**`, ...r.unreadable.map((u) => `- ${u.template}: ${u.error}`));
    if (!drift.length) continue;
    lines.push("", `**${config.platforms.find((p) => p.id === id).name}**`);
    for (const [nid, x] of drift) {
      lines.push(`- ${x.name} (${nid})`, ...describeIssues(x.issues).map((line) => `  - ${line}`));
    }
  }
  summary(lines.join("\n"));
}

function checkCommand() {
  const report = checkAll();
  report.checkedAt = new Date().toISOString();
  printReport(report, "Code Connect の照合結果");
  if (!flag("dry-run")) writeJson(reportPath, report);
}

/**
 * The baseline a pull request is compared with: the report and the snapshot as they are in the
 * base branch's commit, never in the PR's own tree (a PR could otherwise loosen its own gate by
 * editing sync/state/report.json or the snapshot).
 *   --baseline-ref <ref> / DS_SYNC_BASELINE_REF   e.g. origin/main
 *   --baseline-repo <dir> / DS_SYNC_BASELINE_REPO the git checkout holding sync/ (default: this one)
 * In GitHub Actions without a ref: origin/<GITHUB_BASE_REF> when the PR is in this repository,
 * origin/main of this checkout when it was checked out next to another repository's PR (RN / Swift).
 * A remote branch that is not fetched yet (shallow checkout) is fetched once, read-only.
 * Outside GitHub Actions without a ref, the working tree is used (with a warning).
 */
const git = (repo, ...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const toplevel = (dir) => {
  try {
    return git(dir, "rev-parse", "--show-toplevel").trim();
  } catch {
    return null;
  }
};

export function baselineRef({ repo, dir, env = process.env }) {
  if (env.DS_SYNC_BASELINE_REF) return env.DS_SYNC_BASELINE_REF;
  if (!env.GITHUB_ACTIONS) return null;
  const samePr = toplevel(repo) && toplevel(repo) === toplevel(dir);
  if (samePr && env.GITHUB_BASE_REF) return `origin/${env.GITHUB_BASE_REF}`;
  if (!samePr) return "origin/main";
  return null;
}

export function readBaseline({ ref, repo, platform, syncPath = "sync" }) {
  try {
    git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  } catch {
    const m = /^origin\/(.+)$/.exec(ref);
    if (!m) throw new Error(`基準のコミット ${ref} が ${repo} に無い`);
    git(repo, "fetch", "--no-tags", "--depth=1", "origin", `+refs/heads/${m[1]}:refs/remotes/origin/${m[1]}`);
  }
  const show = (rel) => JSON.parse(git(repo, "show", `${ref}:${syncPath}/${rel}`));
  return { report: show("state/report.json")?.platforms?.[platform], snapshot: show("state/figma-snapshot.json") };
}

function prCheckCommand() {
  const id = opt("platform");
  const p = config.platforms.find((x) => x.id === id);
  if (!p) throw new Error(`unknown platform ${id}`);
  const repoDir = path.resolve(opt("dir", "."));
  const repo = path.resolve(opt("baseline-repo", process.env.DS_SYNC_BASELINE_REPO ?? path.resolve(here, "..")));
  const ref = opt("baseline-ref") ?? baselineRef({ repo, dir: repoDir });
  let baseline;
  let snapshot;
  if (ref) {
    ({ report: baseline, snapshot } = readBaseline({ ref, repo, platform: id }));
    summary(`基準: ${ref} の sync/state（${repo}）`);
  } else if (process.env.GITHUB_ACTIONS) {
    throw new Error("基準のコミットが指定されていない（--baseline-ref か DS_SYNC_BASELINE_REF に、ベースブランチを渡す。GITHUB_BASE_REF も無い）");
  } else {
    console.warn("::warning::--baseline-ref が無いので、作業ツリーの sync/state を基準にします（手元での確認用）");
    baseline = readJson(reportPath)?.platforms?.[id];
    snapshot = readJson(snapshotPath);
  }
  const current = checkPlatform({ snapshot, manifest: buildManifest({ repoDir, platform: p, snapshot }) });
  const fresh = regressions(baseline, current);
  printReport({ platforms: { [id]: current } }, `${p.name}: この PR の時点の照合結果`);
  if (fresh.length) {
    summary(
      ["", "#### main より増えた不一致", ...fresh.flatMap((f) => [`- ${f.name} (${f.id})`, ...describeIssues(f.issues).map((line) => `  - ${line}`)])].join("\n"),
    );
    process.exitCode = 1;
  } else summary("\nmain より増えた不一致はありません。");
}

/** `figma connect parse` output vs the repository: what will be published is what ds-sync checks. */
function parseCheckCommand() {
  const id = opt("platform");
  const p = config.platforms.find((x) => x.id === id);
  if (!p) throw new Error(`unknown platform ${id}`);
  const repoDir = path.resolve(opt("dir", "."));
  const parsedPath = path.resolve(opt("parsed", path.join(repoDir, ".code-connect", "parsed.json")));
  const docs = readJson(parsedPath);
  if (!Array.isArray(docs)) throw new Error(`parse の結果が読めない: ${parsedPath}`);
  const { problems, counts } = checkParsed({ docs, manifest: collectTemplates({ repoDir, platform: p }), platform: p, fileKey: config.fileKey, repoDir });
  summary(`### ${p.name}: 公開される接続の確認\nparse ${counts.docs} 件（テンプレート ${counts.templates} 本、アイコン ${counts.icons} 件）`);
  if (problems.length) {
    summary(problems.map((x) => `- ${x}`).join("\n"));
    process.exitCode = 1;
  } else summary("問題なし");
}

const commands = {
  "parse-check": parseCheckCommand,
  poll: pollCommand,
  snapshot: snapshotCommand,
  check: checkCommand,
  "pr-check": prCheckCommand,
  notion: async () => (await import("./lib/notion.mjs")).syncNotion({ config, report: readJson(reportPath) }),
  issues: async () =>
    (await import("./lib/issues.mjs")).syncIssues({ config, report: readJson(reportPath), only: opt("platform") }),
};

// Run as a command (not when a test imports readBaseline).
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  if (!commands[command]) {
    console.error(`usage: ds-sync <${Object.keys(commands).join("|")}> [options]`);
    process.exit(2);
  }
  await commands[command]();
}
