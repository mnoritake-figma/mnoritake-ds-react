// url=<FIGMA_SECTIONS_HERO_NEWSLETTER>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/compositions/Sections/Heroes.tsx
// component=Hero

import figma from "figma"

const children = figma.properties.children([
  "Text Content Title",
  "Form Newsletter",
])

const padding=figma.selectedInstance.getEnum("Platform", {Desktop:"1600",Mobile:"600"});

export default {
  id: "HeroNewsletter",
  imports: ['import { Hero } from "compositions";'],
  example: figma.code`<Hero padding="${padding}" variant="subtle">${children}</Hero>`,
  metadata: { nestable: true },
}
