// url=<FIGMA_TEXT_TEXT_SMALL>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Text/Text.tsx
// component=TextSmall

import figma from "figma"

const instance = figma.selectedInstance
const text = instance.getString("Text")
// Line Clamp (Figma: text truncation + max lines) → lineClamp. None means no clamp (prop omitted).
const lineClamp = instance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })
// Line Height: Body is the code default (lineHeight = "body"), so only Single is written out.
const lineHeight = instance.getEnum("Line Height", { "Body": undefined, "Single": "single" })

export default {
  id: "TextSmall",
  imports: ['import { TextSmall } from "primitives";'],
  example: figma.code`<TextSmall${figma.helpers.react.renderProp("lineClamp", lineClamp)}${figma.helpers.react.renderProp("lineHeight", lineHeight)}>${text}</TextSmall>`,
  metadata: { nestable: true },
}
