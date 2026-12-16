// url=<FIGMA_TEXT_TEXT>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Text/Text.tsx
// component=Text

import figma from "figma"

const instance = figma.selectedInstance
const text = instance.getString("Text")
// Line Clamp (Figma: text truncation + max lines) → lineClamp. None means no clamp (prop omitted).
const lineClamp = instance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })
// Line Height: Body is the code default (lineHeight = "body"), so only Single is written out.
const lineHeight = instance.getEnum("Line Height", { "Body": undefined, "Single": "single" })

export default {
  id: "Text",
  imports: ['import { Text } from "primitives";'],
  example: figma.code`<Text${figma.helpers.react.renderProp("lineClamp", lineClamp)}${figma.helpers.react.renderProp("lineHeight", lineHeight)}>${text}</Text>`,
  metadata: { nestable: true },
}
