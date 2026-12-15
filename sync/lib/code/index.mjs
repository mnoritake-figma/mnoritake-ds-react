// One entry point for the code side of every platform. Each reader asks the language's own
// compiler (TypeScript checker, Swift symbol graph) for a component's API and returns the same
// shape, so the rules in check.mjs do not depend on the language:
//   { [templateId]: { status: "ok" | "missing" | "no-export" | "not-component" | "unresolved",
//                     props: { [argument]: Set<value> | null }, indexed, reason? } }
import path from "node:path";
import { readTypeScript } from "./typescript.mjs";
import { readSwiftSymbolGraph } from "./swift-symbolgraph.mjs";

const READERS = {
  typescript: (repoDir, targets) => readTypeScript(repoDir, targets),
  "swift-symbolgraph": (repoDir, targets, platform) => readSwiftSymbolGraph(repoDir, targets, platform),
};

export const codeCheckKinds = Object.keys(READERS);

/** Map a template's `source=` GitHub URL to a file in the repository checkout. */
export function sourcePath(repoDir, sourceUrl) {
  const m = /\/blob\/[^/]+\/(.+)$/.exec(sourceUrl ?? "");
  return m ? path.join(repoDir, m[1]) : null;
}

/** targets: [{ id, file, name }] where name is the component the template's example calls. */
export function readCodeApi(platform, repoDir, targets) {
  const reader = READERS[platform.codeCheck];
  if (!reader) throw new Error(`unknown codeCheck "${platform.codeCheck}" (known: ${codeCheckKinds.join(", ")})`);
  return reader(repoDir, targets, platform);
}
