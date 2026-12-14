// Cloudflare Worker: receives Figma's LIBRARY_PUBLISH webhook and forwards it to GitHub as a
// repository_dispatch, which starts the ds-sync workflow. It holds no state and does no checking
// of its own: the deterministic work happens in GitHub Actions.
//
// Secrets (wrangler secret put ...):
//   FIGMA_WEBHOOK_PASSCODE  the passcode given when the Figma webhook was registered
//   GITHUB_DISPATCH_TOKEN   fine-grained token, Contents: Read and write on GITHUB_REPO
// Vars (wrangler.toml): FIGMA_FILE_KEY, GITHUB_REPO

const names = (items) => (items ?? []).map((i) => i.name).slice(0, 50);

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") return new Response("ds-sync webhook relay", { status: 200 });

    let event;
    try {
      event = await request.json();
    } catch {
      return new Response("bad json", { status: 400 });
    }
    // Figma signs nothing; the passcode is the only proof that the call came from our webhook.
    if (event.passcode !== env.FIGMA_WEBHOOK_PASSCODE) return new Response("forbidden", { status: 403 });
    if (event.event_type === "PING") return new Response("pong", { status: 200 });
    if (event.event_type !== "LIBRARY_PUBLISH" || event.file_key !== env.FIGMA_FILE_KEY) {
      return new Response("ignored", { status: 200 });
    }

    const payload = {
      event_type: "figma_library_publish",
      client_payload: {
        file_key: event.file_key,
        description: event.description ?? "",
        triggered_by: event.triggered_by?.handle ?? "",
        timestamp: event.timestamp ?? "",
        // Shown in the run summary only. The workflow re-reads the whole library either way,
        // so a truncated list here never hides a change.
        components: {
          created: names(event.created_components),
          modified: names(event.modified_components),
          deleted: names(event.deleted_components),
        },
      },
    };

    // Answer Figma at once and dispatch afterwards: Figma retries when the reply is slow.
    ctx.waitUntil(
      fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "ds-sync-webhook-relay",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify(payload),
      }).then(async (res) => {
        if (!res.ok) console.error("dispatch failed", res.status, await res.text());
      }),
    );
    return new Response("accepted", { status: 200 });
  },
};
