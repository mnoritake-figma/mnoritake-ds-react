// url=<FIGMA_INPUTS_RADIO_GROUP>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Radio/Radio.tsx
// component=RadioGroup

import figma from "figma";

const children = figma.properties.children(["Radio Field"]);
const instance = figma.selectedInstance;
const rp = figma.helpers.react.renderProp;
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

const selectedValues=figma.selectedInstance.findLayers(n=>n.type === "INSTANCE" && n.name === "Radio Field").flatMap(n=>{
 if(n.type !== "INSTANCE") return [];
 const props=n.executeTemplate().metadata?.props;
 return props?.selected && typeof props.value === "string" ? [props.value] : [];
});

export default {
  id: "RadioGroup",
  imports: ['import { RadioGroup } from "primitives";'],
  example: figma.code`<RadioGroup${rp("defaultValue", selectedValues[0])}${rp("label", label)}${rp("description", description)}${rp("errorMessage", errorMessage)}>${children}</RadioGroup>`,
  metadata: { nestable: true },
};
