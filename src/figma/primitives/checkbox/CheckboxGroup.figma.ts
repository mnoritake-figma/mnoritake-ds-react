// url=<FIGMA_INPUTS_CHECKBOX_GROUP>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Checkbox/Checkbox.tsx
// component=CheckboxGroup

import figma from "figma";

const instance = figma.selectedInstance;
const rp = figma.helpers.react.renderProp;

const children = figma.properties.children(["Checkbox Field"]);
const label = instance.getBoolean("Has Label", {
  true: instance.getString("Label"),
  false: undefined,
});
const description = instance.getBoolean("Has Description", {
  true: instance.getString("Description"),
  false: undefined,
});
const errorMessage = instance.getBoolean("Has Error", {
  true: instance.getString("Error"),
  false: undefined,
});

export default {
  id: "CheckboxGroup",
  imports: ['import { CheckboxGroup } from "primitives";'],
  example: figma.code`<CheckboxGroup${rp("label", label)}${rp("description", description)}${rp("errorMessage", errorMessage)}>${children}</CheckboxGroup>`,
  metadata: { nestable: true },
};
