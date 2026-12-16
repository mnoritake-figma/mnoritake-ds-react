// What the official CLI will publish (`figma connect parse` output) against what ds-sync read from
// the repository: same connections, no duplicates, the right file, label and sources. Language-
// agnostic, so every platform uses this one check instead of its own script.
import fs from "node:fs";
import path from "node:path";
import { sourcePath } from "./code/index.mjs";

const nodeIdOf = (url) => {
  try {
    return new URL(url).searchParams.get("node-id")?.replace("-", ":") ?? null;
  } catch {
    return null;
  }
};

/**
 * docs: parse output (array). manifest: buildManifest() of the same repository.
 * Returns { problems: [string], counts: { docs, templates, icons } }.
 */
export function checkParsed({ docs, manifest, platform, fileKey, repoDir }) {
  const config = JSON.parse(fs.readFileSync(path.join(repoDir, platform.figmaConfig ?? "figma.config.json"), "utf8")).codeConnect;
  const problems = [];
  const add = (p) => problems.length < 50 && problems.push(p);
  const templates = Object.keys(manifest.templates).length;
  const expected = templates + manifest.iconConnections;
  if (docs.length !== expected) add(`接続の数が合わない: parse ${docs.length} 件 / テンプレート ${templates} 本 + アイコン ${manifest.iconConnections} 件 = ${expected}`);

  const seen = new Map();
  const ownRepo = (platform.repo ?? "").toLowerCase();
  for (const d of docs) {
    const id = nodeIdOf(d.figmaNode);
    const where = `${d.component ?? "?"} (${id ?? d.figmaNode})`;
    if (!d.figmaNode?.includes(`/${fileKey}`)) add(`${where}: 別の Figma ファイルを指している`);
    if (id && seen.has(id)) add(`${where}: 同じノードへの接続が重複している（${seen.get(id)} と）`);
    if (id) seen.set(id, d.component ?? "?");
    if (config.label && d.label !== config.label) add(`${where}: ラベルが ${d.label}（設定は ${config.label}）`);
    if (config.language && d.language !== config.language) add(`${where}: 言語が ${d.language}（設定は ${config.language}）`);
    if (!d.templateData?.isParserless) add(`${where}: テンプレート方式（パーサー不使用）になっていない`);
    if (d.source?.toLowerCase().includes(`github.com/${ownRepo}/`) && !fs.existsSync(sourcePath(repoDir, d.source))) add(`${where}: リンク先のファイルが無い（${d.source.split("/blob/")[1]?.replace(/^[^/]+\//, "")}）`);
    // ds-sync runs the JavaScript its own copy of the CLI produces: it must be what gets published.
    const t = id && manifest.templates[id];
    if (t?.js !== undefined && typeof d.template === "string" && d.template !== t.js) add(`${where}: ds-sync が実行したテンプレートと、公開されるテンプレートが違う（CLI のバージョン差: ds-sync ${manifest.cliVersion} / parse ${d.metadata?.cliVersion ?? "?"}）`);
  }
  for (const id of Object.keys(manifest.templates)) {
    if (!seen.has(id)) add(`${manifest.templates[id].template}: parse の結果に出てこない（公開されない）`);
  }
  return { problems, counts: { docs: docs.length, templates, icons: manifest.iconConnections } };
}
