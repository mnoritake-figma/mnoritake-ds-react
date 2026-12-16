// url=https://www.figma.com/design/FIXTURE?node-id=1-3
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 形 3: getBoolean の対応表に false キーが無い（false のときは undefined）
import figma from "figma"

const instance = figma.selectedInstance
const rp = figma.helpers.react.renderProp
const icon = instance.getBoolean("Has Icon", { true: "star" })

export default {
  id: "Badge",
  example: figma.code`<Badge label="Badge" ${rp("icon", icon)} tone="info" dismissLabel="Close" testID="badge" />`,
}
