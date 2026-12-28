import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const parts = ["apple-kit.css", "kit-pending.css", "core.css", "lab.css", "glass.css", "ap-signature.css"];

export function buildStyles() {
  const banner = "/* Built from src/styles/*.css by tools/build-styles.mjs. Edit the sources, not this file. */\n\n";
  const css = parts
    .map((name) => `/* ===== src/styles/${name} ===== */\n\n${readFileSync(resolve(root, "src/styles", name), "utf8").trimEnd()}\n`)
    .join("\n");
  writeFileSync(resolve(root, "styles.css"), banner + css);
  return css;
}

if (process.argv[1] === import.meta.filename) {
  const css = buildStyles();
  const important = (css.match(/!important/g) ?? []).length;
  console.log(`styles.css: ${css.split("\n").length} lines, ${important} !important`);
}
