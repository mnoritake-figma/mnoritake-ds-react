// url=https://www.figma.com/design/FIXTURE?node-id=1-1
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 形 1: rp(getEnum(…)) を変数に入れずに直書き
import figma from "figma"

const instance = figma.selectedInstance
const rp = figma.helpers.react.renderProp

export default {
  id: "Badge",
  example: figma.code`<Badge ${rp("size", instance.getEnum("Size", { Small: "small", Large: "large" }))} label="Badge" icon="star" tone="info" dismissLabel="Close" testID="badge" />`,
}
