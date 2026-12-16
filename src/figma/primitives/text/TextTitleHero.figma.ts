// url=<FIGMA_TEXT_TEXT_TITLE_HERO>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Text/Text.tsx
// component=TextTitleHero

import figma from "figma"

const instance = figma.selectedInstance
const text = instance.getString("Text")
// Line Clamp (Figma: text truncation + max lines) → lineClamp. None means no clamp (prop omitted).
const lineClamp = instance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })

export default {
  id: "TextTitleHero",
  imports: ['import { TextTitleHero } from "primitives";'],
  example: figma.code`<TextTitleHero${figma.helpers.react.renderProp("lineClamp", lineClamp)}>${text}</TextTitleHero>`,
  metadata: { nestable: true },
}
