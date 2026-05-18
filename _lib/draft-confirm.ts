export interface Draft<T = unknown> {
  token: string;
  kind: string;
  payload: T;
  createdAt: number;
}

export interface DraftRegistryOptions {
  ttlMs?: number;
}

export interface DraftRegistry {
  propose<T>(spec: { kind: string; payload: T }): string;
  peek<T>(token: string): Draft<T> | null;
  ratify<T>(token: string): Draft<T> | null;
  reject(token: string): void;
  pending(): readonly Draft[];
}

export function createDraftRegistry(opts: DraftRegistryOptions = {}): DraftRegistry {
  const ttl = opts.ttlMs ?? 10 * 60 * 1000;
  const drafts = new Map<string, Draft>();
  let counter = 0;

  function isExpired(d: Draft): boolean {
    return Date.now() - d.createdAt > ttl;
  }

  function gc(): void {
    for (const [k, v] of drafts) if (isExpired(v)) drafts.delete(k);
  }

  return {
    propose<T>(spec: { kind: string; payload: T }): string {
      gc();
      const token = `draft-${Date.now().toString(36)}-${(counter++).toString(36)}`;
      drafts.set(token, { token, kind: spec.kind, payload: spec.payload, createdAt: Date.now() });
      return token;
    },
    peek<T>(token: string): Draft<T> | null {
      gc();
      const d = drafts.get(token);
      return d && !isExpired(d) ? (d as Draft<T>) : null;
    },
    ratify<T>(token: string): Draft<T> | null {
      gc();
      const d = drafts.get(token);
      if (!d || isExpired(d)) return null;
      drafts.delete(token);
      return d as Draft<T>;
    },
    reject(token: string): void {
      drafts.delete(token);
    },
    pending(): readonly Draft[] {
      gc();
      return [...drafts.values()];
    },
  };
}
