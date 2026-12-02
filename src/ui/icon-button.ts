import { setIcon } from "obsidian";

/** A button with its icon before the text, both centred on one line. */
export function iconButton(parent: HTMLElement, text: string, icon: string, cls = ""): HTMLButtonElement {
  const button = parent.createEl("button", { cls: `git-note-history-icon-button ${cls}`.trim() });
  setIcon(button.createSpan({ cls: "git-note-history-icon-button-icon" }), icon);
  button.createSpan({ cls: "git-note-history-icon-button-text", text });
  button.setAttr("title", text);
  return button;
}
