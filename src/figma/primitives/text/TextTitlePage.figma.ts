// url=<FIGMA_TEXT_TEXT_TITLE_PAGE>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Text/Text.tsx
// component=TextTitlePage

import figma from "figma"

const instance = figma.selectedInstance
const text = instance.getString("Text")
// Line Clamp (Figma: text truncation + max lines) → lineClamp. None means no clamp (prop omitted).
const lineClamp = instance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })

export default {
  id: "TextTitlePage",
  imports: ['import { TextTitlePage } from "primitives";'],
  example: figma.code`<TextTitlePage${figma.helpers.react.renderProp("lineClamp", lineClamp)}>${text}</TextTitlePage>`,
  metadata: { nestable: true },
}
