// url=<FIGMA_BUTTONS_ICON_BUTTON_DANGER>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/IconButton/IconButton.tsx
// component=DestructiveIconButton

import figma from "figma";

const instance = figma.selectedInstance;
const rp = figma.helpers.react.renderProp;
const variant = instance.getEnum("Variant", {Primary:"danger-primary",Subtle:"danger-subtle"});
const icon = renderInstance(instance.getInstanceSwap("Icon"));
const isDisabled = instance.getEnum("State", {"Default": false, "Hover": false, "Disabled": true});
const size = instance.getEnum("Size", {"Medium": "medium", "Small": "small"});


function renderInstance(node: ReturnType<typeof figma.selectedInstance.getInstanceSwap>) {
  return node?.type === "INSTANCE" ? node.executeTemplate().example : undefined;
}

export default {
  id: "IconButtonDanger",
  imports: ['import { DestructiveIconButton } from "primitives";'],
  example: figma.code`<DestructiveIconButton
      aria-label="Write a nice description of the action."
      onPress={() => {}}
      ${rp("variant", variant)}
      ${rp("size", size)}
      ${rp("isDisabled", isDisabled)}
    >
      ${icon}
    </DestructiveIconButton>`,
  metadata: { nestable: true },
};
