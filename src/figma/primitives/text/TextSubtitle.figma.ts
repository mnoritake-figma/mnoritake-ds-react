// url=<FIGMA_TEXT_TEXT_SUBTITLE>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Text/Text.tsx
// component=TextSubtitle

import figma from "figma"

const instance = figma.selectedInstance
const text = instance.getString("Text")
// Line Clamp (Figma: text truncation + max lines) → lineClamp. None means no clamp (prop omitted).
const lineClamp = instance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })

export default {
  id: "TextSubtitle",
  imports: ['import { TextSubtitle } from "primitives";'],
  example: figma.code`<TextSubtitle${figma.helpers.react.renderProp("lineClamp", lineClamp)}>${text}</TextSubtitle>`,
  metadata: { nestable: true },
}
