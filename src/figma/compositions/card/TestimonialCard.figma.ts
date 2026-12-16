// url=<FIGMA_CARDS_TESTIMONIAL_CARD>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/compositions/Cards/Cards.tsx
// component=TestimonialCard

import figma from "figma";

const instance = figma.selectedInstance;

const headingLayer = instance.findInstance("Text Heading");
const heading =
  headingLayer.type === "INSTANCE" ? headingLayer.getString("Text") : undefined;

const avatarLayer = instance.findInstance("Avatar Block");
const name =
  avatarLayer.type === "INSTANCE" ? avatarLayer.getString("Title") : undefined;
const username =
  avatarLayer.type === "INSTANCE"
    ? avatarLayer.getString("Description")
    : undefined;

// The Avatar inside the Avatar Block: Type=Initial shows its Initials, Type=Image shows a picture.
const avatarLayer2 =
  avatarLayer.type === "INSTANCE" ? avatarLayer.findInstance("Avatar") : undefined;
const avatarType =
  avatarLayer2?.type === "INSTANCE"
    ? avatarLayer2.getEnum("Type", { Initial: "initial", Image: "image" })
    : undefined;
const initials =
  avatarType === "initial" && avatarLayer2?.type === "INSTANCE"
    ? avatarLayer2.getString("Initials")
    : undefined;
const avatarProp = avatarType === "initial"
  ? figma.helpers.react.renderProp("initials", initials)
  : figma.code`src={placeholder}`;

export default {
  id: "TestimonialCard",
  imports: [
    'import { TestimonialCard } from "compositions";',
    ...(avatarType === "initial" ? [] : ['import { placeholder } from "images";']),
  ],
  example: figma.code`<TestimonialCard
      heading="${heading}"
      ${avatarProp}
      name="${name}"
      username="${username}"
    />`,
  metadata: { nestable: true },
};
