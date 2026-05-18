import { promises as fs } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const attempts = 200;
  for (let i = 0; i < attempts; i++) {
    try {
      const handle = await fs.open(lockPath, "wx");
      try {
        await handle.writeFile(String(process.pid));
      } finally {
        await handle.close();
      }
      try {
        return await fn();
      } finally {
        await fs.unlink(lockPath).catch(() => {});
      }
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      // Check staleness
      try {
        const heldBy = parseInt(await fs.readFile(lockPath, "utf8"), 10);
        if (heldBy && !isAlive(heldBy)) {
          await fs.unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {/* lock file might disappear between exists check and read; loop again */}
      await sleep(20 + Math.random() * 40);
    }
  }
  throw new Error(`lock timeout: ${lockPath}`);
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
