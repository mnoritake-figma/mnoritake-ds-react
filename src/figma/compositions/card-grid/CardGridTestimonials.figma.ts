// url=<FIGMA_SECTIONS_CARD_GRID_TESTIMONIALS>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/layout/Section/Section.tsx
// component=Section

import figma from "figma"

const gap = figma.selectedInstance.getEnum("Platform", {"Desktop": "1200", "Mobile": "600"})
const padding = figma.selectedInstance.getEnum("Platform", {"Desktop": "1200", "Mobile": "600"})
// Section background. Subtle is the code default, so it is not written out.
const variant = figma.selectedInstance.getEnum("Variant", {"Subtle": undefined, "Neutral": "neutral", "Stroke": "stroke"})
const top = figma.properties.children(["Text Content Heading"])
const cards = renderSlot(figma.selectedInstance.getSlot("Card Grid")) ?? figma.properties.children(["Testimonial Card"])


// Older inherited slots may be present in metadata but unresolved by Code Connect.
// Prefer actual slot instances; fall back to the named children/text below.
function renderSlot(slot: ReturnType<typeof figma.selectedInstance.getSlot>) {
  if (!slot) return undefined;
  if (slot.connectedInstances?.length) return slot.connectedInstances.flatMap(n => n.type === "INSTANCE" ? n.executeTemplate().example : []);
  if (slot.some(section => section.type === "SLOT" || section.type === "ERROR")) return undefined;
  return slot;
}

export default {
  id: "CardGridTestimonials",
  imports: ['import { Flex, FlexItem, Section } from "layout";'],
  example: figma.code`<Section padding="${padding}"${figma.helpers.react.renderProp("variant", variant)}>
      <Flex container gap="1200" direction="column" alignSecondary="stretch">
        ${top}
        <FlexItem>
          <Flex wrap type="third" gap="${gap}">
            ${cards}
          </Flex>
        </FlexItem>
      </Flex>
    </Section>`,
  metadata: { nestable: true },
}
