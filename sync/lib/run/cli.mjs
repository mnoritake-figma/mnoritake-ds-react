// The pieces of the official Code Connect CLI (@figma/code-connect, pinned in sync/package.json)
// that ds-sync reuses as they are, instead of re-implementing them:
//   - parseRawFile: reads a parserless template the way `figma connect parse` does (header
//     comments, documentUrlSubstitutions, TypeScript → JavaScript) and returns the exact JS
//     that Figma runs.
//   - the React helpers (`_fcc_renderReactProp` …) that back `figma.helpers.react.*`, as the
//     source string the CLI itself injects into templates (getParsedTemplateHelpersString).
// The package does not export these paths, so they are loaded by file from its dist folder.
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(require.resolve("@figma/code-connect")), "..");
const load = (rel) => require(path.join(dist, rel));

export const cliVersion = require(path.join(dist, "..", "package.json")).version;
const raw = load("connect/raw_templates.js");
const reactHelpers = load("react/parser_template_helpers.js");

/** `figma connect parse` for one parserless file: { figmaNode, component, source, template, language, label }. */
export function parseRawFile(file, config, dir) {
  return raw.parseRawFile(file, undefined, config, dir);
}

export const isRawTemplate = raw.isRawTemplate;

/** Source of the CLI's React helper functions (they refer to a global `figma`). */
export const reactHelpersSource = reactHelpers.getParsedTemplateHelpersString();

/**
 * figma.helpers.react.<name> → the CLI helper that implements it. The names follow the
 * `_fcc_` prefix convention of the CLI (renderProp ↔ _fcc_renderReactProp, …); the binding
 * itself lives on Figma's side and is not published, so this table is the one assumption here.
 */
export const REACT_HELPER_BINDINGS = {
  renderProp: "_fcc_renderReactProp",
  renderChildren: "_fcc_renderReactChildren",
  renderPropValue: "_fcc_renderPropValue",
  stringifyObject: "_fcc_stringifyObject",
  jsxElement: "_fcc_jsxElement",
  function: "_fcc_function",
  identifier: "_fcc_identifier",
  object: "_fcc_object",
  templateString: "_fcc_templateString",
  reactComponent: "_fcc_reactComponent",
  array: "_fcc_array",
  isReactComponentArray: "isReactComponentArray",
};
