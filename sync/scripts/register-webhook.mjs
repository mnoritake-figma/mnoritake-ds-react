#!/usr/bin/env node
// Register (or list) the Figma LIBRARY_PUBLISH webhook for the PULSE library file.
//
//   FIGMA_TOKEN=... node sync/scripts/register-webhook.mjs list
//   FIGMA_TOKEN=... FIGMA_WEBHOOK_PASSCODE=... node sync/scripts/register-webhook.mjs create https://<worker>.workers.dev
//
// The token needs the webhooks:write scope and the account needs "Can edit" on the file.
// A file-context webhook only fires for that file, so team admins are not required.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { fileKey } = JSON.parse(fs.readFileSync(path.join(here, "..", "platforms.json"), "utf8"));
const token = process.env.FIGMA_TOKEN;
if (!token) throw new Error("FIGMA_TOKEN is required");

const [command, endpoint] = process.argv.slice(2);
const headers = { "X-Figma-Token": token, "Content-Type": "application/json" };

if (command === "list") {
  const res = await fetch(`https://api.figma.com/v2/webhooks?context=file&context_id=${fileKey}`, { headers });
  console.log(JSON.stringify(await res.json(), null, 2));
} else if (command === "create") {
  if (!endpoint || !process.env.FIGMA_WEBHOOK_PASSCODE) throw new Error("endpoint and FIGMA_WEBHOOK_PASSCODE are required");
  const res = await fetch("https://api.figma.com/v2/webhooks", {
    method: "POST",
    headers,
    body: JSON.stringify({
      event_type: "LIBRARY_PUBLISH",
      context: "file",
      context_id: fileKey,
      endpoint,
      passcode: process.env.FIGMA_WEBHOOK_PASSCODE,
      description: "ds-sync: re-check Code Connect templates after each library publish",
    }),
  });
  console.log(res.status, JSON.stringify(await res.json(), null, 2));
} else {
  console.error("usage: register-webhook.mjs list | create <endpoint>");
  process.exit(2);
}
