// Read the code example a template produced in one state, with public parsers:
//   JSX (React, React Native): TypeScript's own parser (createSourceFile, TSX)
//   Swift:                     tree-sitter-swift (the grammar GitHub and editors use)
// Only the outermost element / call counts: which component it is, the props (argument labels)
// written on it with their values, and whether it has children.
//
// Nested instances, slots and errors are printed as placeholders (FCC_INSTANCE …) before
// parsing; a value that contains one is "not a literal".
import { createRequire } from "node:module";
import ts from "typescript";

export const PLACEHOLDER = { INSTANCE: "FCC_INSTANCE", SLOT: "FCC_SLOT", ERROR: "FCC_ERROR" };
const MARK = /FCC_(INSTANCE|SLOT|ERROR)/;

/** Sections → text. JSX gets self-closing elements, Swift gets identifiers. */
export function renderSections(sections, language) {
  return sections
    .map((s) => {
      if (s.type === "CODE") return s.code;
      const name = PLACEHOLDER[s.type] ?? PLACEHOLDER.ERROR;
      return language === "swift" ? name : `<${name} />`;
    })
    .join("");
}

/**
 * { root, args: [{ prop, value }], children, spread, positional, trailingClosures, problems }
 * value: { kind: "literal", value } (string, number, boolean, or a Swift enum case as { case })
 *      | { kind: "absent" }  (`prop={undefined}` / `{null}` / `nil`: written but no value)
 *      | { kind: "expression" } (anything else: a function, JSX, a nested instance …)
 */
export function readOutput(text, language) {
  return language === "swift" ? readSwift(text) : readJsx(text);
}

// ── JSX ────────────────────────────────────────────────────────────────────────────────────
function literalOf(e) {
  while (e && ts.isParenthesizedExpression(e)) e = e.expression;
  if (!e) return { kind: "literal", value: true };
  if (ts.isStringLiteralLike(e)) return MARK.test(e.text) ? { kind: "expression" } : { kind: "literal", value: e.text };
  if (ts.isNumericLiteral(e)) return { kind: "literal", value: Number(e.text) };
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return { kind: "literal", value: -Number(e.operand.text) };
  if (e.kind === ts.SyntaxKind.TrueKeyword) return { kind: "literal", value: true };
  if (e.kind === ts.SyntaxKind.FalseKeyword) return { kind: "literal", value: false };
  if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined")) return { kind: "absent" };
  return { kind: "expression", function: ts.isArrowFunction(e) || ts.isFunctionExpression(e) };
}

function readJsx(text) {
  const sf = ts.createSourceFile("example.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const problems = (sf.parseDiagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  let e;
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st)) continue;
    e = st.expression;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    break;
  }
  const out = { root: null, args: [], children: false, spread: false, positional: 0, trailingClosures: 0, problems };
  if (!e || !(ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e))) {
    if (!problems.length) problems.push("コード例の先頭が JSX の要素ではない");
    return out;
  }
  if (ts.isJsxFragment(e)) {
    out.root = "<>";
    return out;
  }
  const open = ts.isJsxElement(e) ? e.openingElement : e;
  out.root = open.tagName.getText(sf);
  for (const a of open.attributes.properties) {
    if (ts.isJsxAttribute(a)) {
      const init = a.initializer;
      const value = !init ? { kind: "literal", value: true } : ts.isStringLiteral(init) ? literalOf(init) : literalOf(init.expression);
      out.args.push({ prop: a.name.getText(sf), value });
    } else if (ts.isJsxSpreadAttribute(a)) {
      // {...{ size: "small" }} is readable; {...props} is not
      let x = a.expression;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      if (!ts.isObjectLiteralExpression(x)) {
        out.spread = true;
        continue;
      }
      for (const p of x.properties) {
        const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null;
        if (ts.isPropertyAssignment(p) && name) out.args.push({ prop: name, value: literalOf(p.initializer), via: "spread" });
        else if (ts.isShorthandPropertyAssignment(p)) out.args.push({ prop: p.name.text, value: { kind: "expression" }, via: "spread" });
        else out.spread = true;
      }
    }
  }
  if (ts.isJsxElement(e)) {
    out.children = e.children.some((c) => {
      if (ts.isJsxText(c)) return !c.containsOnlyTriviaWhiteSpaces && c.text.trim() !== "";
      if (ts.isJsxExpression(c)) return !!c.expression;
      return true;
    });
  }
  return out;
}

// ── Swift ──────────────────────────────────────────────────────────────────────────────────
let swiftParser;
function parser() {
  if (!swiftParser) {
    const require = createRequire(import.meta.url);
    const Parser = require("tree-sitter");
    swiftParser = new Parser();
    swiftParser.setLanguage(require("tree-sitter-swift"));
  }
  return swiftParser;
}

const strip = (s) => s.replace(/`/g, "");

function swiftValue(node) {
  if (!node || node.text.trim() === "nil") return { kind: "absent" };
  if (MARK.test(node.text)) return { kind: "expression" };
  switch (node.type) {
    case "boolean_literal":
      return { kind: "literal", value: node.text === "true" };
    case "integer_literal":
    case "real_literal":
      return { kind: "literal", value: Number(node.text.replace(/_/g, "")) };
    case "line_string_literal": {
      if (node.namedChildren.some((c) => c.type === "interpolated_expression")) return { kind: "expression" };
      return { kind: "literal", value: node.namedChildren.map((c) => c.text).join("") };
    }
    case "prefix_expression": {
      // .warning / .`warning`: an enum case written with the implicit type
      const t = node.childForFieldName("target");
      if (node.text.trim().startsWith(".") && t?.type === "simple_identifier") return { kind: "literal", value: { case: strip(t.text) } };
      return { kind: "expression" };
    }
    default:
      return { kind: "expression" };
  }
}

function readSwift(text) {
  const tree = parser().parse(text);
  const out = { root: null, args: [], children: false, spread: false, positional: 0, trailingClosures: 0, problems: [] };
  if (tree.rootNode.hasError) out.problems.push("Swift として読めない（tree-sitter-swift の構文エラー）");
  let call = tree.rootNode.namedChildren.find((n) => n.type !== "comment");
  if (!call || call.type !== "call_expression") {
    if (!out.problems.length) out.problems.push("コード例の先頭が呼び出し式ではない");
    return out;
  }
  // PulseTag(…).padding(): modifiers wrap the call; the component is the innermost call
  for (;;) {
    const fn = call.namedChildren[0];
    const target = fn?.type === "navigation_expression" ? fn.childForFieldName("target") : null;
    if (target?.type === "call_expression") call = target;
    else break;
  }
  out.root = call.namedChildren[0].text.replace(/\s+/g, "");
  const suffix = call.namedChildren.find((n) => n.type === "call_suffix");
  for (const part of suffix?.namedChildren ?? []) {
    if (part.type === "lambda_literal") {
      out.trailingClosures++;
      continue;
    }
    if (part.type !== "value_arguments") continue;
    for (const arg of part.namedChildren) {
      if (arg.type !== "value_argument") continue;
      const label = arg.childForFieldName("name") ?? arg.childForFieldName("reference_specifier");
      if (!label) {
        out.positional++;
        continue;
      }
      const prop = strip(label.text.trim());
      let valueNode = arg.childForFieldName("value");
      // `nil` has no named node; anything after the colon that is not a value
      if (!valueNode) {
        const after = arg.text.slice(arg.text.indexOf(":") + 1).trim();
        if (after === "nil") {
          out.args.push({ prop, value: { kind: "absent" } });
          continue;
        }
        if (!after) {
          out.problems.push(`引数 ${prop}: に値が無い`);
          out.args.push({ prop, value: { kind: "absent" } });
          continue;
        }
      }
      out.args.push({ prop, value: swiftValue(valueNode) });
    }
  }
  return out;
}
