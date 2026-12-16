// Write the report to a Notion database: one row per Figma component, one status column per
// platform. CI owns the machine columns only; 担当 and メモ are left for people to edit.
import { ALLOW_CATEGORIES, describeIssue, describeIssues, STATUS } from "./check.mjs";
import { hash } from "./figma.mjs";

const API = "https://api.notion.com/v1";
const VERSION = "2025-09-03";

async function call(method, path, body) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
        "Notion-Version": VERSION,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 2) * 1000));
      continue;
    }
    throw new Error(`Notion ${method} ${path} -> ${res.status} ${await res.text()}`);
  }
  throw new Error(`Notion ${method} ${path} -> gave up after retries`);
}

const text = (s) => ({ rich_text: s ? [{ type: "text", text: { content: s.slice(0, 1900) } }] : [] });
const plain = (prop) => (prop?.rich_text ?? prop?.title ?? []).map((t) => t.plain_text).join("");

/** The row CI wants for one component; also used to decide whether an update is needed. */
export function rowFor({ id, config, report, snapshot }) {
  const props = {};
  const details = [];
  const allowed = [];
  let name = snapshot?.components?.[id]?.name ?? id;
  for (const p of config.platforms) {
    const r = report.platforms[p.id]?.results?.[id];
    if (!r) continue;
    name = r.name ?? name;
    props[p.name] = STATUS[r.status];
    for (const line of [...describeIssues(r.issues ?? []), ...(r.notes ?? []).map(describeIssue)]) details.push(`${p.name}: ${line.replaceAll("`", "")}`);
    for (const a of r.allowed ?? [])
      allowed.push(a.side === "code" ? `${p.name}: コードの ${a.prop}（${ALLOW_CATEGORIES[a.category] ?? a.category}: ${a.reason}）` : `${p.name}: ${a.prop}（${a.reason}）`);
  }
  if (snapshot?.components?.[id]?.published === false) details.unshift("Figma: ライブラリに未公開（ファイルにはある）");
  const machine = { name, ...props, details, allowed, figmaHash: snapshot?.components?.[id]?.hash ?? "" };
  return { name, props, details, allowed, key: hash(machine) };
}

export async function syncNotion({ config, report }) {
  const dataSource = process.env.NOTION_DATA_SOURCE_ID;
  if (!process.env.NOTION_TOKEN || !dataSource) {
    console.log("::notice::NOTION_TOKEN か NOTION_DATA_SOURCE_ID が無いので Notion への書き出しを飛ばします。");
    return;
  }
  const { default: fs } = await import("node:fs");
  const { default: path } = await import("node:path");
  const snapshot = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "state", "figma-snapshot.json"), "utf8"));

  const existing = new Map();
  let cursor;
  do {
    const page = await call("POST", `/data_sources/${dataSource}/query`, { page_size: 100, start_cursor: cursor });
    for (const row of page.results) existing.set(plain(row.properties["Node ID"]), row);
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);

  const ids = new Set([...Object.keys(snapshot.components), ...Object.values(report.platforms).flatMap((r) => Object.keys(r.results))]);
  let created = 0, updated = 0, skipped = 0;
  for (const id of ids) {
    const row = rowFor({ id, config, report, snapshot });
    const current = existing.get(id);
    if (current && plain(current.properties["同期キー"]) === row.key) {
      skipped++;
      continue;
    }
    const properties = {
      名前: { title: [{ type: "text", text: { content: row.name } }] },
      "Node ID": text(id),
      Figma: { url: id.startsWith("allowlist:") ? null : `${config.fileUrl}?node-id=${id.replace(":", "-")}` },
      差分の内容: text(row.details.join("\n")),
      許容した差分: text(row.allowed.join("\n")),
      最終確認: { date: { start: report.checkedAt ?? new Date().toISOString() } },
      同期キー: text(row.key),
      ...Object.fromEntries(config.platforms.map((p) => [p.name, { select: row.props[p.name] ? { name: row.props[p.name] } : null }])),
    };
    if (current) {
      await call("PATCH", `/pages/${current.id}`, { properties });
      updated++;
    } else {
      await call("POST", "/pages", { parent: { type: "data_source_id", data_source_id: dataSource }, properties });
      created++;
    }
  }
  // Rows for allowlist keys that name no component exist only while the key is wrong.
  let removed = 0;
  for (const [id, row] of existing) {
    if (!id.startsWith("allowlist:") || ids.has(id)) continue;
    await call("PATCH", `/pages/${row.id}`, { in_trash: true });
    removed++;
  }
  console.log(`Notion: 追加 ${created} / 更新 ${updated} / 変化なし ${skipped} / 許容リストの行を片付け ${removed}`);
}
