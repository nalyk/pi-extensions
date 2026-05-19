import { mkdir, writeFile, readFile, readdir, rename } from "node:fs/promises";
import { join, basename } from "node:path";
import { randomUUID } from "node:crypto";

export interface PlanMeta {
  id: string;
  title: string;
  objective: string;
  createdAt: string;
  path: string;
}

export interface CreatePlanInput {
  title: string;
  objective: string;
  body: string;
}

export interface PlanStoreOptions {
  root: string;
}

export interface PlanStore {
  writePlan(input: CreatePlanInput): Promise<PlanMeta>;
  readPlan(id: string): Promise<string>;
  listActive(): Promise<PlanMeta[]>;
  archive(id: string): Promise<void>;
}

function todayIso(): string {
  const d = new Date();
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

function activeDir(root: string) { return join(root, "active"); }
function archiveDir(root: string) { return join(root, "archived"); }

export function createPlanStore(opts: PlanStoreOptions): PlanStore {
  const root = opts.root;

  async function ensureDirs() {
    await mkdir(activeDir(root), { recursive: true });
    await mkdir(archiveDir(root), { recursive: true });
  }

  async function writePlan(input: CreatePlanInput): Promise<PlanMeta> {
    await ensureDirs();
    const id = `${todayIso()}-${slugify(input.title)}-${randomUUID().slice(0, 8)}`;
    const path = join(activeDir(root), `${id}.md`);
    const header = `---\nid: ${id}\ntitle: ${JSON.stringify(input.title)}\nobjective: ${JSON.stringify(input.objective)}\ncreated: ${new Date().toISOString()}\n---\n\n`;
    const md = `${header}# Plan: ${input.title}\n\n## Objective\n${input.objective}\n\n${input.body}\n`;
    await writeFile(path, md, "utf8");
    return {
      id,
      title: input.title,
      objective: input.objective,
      createdAt: new Date().toISOString(),
      path,
    };
  }

  async function readPlan(id: string): Promise<string> {
    return readFile(join(activeDir(root), `${id}.md`), "utf8");
  }

  async function listActive(): Promise<PlanMeta[]> {
    await ensureDirs();
    const entries = await readdir(activeDir(root));
    const metas: PlanMeta[] = [];
    for (const f of entries) {
      if (!f.endsWith(".md")) continue;
      const id = basename(f, ".md");
      const body = await readFile(join(activeDir(root), f), "utf8");
      const titleMatch = body.match(/^title:\s*(.+)$/m);
      const objMatch = body.match(/^objective:\s*(.+)$/m);
      const createdMatch = body.match(/^created:\s*(.+)$/m);
      metas.push({
        id,
        title: titleMatch ? JSON.parse(titleMatch[1]) : id,
        objective: objMatch ? JSON.parse(objMatch[1]) : "",
        createdAt: createdMatch?.[1] ?? "",
        path: join(activeDir(root), f),
      });
    }
    return metas;
  }

  async function archive(id: string): Promise<void> {
    await ensureDirs();
    const from = join(activeDir(root), `${id}.md`);
    const to = join(archiveDir(root), `${id}.md`);
    await rename(from, to);
  }

  return { writePlan, readPlan, listActive, archive };
}
