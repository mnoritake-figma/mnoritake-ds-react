// url=<FIGMA_MENU_MENU_HEADING>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Menu/Menu.tsx
// component=MenuHeading

import figma from "figma"

const heading = figma.properties.children(["Text Strong"])
// Line Clamp (Figma: the heading text is truncated to max lines) → lineClamp. None means no clamp.
const lineClamp = figma.selectedInstance.getEnum("Line Clamp", { "None": undefined, "1": 1, "2": 2, "3": 3 })

export default {
  id: "MenuHeading",
  imports: ['import { MenuHeading } from "primitives";'],
  example: figma.code`<MenuHeading${figma.helpers.react.renderProp("lineClamp", lineClamp)}>${heading}</MenuHeading>`,
  metadata: { nestable: true },
}
