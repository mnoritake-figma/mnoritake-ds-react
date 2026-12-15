#!/usr/bin/env node
// ds-sync: deterministic drift check between the Figma library and the Code Connect templates
// of the React, SwiftUI and React Native repositories. See sync/README.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, describeIssue, regressions, STATUS } from "./lib/check.mjs";
import { diffSnapshots, fetchPublished, fetchSnapshot, publishIndex, snapshotFromCaptures } from "./lib/figma.mjs";
import { checkParsed } from "./lib/parse-check.mjs";
import { buildManifest } from "./lib/templates.mjs";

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
      .flatMap((p) => Object.keys(buildManifest({ repoDir: dirs[p.id], platform: p }).templates));
    next = await fetchSnapshot({ fileKey: config.fileKey, token, templateIds: [...new Set(templateIds)] });
  } else {
    summary("::notice::FIGMA_TOKEN が無いので、保存済みのスナップショットをそのまま使います。");
    return;
  }
  const diff = diffSnapshots(previous, next);
  const changed = diff.added.length + diff.removed.length + diff.changed.length;
  const name = (id) => next.components[id]?.name ?? previous?.components?.[id]?.name ?? id;
  const lines = [
    `### Figma スナップショット（${next.source}）`,
    `部品 ${Object.keys(next.components).length} 件（うちライブラリ未公開 ${Object.values(next.components).filter((c) => c.published === false).length} 件）。前回からの変化: 追加 ${diff.added.length} / 削除 ${diff.removed.length} / 変更 ${diff.changed.length}`,
    ...diff.added.map((id) => `- 追加: ${name(id)} (${id})`),
    ...diff.removed.map((id) => `- 削除: ${name(id)} (${id})`),
    ...diff.changed.map((id) => `- 変更: ${name(id)} (${id})`),
  ];
  summary(lines.join("\n"));
  if (changed || !previous) writeJson(snapshotPath, next);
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
  const snapshot = readJson(snapshotPath);
  if (!snapshot) throw new Error("スナップショットがありません。先に snapshot を実行してください。");
  const dirs = repoDirs();
  const platforms = {};
  for (const p of config.platforms) {
    if (!dirs[p.id] || !fs.existsSync(dirs[p.id])) {
      console.warn(`skip ${p.id}: repository not checked out`);
      continue;
    }
    platforms[p.id] = checkPlatform({ snapshot, manifest: buildManifest({ repoDir: dirs[p.id], platform: p }) });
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
    if (!drift.length) continue;
    lines.push("", `**${config.platforms.find((p) => p.id === id).name}**`);
    for (const [nid, x] of drift) {
      lines.push(`- ${x.name} (${nid})`, ...x.issues.map((i) => `  - ${describeIssue(i)}`));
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
 * Pull request gate for one platform: fail only when the PR adds a mismatch that the baseline
 * report (main) does not already have, so existing debt never blocks unrelated work.
 */
function prCheckCommand() {
  const id = opt("platform");
  const p = config.platforms.find((x) => x.id === id);
  if (!p) throw new Error(`unknown platform ${id}`);
  const snapshot = readJson(snapshotPath);
  const repoDir = path.resolve(opt("dir", "."));
  const current = checkPlatform({ snapshot, manifest: buildManifest({ repoDir, platform: p }) });
  const baseline = readJson(reportPath)?.platforms?.[id];
  const fresh = regressions(baseline, current);
  printReport({ platforms: { [id]: current } }, `${p.name}: この PR の時点の照合結果`);
  if (fresh.length) {
    summary(
      ["", "#### main より増えた不一致", ...fresh.flatMap((f) => [`- ${f.name} (${f.id})`, ...f.issues.map((i) => `  - ${describeIssue(i)}`)])].join("\n"),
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
  const { problems, counts } = checkParsed({ docs, manifest: buildManifest({ repoDir, platform: p }), platform: p, fileKey: config.fileKey, repoDir });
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

if (!commands[command]) {
  console.error(`usage: ds-sync <${Object.keys(commands).join("|")}> [options]`);
  process.exit(2);
}
await commands[command]();
