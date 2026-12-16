// url=<FIGMA_INPUTS_TEXTAREA_FIELD>
// source=https://github.com/mnoritake-figma/mnoritake-ds-react/blob/main/src/ui/primitives/Textarea/Textarea.tsx
// component=TextareaField

import figma from "figma";

const instance = figma.selectedInstance;
const hasLabel = instance.getBoolean("Has Label");

const rp = figma.helpers.react.renderProp;

// TextareaField takes isDisabled; the bare Textarea (no label) is the textarea element, which takes disabled.
const isDisabled = instance.getEnum("State", {"Default": false, "Error": false, "Disabled": true});
const value = instance.getEnum("Value Type", {"Default": instance.getString("Value"), "Placeholder": undefined});
const placeholder = instance.getEnum("Value Type", {"Default": undefined, "Placeholder": instance.getString("Value")});
const errorMessage = hasLabel && instance.getBoolean("Has Error")
  ? instance.getEnum("State", {"Default": undefined, "Error": instance.getString("Error"), "Disabled": undefined})
  : undefined;
const label = hasLabel ? instance.getString("Label") : undefined;
const description = hasLabel
  ? instance.getBoolean("Has Description", {
      true: instance.getString("Description"),
      false: undefined,
    })
  : undefined;

// Resizable defaults to true in code (isResizable = true), so only the non-resizable state is written out.
const isResizable = instance.getBoolean("Resizable", {
  true: undefined,
  false: figma.helpers.react.identifier("false"),
});

const imports = hasLabel
  ? ['import { TextareaField } from "primitives";']
  : ['import { Textarea } from "primitives";'];

export default {
  id: "TextareaField",
  imports,
  example: figma.code`<${hasLabel ? "TextareaField" : "Textarea"}
      ${rp(hasLabel ? "isDisabled" : "disabled", isDisabled)}
      ${rp("errorMessage", errorMessage)}
      ${rp("label", label)}
      ${rp("description", description)}
      ${rp("defaultValue", value)}
      ${rp("placeholder", placeholder)}
      ${rp("isResizable", isResizable)}
    />`,
  metadata: { nestable: true },
};
