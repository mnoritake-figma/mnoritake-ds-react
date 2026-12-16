// url=https://www.figma.com/design/FIXTURE?node-id=1-6
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 形 6: {...} の展開。オブジェクトリテラルの展開は中身を読み、変数の展開は読めない（必須は判定しない）
import figma from "figma"

const instance = figma.selectedInstance
const size = instance.getEnum("Size", { Small: "small", Medium: "medium" })

export default {
  id: "Badge",
  example: instance.getBoolean("Opaque")
    ? figma.code`<Badge {...props} />`
    : figma.code`<Badge {...{ size: "${size}", label: "Badge", icon: "star", tone: "info", dismissLabel: "Close", testID: "badge" }} />`,
}
