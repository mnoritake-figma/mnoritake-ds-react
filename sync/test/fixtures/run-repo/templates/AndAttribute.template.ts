// url=https://www.figma.com/design/FIXTURE?node-id=1-5
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Badge
// 形 5: && で条件付きの属性（Dismissible が false だと dismissLabel を書かない）
import figma from "figma"

const instance = figma.selectedInstance

export default {
  id: "Badge",
  example: figma.code`<Badge label="Badge" icon="star" tone="info" testID="badge" ${instance.getBoolean("Dismissible") && figma.code`dismissLabel="Close" onDismiss={() => {}}`} />`,
}
