// Open, update and close one GitHub issue per drifted component per platform repository.
// The marker in the body makes this idempotent: the same mismatch never opens a second issue.
import { describeIssues } from "./check.mjs";

const LABEL = "ds-sync";

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.DS_SYNC_GITHUB_TOKEN || process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && res.status !== 422) throw new Error(`GitHub ${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const marker = (platform, id) => `<!-- ds-sync:${platform}:${id} -->`;

function body({ config, platform, id, result }) {
  if (result.allowlistKey !== undefined) {
    // A row for an allowlist key that names no component (check.mjs)
    return [
      marker(platform.id, id),
      `<!-- ds-sync-fingerprint:${result.fingerprint ?? ""} -->`,
      `許容リスト \`${platform.allowlist ?? "ds-sync.allow.json"}\` のキー **${result.allowlistKey}** が、どの部品にも当たりません。`,
      "",
      "### 不一致",
      ...describeIssues(result.issues).map((line) => `- ${line}`),
      "",
      "### 直し方",
      "- 部品名（Figma の名前・テンプレートの component 名・ノード ID のどれか）に直すか、要らなければ消す",
      "",
      "この Issue は ds-sync が自動で作りました。キーが部品に当たるようになると自動で閉じます。",
    ].join("\n");
  }
  const url = `${config.fileUrl}?node-id=${id.replace(":", "-")}`;
  return [
    marker(platform.id, id),
    `<!-- ds-sync-fingerprint:${result.fingerprint ?? ""} -->`,
    `Figma の **${result.name}** と、このリポジトリの Code Connect テンプレートが合っていません。`,
    "",
    `- Figma: ${url}`,
    `- テンプレート: \`${result.template ?? "(なし)"}\``,
    "",
    "### 不一致",
    ...describeIssues(result.issues).map((line) => `- ${line}`),
    "",
    "### 直し方",
    "- テンプレートを Figma に合わせる（値の対応を足す・名前を直す）",
    `- 意図した差分なら \`${platform.allowlist ?? "ds-sync.allow.json"}\` に理由と一緒に書く`,
    "",
    "この Issue は ds-sync が自動で作りました。テンプレートが一致すると自動で閉じます。",
  ].join("\n");
}

export async function syncIssues({ config, report, only }) {
  if (!process.env.DS_SYNC_GITHUB_TOKEN && !process.env.GITHUB_TOKEN) {
    console.log("::notice::GitHub のトークンが無いので Issue の同期を飛ばします。");
    return;
  }
  // Without the cross-repository token, GITHUB_TOKEN can only write to the repository it runs in.
  const ownOnly = !process.env.DS_SYNC_GITHUB_TOKEN && process.env.GITHUB_REPOSITORY;
  for (const platform of config.platforms) {
    if (only && platform.id !== only) continue;
    if (ownOnly && platform.repo.toLowerCase() !== ownOnly.toLowerCase()) {
      console.log(`::notice::DS_SYNC_GITHUB_TOKEN が無いので ${platform.repo} への起票を飛ばします。`);
      continue;
    }
    const r = report.platforms[platform.id];
    if (!r) continue;
    const open = [];
    for (let page = 1; ; page++) {
      const batch = await gh("GET", `/repos/${platform.repo}/issues?state=open&labels=${LABEL}&per_page=100&page=${page}`);
      open.push(...batch);
      if (batch.length < 100) break;
    }
    const byMarker = new Map(open.map((i) => [/<!-- ds-sync:(.+?) -->/.exec(i.body ?? "")?.[1], i]));
    let opened = 0, edited = 0, closed = 0;
    for (const [id, result] of Object.entries(r.results)) {
      const existing = byMarker.get(`${platform.id}:${id}`);
      const drifting = result.status === "drift" || result.status === "orphan";
      if (drifting && !existing) {
        await gh("POST", `/repos/${platform.repo}/issues`, {
          title: result.allowlistKey !== undefined ? `[ds-sync] ${result.name}: どの部品にも当たらない` : `[ds-sync] ${result.name}: Code Connect テンプレートが Figma と不一致`,
          body: body({ config, platform, id, result }),
          labels: [LABEL, "ready-for-agent"],
        });
        opened++;
      } else if (drifting && existing && !existing.body.includes(`ds-sync-fingerprint:${result.fingerprint}`)) {
        await gh("PATCH", `/repos/${platform.repo}/issues/${existing.number}`, { body: body({ config, platform, id, result }) });
        edited++;
      } else if (!drifting && existing) {
        await gh("POST", `/repos/${platform.repo}/issues/${existing.number}/comments`, { body: "Figma とテンプレートが一致したので閉じます（ds-sync）。" });
        await gh("PATCH", `/repos/${platform.repo}/issues/${existing.number}`, { state: "closed", state_reason: "completed" });
        closed++;
      }
    }
    // A row for an allowlist key exists only while the key is wrong: close its issue once it is gone.
    for (const [m, existing] of byMarker) {
      if (!m?.startsWith(`${platform.id}:allowlist:`) || r.results[m.slice(platform.id.length + 1)]) continue;
      await gh("POST", `/repos/${platform.repo}/issues/${existing.number}/comments`, { body: "許容リストのキーが直ったので閉じます（ds-sync）。" });
      await gh("PATCH", `/repos/${platform.repo}/issues/${existing.number}`, { state: "closed", state_reason: "completed" });
      closed++;
    }
    console.log(`${platform.repo}: 起票 ${opened} / 更新 ${edited} / 解決 ${closed}`);
  }
}
