export interface SkillMeta {
  name?: string;
  description?: string;
  model?: string;
}

export interface ParseResult {
  meta: SkillMeta;
  body: string;
}

const KNOWN_KEYS = new Set(["name", "description", "model"]);

export function parseFrontmatter(md: string): ParseResult {
  if (!md.startsWith("---\n") && !md.startsWith("---\r\n")) {
    return { meta: {}, body: md };
  }
  const end = md.indexOf("\n---", 4);
  if (end === -1) return { meta: {}, body: md };
  const fm = md.slice(4, end);
  const body = md.slice(end + 5);
  const meta: SkillMeta = {};
  const lines = fm.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
    if (!kv) { i++; continue; }
    const key = kv[1];
    let value = kv[2];
    if (value === "|" || value === ">") {
      // block scalar
      const collected: string[] = [];
      i++;
      while (i < lines.length && /^\s+/.test(lines[i])) {
        collected.push(lines[i].replace(/^\s+/, ""));
        i++;
      }
      value = collected.join(value === ">" ? " " : "\n");
    } else {
      i++;
    }
    if (KNOWN_KEYS.has(key)) {
      (meta as Record<string, string>)[key] = value.trim();
    }
  }
  return { meta, body };
}
