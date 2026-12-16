// Fixture components for sync/test/run-templates.mjs. No React import: the TypeScript checker
// only needs the props types, and JSX is never compiled here.
export type BadgeProps = {
  size?: "small" | "medium";
  label: string;
  icon: string;
  tone: "info" | "danger";
  dismissLabel: string;
  onDismiss?: () => void;
  testID?: string;
};
export function Badge(props: BadgeProps): null {
  return null;
}

// A union of props types (link or button): the template calls one member.
export type ActionProps = ({ href: string; target?: "_blank" | "_self" } | { onPress: () => void; type?: "button" | "submit" }) & { label: string };
export function Action(props: ActionProps): null {
  return null;
}
