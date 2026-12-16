// url=https://www.figma.com/design/FIXTURE?node-id=2-1
// source=https://github.com/example/fixture/blob/main/src/Badge.tsx
// component=Action
// union の props: リンク（href）として呼ぶ
import figma from "figma"

const instance = figma.selectedInstance

export default {
  id: "Action",
  example: figma.code`<Action href="/next" label="${instance.getString("Label")}" />`,
}
