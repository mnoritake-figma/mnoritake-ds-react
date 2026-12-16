// url=<FIGMA_SECTIONS_PAGE_PRODUCT>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/layout/Section/Section.tsx
// component=Section

import figma from "figma"

const column = renderSlot(figma.selectedInstance.getSlot("Column"));
const textHeading = figma.properties.children(["Text Heading"])
const tagAndPrice = figma.properties.children(["Tag", "Text Price"])
const text = figma.properties.children(["Text"])
const fields = figma.properties.children(["Select Field"])
const button = figma.properties.children(["Button"])
const accordion = figma.properties.children(["Accordion"])
const padding = figma.selectedInstance.getEnum("Platform", {"Desktop": "1600", "Mobile": "600"})
// Section background. Subtle is the code default, so it is not written out.
const variant = figma.selectedInstance.getEnum("Variant", {"Subtle": undefined, "Neutral": "neutral", "Stroke": "stroke"})
const gap = figma.selectedInstance.getEnum("Platform", {"Desktop": "1200", "Mobile": "600"})


// Older inherited slots may be present in metadata but unresolved by Code Connect.
// Prefer actual slot instances; fall back to the named children/text below.
function renderSlot(slot: ReturnType<typeof figma.selectedInstance.getSlot>) {
  if (!slot) return undefined;
  if (slot.connectedInstances?.length) return slot.connectedInstances.flatMap(n => n.type === "INSTANCE" ? n.executeTemplate().example : []);
  if (slot.some(section => section.type === "SLOT" || section.type === "ERROR")) return undefined;
  return slot;
}

export default {
  id: "PageProduct",
  imports: [
    'import { Flex, FlexItem, Section } from "layout";',
    'import { placeholder } from "images";',
    'import { Image } from "primitives";',
  ],
  example: figma.code`<Section padding="${padding}"${figma.helpers.react.renderProp("variant", variant)}>
      <Flex container type="half" wrap gap="${gap}">
        <Image
          src={placeholder}
          alt="Always use image alt"
          size="large"
          aspectRatio="4-3"
        />
        <FlexItem size="half">
          <Flex direction="column" gap="600" alignSecondary="stretch">
            ${column ?? figma.code`${textHeading}
            <FlexItem>
              <Flex direction="column" gap="200">
                ${tagAndPrice}
              </Flex>
            </FlexItem>
            ${text}
            <FlexItem>
              <Flex wrap type="half" gap="200">
                ${fields}
              </Flex>
            </FlexItem>
            ${button}
            ${accordion}`}
          </Flex>
        </FlexItem>
      </Flex>
    </Section>`,
  metadata: { nestable: true },
}
