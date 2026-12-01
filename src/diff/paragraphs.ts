// Paragraph tokens for restoring parts of a note byte for byte.

/** Paragraphs with the blank lines after them, so joining them gives the text back exactly. */
export function paragraphTokens(text: string): string[] {
  const lines = text.split(/(?<=\n)/);
  const tokens: string[] = [];
  let token = "";
  let blankSeen = false;
  for (const line of lines) {
    const blank = line.trim() === "";
    if (!blank && blankSeen && token) {
      tokens.push(token);
      token = "";
    }
    token += line;
    blankSeen = blank;
  }
  if (token) tokens.push(token);
  return tokens;
}

/**
 * Put a restored part between the paragraphs around it, byte for byte. A separator is added only
 * where two paragraphs would otherwise run together, in the note's own line ending; nothing is trimmed.
 */
export function joinParagraphs(before: string, middle: string, after: string, currentText: string): string {
  const newline = currentText.includes("\r\n") ? "\r\n" : "\n";
  const endsWithBlankLine = (text: string) => /(?:\r?\n)[ \t]*\r?\n$/.test(text);
  const hasWords = (text: string) => text.trim() !== "";
  let head = before;
  let body = middle;
  // A restored paragraph right after a paragraph with no blank line under it (the end of the note).
  if (hasWords(head) && hasWords(body) && !endsWithBlankLine(head)) head += head.endsWith("\n") ? newline : newline + newline;
  // A restored paragraph right before another paragraph.
  if (hasWords(body) && hasWords(after) && !endsWithBlankLine(body) && !/^[ \t]*\r?\n/.test(after)) {
    body += body.endsWith("\n") ? newline : newline + newline;
  }
  return head + body + after;
}
