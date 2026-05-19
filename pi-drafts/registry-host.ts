import type { DraftRegistry } from "../_lib";

const SHARED = Symbol.for("pi-extensions.draft-registry");

export function publishDraftRegistry(host: object, registry: DraftRegistry): void {
  (host as Record<symbol, unknown>)[SHARED] = registry;
}

export function readDraftRegistry(host: object): DraftRegistry | undefined {
  return (host as Record<symbol, unknown>)[SHARED] as DraftRegistry | undefined;
}
