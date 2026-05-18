import { parseFactFile, type MemoryFact } from "./fact";

const FILE_RE = /<file\s+path="([^"]+)">\n([\s\S]*?)\n<\/file>/g;
const SAFE_NAME = /^[a-z0-9][a-z0-9-_]*\.md$/i;

export type ValidationResult =
  | { ok: true; facts: Array<{ path: string; fact: MemoryFact }> }
  | { ok: false; reason: string };

export function validateDreamOutput(text: string): ValidationResult {
  const out: Array<{ path: string; fact: MemoryFact }> = [];
  let match: RegExpExecArray | null;
  while ((match = FILE_RE.exec(text)) !== null) {
    const path = match[1];
    if (path.includes("/") || path.includes("\\") || path.includes("..") || !SAFE_NAME.test(path)) {
      return { ok: false, reason: `unsafe path: ${path}` };
    }
    const fact = parseFactFile(match[2]);
    if (!fact) return { ok: false, reason: `invalid frontmatter in ${path}` };
    out.push({ path, fact });
  }
  if (out.length === 0) return { ok: false, reason: "no <file> blocks found" };
  return { ok: true, facts: out };
}
