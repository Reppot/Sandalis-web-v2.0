export const ASCII_FIELD = {
  cellWidth: 15,
  cellHeight: 19,
  glyphs: " .,:;=+<>/\\|{}[]()01#@*",
  font: '11px "JetBrains Mono Variable", "Cascadia Mono", Consolas, monospace',
};

type AsciiScene = "workspace" | "companion" | "links" | "quiet";

const sceneAlpha = {
  workspace: "--ascii-alpha",
  companion: "--ascii-alpha-companion",
  links: "--ascii-alpha-links",
  quiet: "--ascii-alpha-quiet",
} as const;

export function readAsciiPalette(root: HTMLElement, scene: AsciiScene) {
  const style = getComputedStyle(root);
  return {
    rgb: style.getPropertyValue("--ascii-rgb").trim(),
    alpha: Number(style.getPropertyValue(sceneAlpha[scene])) * Number(style.getPropertyValue("--ascii-intensity")),
  };
}
