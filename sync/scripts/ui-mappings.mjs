#!/usr/bin/env node
// Run after `figma connect publish ... | tee publish.log` in each platform's publish workflow.
//   node sync/scripts/ui-mappings.mjs publish.log
// Needs GITHUB_TOKEN with issues: write and GITHUB_REPOSITORY (both set by GitHub Actions).
// No npm install needed: only Node built-ins.
import fs from "node:fs";
import { iconNodeIds, parseUiMappingWarning, syncUiMappingIssue } from "../lib/ui-mappings.mjs";

const [logFile] = process.argv.slice(2);
if (!logFile || !fs.existsSync(logFile)) {
  console.log("::notice::公開のログが無いので、画面で付けた接続の確認を飛ばします。");
  process.exit(0);
}
const log = fs.readFileSync(logFile, "utf8");
if (!/Successfully uploaded to Figma/.test(log)) {
  console.log("::notice::公開が成功していないので、画面で付けた接続の確認を飛ばします。");
  process.exit(0);
}
const label = /Using label "([^"]+)"/.exec(log)?.[1] ?? "default";
const found = parseUiMappingWarning(log);
const summary = (md) => process.env.GITHUB_STEP_SUMMARY && fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");

if (found?.nodes.length) {
  const msg = `Figma の画面で付けた「${label}」の接続が ${found.nodes.length} 件あり、テンプレートで上書きされませんでした。`;
  console.log(`::warning::${msg}`);
  summary(`### 画面で付けた接続\n${msg}\n${found.nodes.map((n) => `- ${n.name} (${n.nodeId})`).join("\n")}`);
} else {
  summary("### 画面で付けた接続\n公開を阻んだ接続はありません。");
}
const icons = await iconNodeIds(process.cwd());
const result = await syncUiMappingIssue({ repo: process.env.GITHUB_REPOSITORY, label, found, icons });
console.log(`Issue: ${result}`);
