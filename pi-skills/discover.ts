import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseFrontmatter } from "./frontmatter";

export interface DiscoveredSkill {
  name: string;
  description: string;
  path: string;
  model?: string;
}

export async function discoverSkills(root: string): Promise<DiscoveredSkill[]> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return [];
  }
  const result: DiscoveredSkill[] = [];
  for (const entry of entries) {
    const skillFile = join(root, entry, "SKILL.md");
    try {
      const st = await stat(skillFile);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    let md: string;
    try {
      md = await readFile(skillFile, "utf8");
    } catch {
      continue;
    }
    const { meta } = parseFrontmatter(md);
    if (!meta.name || !meta.description) continue;
    result.push({
      name: meta.name,
      description: meta.description,
      path: skillFile,
      model: meta.model,
    });
  }
  return result;
}
