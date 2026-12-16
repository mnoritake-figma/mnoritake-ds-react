// url=https://www.figma.com/design/FIXTURE?node-id=1-2
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 形 2: 三項演算子で作った変数（cond ? getString("Label") : undefined）
import figma from "figma"

const instance = figma.selectedInstance
const rp = figma.helpers.react.renderProp
const label = instance.getBoolean("Has Label") ? instance.getString("Label") : undefined

export default {
  id: "Badge",
  example: figma.code`<Badge ${rp("label", label)} icon="star" tone="info" dismissLabel="Close" testID="badge" />`,
}
