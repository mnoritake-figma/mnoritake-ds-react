// url=https://www.figma.com/design/FIXTURE?node-id=3-1
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 実行できないテンプレート
import figma from "figma"

const instance = figma.selectedInstance
const size = instance.getEnum("Size", { Small: "small", Medium: "medium" })
if (size === "medium") throw new Error("boom")

export default {
  id: "Badge",
  example: figma.code`<Badge size="${size}" label="x" icon="x" tone="info" dismissLabel="x" testID="x" />`,
}
