import { readStored, writeStored } from "@/lib/browserStorage";

export const TOMBSTONES_STORAGE_KEY = "landict.cloud.tombstones.v1";

export type SyncTombstones = {
  /** Lowercased vocabulary word -> ISO timestamp when deleted. */
  vocabulary: Record<string, string>;
  /** Reading annotation ID -> ISO timestamp when deleted. */
  annotations: Record<string, string>;
  /** ISO timestamp when query history was last cleared. */
  historyClearedAt: string | null;
};

export const EMPTY_TOMBSTONES: SyncTombstones = {
  vocabulary: {},
  annotations: {},
  historyClearedAt: null,
};

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).every((item) => typeof item === "string");
}

function isSyncTombstones(value: unknown): value is Partial<SyncTombstones> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<SyncTombstones>;
  if (candidate.vocabulary !== undefined && !isStringRecord(candidate.vocabulary)) return false;
  if (candidate.annotations !== undefined && !isStringRecord(candidate.annotations)) return false;
  if (candidate.historyClearedAt !== undefined && candidate.historyClearedAt !== null && typeof candidate.historyClearedAt !== "string") return false;
  return true;
}

export function readSyncTombstones(): SyncTombstones {
  const stored = readStored<Partial<SyncTombstones>>(TOMBSTONES_STORAGE_KEY, EMPTY_TOMBSTONES, isSyncTombstones);
  return {
    vocabulary: { ...(stored.vocabulary ?? {}) },
    annotations: { ...(stored.annotations ?? {}) },
    historyClearedAt: typeof stored.historyClearedAt === "string" ? stored.historyClearedAt : null,
  };
}

export function writeSyncTombstones(tombstones: SyncTombstones): void {
  writeStored(TOMBSTONES_STORAGE_KEY, tombstones);
}

export function recordVocabularyDeletion(word: string, now = new Date()): void {
  const normalized = word.trim().toLowerCase();
  if (!normalized) return;
  const current = readSyncTombstones();
  current.vocabulary[normalized] = now.toISOString();
  writeSyncTombstones(current);
}

export function clearVocabularyDeletion(word: string): void {
  const normalized = word.trim().toLowerCase();
  if (!normalized) return;
  const current = readSyncTombstones();
  if (!(normalized in current.vocabulary)) return;
  delete current.vocabulary[normalized];
  writeSyncTombstones(current);
}

export function recordAnnotationDeletion(annotationId: string, now = new Date()): void {
  const id = annotationId.trim();
  if (!id) return;
  const current = readSyncTombstones();
  current.annotations[id] = now.toISOString();
  writeSyncTombstones(current);
}

export function recordHistoryClear(now = new Date()): void {
  const current = readSyncTombstones();
  current.historyClearedAt = now.toISOString();
  writeSyncTombstones(current);
}

export function mergeSyncTombstones(local: SyncTombstones, remote?: Partial<SyncTombstones>): SyncTombstones {
  const mergedVocab: Record<string, string> = { ...(remote?.vocabulary ?? {}) };
  for (const [word, deletedAt] of Object.entries(local.vocabulary)) {
    const existing = mergedVocab[word];
    if (!existing || deletedAt.localeCompare(existing) > 0) {
      mergedVocab[word] = deletedAt;
    }
  }

  const mergedAnnotations: Record<string, string> = { ...(remote?.annotations ?? {}) };
  for (const [id, deletedAt] of Object.entries(local.annotations)) {
    const existing = mergedAnnotations[id];
    if (!existing || deletedAt.localeCompare(existing) > 0) {
      mergedAnnotations[id] = deletedAt;
    }
  }

  const remoteCleared = typeof remote?.historyClearedAt === "string" ? remote.historyClearedAt : null;
  const historyClearedAt = local.historyClearedAt && remoteCleared
    ? (local.historyClearedAt.localeCompare(remoteCleared) >= 0 ? local.historyClearedAt : remoteCleared)
    : (local.historyClearedAt ?? remoteCleared);

  return {
    vocabulary: mergedVocab,
    annotations: mergedAnnotations,
    historyClearedAt,
  };
}
