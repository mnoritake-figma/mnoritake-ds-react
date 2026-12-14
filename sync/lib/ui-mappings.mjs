// Mappings made by hand in Figma's Code Connect UI win over templates: `figma connect publish`
// skips those nodes and only prints a warning. Read that warning from the publish log so the
// nodes Dev Mode still shows from the UI are visible, instead of silently diverging from the repo.

/**
 * Parse the CLI output. Returns { label, nodes: [{ name, url, nodeId }] }, or null when the
 * publish had no UI-created mappings in the way.
 */
export function parseUiMappingWarning(log) {
  const lines = log.split(/\r?\n/).map((l) => l.replace(/^.*?\t.*?\t/, "").replace(/^\S+Z /, "").trim());
  const start = lines.findIndex((l) => /already have UI-created Code Connect mappings/.test(l));
  if (start === -1) return null;
  const label = /for label "([^"]+)"/.exec(lines[start])?.[1] ?? null;
  const nodes = [];
  for (const line of lines.slice(start + 1)) {
    if (/^Re-run with --force/.test(line)) break;
    const m = /^->\s+(.+?)\s+(https:\/\/\S+)$/.exec(line);
    if (!m) continue;
    const nodeId = /node-id=([0-9]+)[-:]([0-9]+)/.exec(m[2]);
    nodes.push({ name: m[1], url: m[2], nodeId: nodeId ? `${nodeId[1]}:${nodeId[2]}` : null });
  }
  return { label, nodes };
}

const MARKER = (label) => `<!-- ds-sync:ui-mappings:${label} -->`;

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

/** Open or update one issue per label while UI mappings exist; close it once they are gone. */
/** Node ids connected through icon batch files (`*.figma.batch.json`) under a repository. */
export async function iconNodeIds(root) {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const ids = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".figma.batch.json")) {
        for (const c of JSON.parse(fs.readFileSync(full, "utf8")).components ?? []) {
          const m = /node-id=([0-9]+)[-:]([0-9]+)/.exec(c.url ?? "");
          if (m) ids.add(`${m[1]}:${m[2]}`);
        }
      }
    }
  };
  walk(root);
  return ids;
}

export async function syncUiMappingIssue({ repo, label, found, icons: iconIds = new Set() }) {
  const open = await gh("GET", `/repos/${repo}/issues?state=open&labels=ds-sync&per_page=100`);
  const existing = open.find((i) => (i.body ?? "").includes(MARKER(label)));
  if (!found?.nodes.length) {
    if (existing) {
      await gh("POST", `/repos/${repo}/issues/${existing.number}/comments`, { body: "公開で画面の接続に阻まれた部品は無くなったので閉じます（ds-sync）。" });
      await gh("PATCH", `/repos/${repo}/issues/${existing.number}`, { state: "closed", state_reason: "completed" });
    }
    return existing ? "closed" : "none";
  }
  // Icons are told apart by the batch files, not by name: "IconButton" is a component.
  const icons = found.nodes.filter((n) => iconIds.has(n.nodeId));
  const parts = found.nodes.filter((n) => !iconIds.has(n.nodeId));
  const body = [
    MARKER(label),
    `Figma の Code Connect の画面で付けた「${label}」の接続が ${found.nodes.length} 件あり、このリポジトリのテンプレートは公開されませんでした。`,
    "Dev Mode にはリポジトリではなく画面の接続が出ているので、ds-sync の照合結果と表示が食い違っています。",
    "",
    `### 部品（${parts.length} 件）`,
    ...parts.map((n) => `- [${n.name}](${n.url})`),
    "",
    `### アイコン（${icons.length} 件）`,
    icons.length ? `${icons.slice(0, 20).map((n) => n.name).join(", ")}${icons.length > 20 ? " ほか" : ""}` : "なし",
    "",
    "### 直し方",
    "- リポジトリを正にする：Actions の「Code Connect publish」を force にチェックを入れて手動実行する（画面の接続を上書きする）",
    "- 画面の接続を残す理由があるなら、その部品のテンプレートを消してこの Issue に理由を書く",
    "",
    "この Issue は公開のたびに ds-sync が更新し、画面の接続が無くなると自動で閉じます。",
  ].join("\n");
  if (existing) {
    await gh("PATCH", `/repos/${repo}/issues/${existing.number}`, { body });
    return "updated";
  }
  await gh("POST", `/repos/${repo}/issues`, {
    title: `[ds-sync] Figma の画面で付けた ${label} の接続が ${found.nodes.length} 件あり、テンプレートが公開されていない`,
    body,
    labels: ["ds-sync"],
  });
  return "opened";
}
