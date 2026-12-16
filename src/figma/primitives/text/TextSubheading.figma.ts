// url=<FIGMA_TEXT_TEXT_SUBHEADING>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Text/Text.tsx
// component=TextSubheading

import figma from "figma"

const instance = figma.selectedInstance
const text = instance.getString("Text")
// Line Clamp (Figma: text truncation + max lines) → lineClamp. None means no clamp (prop omitted).
const lineClamp = instance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })

export default {
  id: "TextSubheading",
  imports: ['import { TextSubheading } from "primitives";'],
  example: figma.code`<TextSubheading${figma.helpers.react.renderProp("lineClamp", lineClamp)}>${text}</TextSubheading>`,
  metadata: { nestable: true },
}
