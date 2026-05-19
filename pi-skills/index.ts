import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { discoverSkills, type DiscoveredSkill } from "./discover";

const SKILLS_ROOT = process.env.PI_SKILLS_ROOT ?? join(homedir(), ".pi", "agent", "skills");

let cachedSkills: DiscoveredSkill[] = [];

function formatSkillMap(skills: DiscoveredSkill[]): string {
  if (skills.length === 0) return "(no skills installed)";
  return [
    "Available skills (load with the Skill tool):",
    ...skills.map((s) => `- ${s.name}: ${s.description}`),
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async () => {
    cachedSkills = await discoverSkills(SKILLS_ROOT);
    if (cachedSkills.length > 0) {
      const text = formatSkillMap(cachedSkills);
      await pi.sendMessage(
        { customType: "skill-map", content: text, display: false },
        { triggerTurn: false, deliverAs: "nextTurn" },
      );
    }
  });

  pi.registerTool({
    name: "Skill",
    label: "Load skill",
    description: "Load the full body of an installed skill. Use only when the skill's description in the session-start skill-map matches the current task.",
    parameters: Type.Object({
      name: Type.String({ description: "The skill's name (lowercase-with-hyphens)." }),
    }),
    async execute(_id, params) {
      const skill = cachedSkills.find((s) => s.name === params.name);
      if (!skill) {
        return {
          content: [{ type: "text" as const, text: `Unknown skill: ${params.name}. Available: ${cachedSkills.map((s) => s.name).join(", ") || "(none)"}` }],
          details: { found: false, name: "", path: "" },
        };
      }
      const body = await readFile(skill.path, "utf8");
      return {
        content: [{ type: "text" as const, text: body }],
        details: { found: true, name: skill.name, path: skill.path },
      };
    },
  });

  pi.registerCommand("skills", {
    description: "List installed skills",
    handler: async (_args, ctx) => {
      const text = formatSkillMap(cachedSkills);
      if (ctx.hasUI) ctx.ui.notify(text, "info");
      else process.stdout.write(text + "\n");
    },
  });
}
