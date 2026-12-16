// url=https://www.figma.com/design/FIXTURE?node-id=1-4
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 形 4: 入れ子の対応表の内側に undefined（Kind=Info かつ Level=High のときだけ tone が消える）
import figma from "figma"

const instance = figma.selectedInstance
const rp = figma.helpers.react.renderProp
const tone = instance.getEnum("Kind", {
  Info: instance.getEnum("Level", { Low: "info", High: undefined }),
  Error: "danger",
})

export default {
  id: "Badge",
  example: figma.code`<Badge label="Badge" icon="star" ${rp("tone", tone)} dismissLabel="Close" testID="badge" />`,
}
