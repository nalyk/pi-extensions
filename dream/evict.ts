export interface FactFileInfo {
  name: string;
  mtime: number;
  bytes: number;
}

export interface EvictionPolicy {
  maxTopics: number;
  maxTotalBytes: number;
}

export function selectEvictionVictims(files: FactFileInfo[], policy: EvictionPolicy): string[] {
  const sorted = [...files].sort((a, b) => a.mtime - b.mtime);
  const victims: string[] = [];
  let remainingTopics = sorted.length;
  let remainingBytes = sorted.reduce((s, f) => s + f.bytes, 0);
  for (const f of sorted) {
    if (remainingTopics <= policy.maxTopics && remainingBytes <= policy.maxTotalBytes) break;
    victims.push(f.name);
    remainingTopics--;
    remainingBytes -= f.bytes;
  }
  return victims;
}
