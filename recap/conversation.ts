export function buildConversationText(lines: string[], maxChars: number): string {
  const joined = lines.join("\n");
  if (joined.length <= maxChars) return joined;
  const half = Math.floor(maxChars / 2) - 32;
  const head = joined.slice(0, half);
  const tail = joined.slice(joined.length - half);
  const droppedChars = joined.length - head.length - tail.length;
  return `${head}\n[... truncated ${droppedChars} chars from middle ...]\n${tail}`;
}
