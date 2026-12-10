import { useCallback, useEffect, useState } from "react";

import { dispatchStorageEvent, readStored, writeStored } from "@/lib/browserStorage";
import {
  HISTORY_CHANGED_EVENT,
  HISTORY_LIMIT,
  HISTORY_STORAGE_KEY,
  listHistory,
  type HistoryEntry,
} from "@/features/history/historyStore";
import {
  LEARNING_CHANGED_EVENT,
  LEARNING_STORAGE_KEY,
  listLearningEvents,
  type LearningEvent,
} from "@/features/learning/learningStore";
import {
  READING_CHANGED_EVENT,
  READING_STORAGE_KEY,
  listReadingRecords,
  type ReadingAnnotation,
  type ReadingRecord,
} from "@/features/reading/readingStore";
import {
  DEFAULT_SETTINGS,
  SETTINGS_CHANGED_EVENT,
  SETTINGS_STORAGE_KEY,
  SETTINGS_UPDATED_AT_STORAGE_KEY,
  loadSettings,
  type Settings,
} from "@/features/settings/settingsStore";
import {
  STUDY_CHANGED_EVENT,
  STUDY_STORAGE_KEY,
  readProgress,
  type StudyProgress,
} from "@/features/study/studyStore";
import {
  VOCABULARY_CHANGED_EVENT,
  VOCABULARY_STORAGE_KEY,
  listVocabulary,
  normalizeVocabularyWord,
  type VocabularyEntry,
} from "@/features/vocabulary/vocabularyStore";
import {
  CLOUD_APP_ID,
  CloudApiError,
  clearCloudSession,
  cloudRequest,
  loadCloudSession,
} from "./cloudAuth";
import {
  EMPTY_TOMBSTONES,
  mergeSyncTombstones,
  readSyncTombstones,
  writeSyncTombstones,
  type SyncTombstones,
} from "./tombstones";

export const READING_POSITION_STORAGE_KEY = "landict.reading.position.v1";
export const CLOUD_SYNC_META_STORAGE_KEY = "landict.cloud.sync-meta.v1";
export const CLOUD_SYNC_CHANGED_EVENT = "landict:cloud-sync-changed";

const MAX_LEARNING_EVENTS = 500;

function getLocalDateKey(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export type ReadingPositionSnapshot = {
  pathname: "/reading" | "/reading/article";
  search: string;
  state: Record<string, unknown> | null;
  scrollTop?: number;
};

export type CloudSyncSnapshot = {
  schemaVersion: 1;
  updatedAt: string;
  settingsUpdatedAt?: string | null;
  settings: Settings;
  vocabulary: VocabularyEntry[];
  study: StudyProgress;
  reading: ReadingRecord[];
  history: HistoryEntry[];
  learning: LearningEvent[];
  readingPosition: ReadingPositionSnapshot | null;
  tombstones?: SyncTombstones;
};

export type CloudSyncStatus = "idle" | "syncing" | "error";

export type CloudSyncMeta = {
  lastSyncedAt: string | null;
  lastAutoSyncDate?: string | null;
  revision: number;
  status: CloudSyncStatus;
  lastError: string | null;
};

const DEFAULT_SYNC_META: CloudSyncMeta = {
  lastSyncedAt: null,
  lastAutoSyncDate: null,
  revision: 0,
  status: "idle",
  lastError: null,
};

let syncInFlight: Promise<CloudSyncMeta> | null = null;
let isSyncingNow = false;

function isSyncMeta(value: unknown): value is CloudSyncMeta {
  if (!value || typeof value !== "object") return false;
  const meta = value as Partial<CloudSyncMeta>;
  return (meta.lastSyncedAt === null || typeof meta.lastSyncedAt === "string")
    && typeof meta.revision === "number"
    && (meta.status === "idle" || meta.status === "syncing" || meta.status === "error")
    && (meta.lastError === null || typeof meta.lastError === "string");
}

export function loadCloudSyncMeta(): CloudSyncMeta {
  const stored = readStored<CloudSyncMeta>(CLOUD_SYNC_META_STORAGE_KEY, DEFAULT_SYNC_META, isSyncMeta);
  // Never stay stuck on "syncing" after a reload or interrupted request when nothing is in flight.
  if (stored.status === "syncing" && !isSyncingNow) {
    return { ...stored, status: "idle" };
  }
  return stored;
}

function saveCloudSyncMeta(meta: CloudSyncMeta): CloudSyncMeta {
  // Persist "idle" instead of transient "syncing" so a crash/close never leaves a stale syncing badge.
  const persisted: CloudSyncMeta = meta.status === "syncing" ? { ...meta, status: "idle" } : meta;
  writeStored(CLOUD_SYNC_META_STORAGE_KEY, persisted);
  dispatchStorageEvent(CLOUD_SYNC_CHANGED_EVENT);
  return meta;
}

export function resetCloudSyncMeta(): void {
  window.localStorage.removeItem(CLOUD_SYNC_META_STORAGE_KEY);
  dispatchStorageEvent(CLOUD_SYNC_CHANGED_EVENT);
}

function readStoredReadingPosition(): ReadingPositionSnapshot | null {
  return readStored<ReadingPositionSnapshot | null>(READING_POSITION_STORAGE_KEY, null, (value): value is ReadingPositionSnapshot | null => {
    if (value === null) return true;
    if (!value || typeof value !== "object") return false;
    const pos = value as Partial<ReadingPositionSnapshot>;
    return (pos.pathname === "/reading" || pos.pathname === "/reading/article") && typeof pos.search === "string";
  });
}

function readSettingsUpdatedAt(): string | null {
  return readStored<string | null>(
    SETTINGS_UPDATED_AT_STORAGE_KEY,
    null,
    (value): value is string | null => value === null || typeof value === "string",
  );
}

export function collectLocalSnapshot(now = new Date()): CloudSyncSnapshot {
  return {
    schemaVersion: 1,
    updatedAt: now.toISOString(),
    settingsUpdatedAt: readSettingsUpdatedAt(),
    settings: loadSettings(),
    vocabulary: listVocabulary(),
    study: readProgress(),
    reading: listReadingRecords(),
    history: listHistory(),
    learning: listLearningEvents().slice(0, MAX_LEARNING_EVENTS),
    readingPosition: readStoredReadingPosition(),
    tombstones: readSyncTombstones(),
  };
}

function isRemoteSnapshotValid(value: unknown): value is Partial<CloudSyncSnapshot> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function compareIsoDesc(a?: string, b?: string): number {
  return String(b ?? "").localeCompare(String(a ?? ""));
}

function mergeVocabulary(
  local: VocabularyEntry[],
  remote: VocabularyEntry[],
  deletedVocabulary: Record<string, string>,
): VocabularyEntry[] {
  const map = new Map<string, VocabularyEntry>();
  for (const entry of remote) {
    const key = normalizeVocabularyWord(entry.word);
    if (!key) continue;
    map.set(key, entry);
  }
  for (const entry of local) {
    const key = normalizeVocabularyWord(entry.word);
    if (!key) continue;
    const existing = map.get(key);
    if (!existing || compareIsoDesc(entry.updatedAt, existing.updatedAt) <= 0) {
      map.set(key, entry);
    }
  }
  for (const [key, entry] of map.entries()) {
    const deletedAt = deletedVocabulary[key];
    if (!deletedAt) continue;
    if (deletedAt.localeCompare(entry.updatedAt) >= 0) {
      map.delete(key);
    } else {
      delete deletedVocabulary[key];
    }
  }
  return [...map.values()].sort((a, b) => compareIsoDesc(a.createdAt, b.createdAt));
}

function mergeStudyProgress(local: StudyProgress, remote: StudyProgress): StudyProgress {
  const merged: StudyProgress = { ...remote };
  for (const [word, memory] of Object.entries(local)) {
    const key = word.toLowerCase();
    const existing = merged[key];
    if (!existing || compareIsoDesc(memory.updatedAt, existing.updatedAt) <= 0) {
      merged[key] = memory;
    }
  }
  return merged;
}

function mergeAnnotations(
  a: ReadingAnnotation[] = [],
  b: ReadingAnnotation[] = [],
  deletedAnnotations: Record<string, string> = {},
): ReadingAnnotation[] {
  const map = new Map<string, ReadingAnnotation>();
  for (const item of [...a, ...b]) {
    const deletedAt = deletedAnnotations[item.id];
    if (deletedAt) {
      const deletedMs = new Date(deletedAt).getTime();
      if (Number.isFinite(deletedMs) && deletedMs >= item.createdAt) continue;
    }
    const existing = map.get(item.id);
    if (!existing || item.createdAt >= existing.createdAt) {
      map.set(item.id, item);
    }
  }
  return [...map.values()].sort((x, y) => x.start - y.start || x.createdAt - y.createdAt);
}

function mergeReadingRecords(
  local: ReadingRecord[],
  remote: ReadingRecord[],
  deletedAnnotations: Record<string, string>,
): ReadingRecord[] {
  const map = new Map<string, ReadingRecord>();
  for (const record of remote) {
    map.set(record.articleId, {
      ...record,
      annotations: mergeAnnotations(record.annotations, [], deletedAnnotations),
    });
  }
  for (const record of local) {
    const existing = map.get(record.articleId);
    if (!existing) {
      map.set(record.articleId, {
        ...record,
        annotations: mergeAnnotations(record.annotations, [], deletedAnnotations),
      });
      continue;
    }
    const localIsNewer = compareIsoDesc(record.lastReadAt, existing.lastReadAt) <= 0;
    const primary = localIsNewer ? record : existing;
    const secondary = localIsNewer ? existing : record;
    const queriedWords = [...new Set([...(existing.queriedWords ?? []), ...(record.queriedWords ?? [])])];
    map.set(record.articleId, {
      ...primary,
      title: primary.title || secondary.title,
      progress: Math.max(record.progress, existing.progress),
      completed: Boolean(record.completed || existing.completed),
      favorite: primary.favorite ?? secondary.favorite ?? false,
      annotations: mergeAnnotations(existing.annotations, record.annotations, deletedAnnotations),
      queriedWords,
    });
  }
  return [...map.values()].sort((a, b) => compareIsoDesc(a.lastReadAt, b.lastReadAt));
}

function mergeHistory(
  local: HistoryEntry[],
  remote: HistoryEntry[],
  historyClearedAt: string | null,
): HistoryEntry[] {
  const map = new Map<string, HistoryEntry>();
  for (const entry of [...remote, ...local]) {
    if (historyClearedAt && entry.createdAt.localeCompare(historyClearedAt) <= 0) continue;
    const key = entry.query.trim().toLowerCase();
    if (!key) continue;
    const existing = map.get(key);
    if (!existing || compareIsoDesc(entry.createdAt, existing.createdAt) <= 0) {
      map.set(key, entry);
    }
  }
  return [...map.values()].sort((a, b) => compareIsoDesc(a.createdAt, b.createdAt)).slice(0, HISTORY_LIMIT);
}

function mergeLearningEvents(local: LearningEvent[], remote: LearningEvent[]): LearningEvent[] {
  const map = new Map<string, LearningEvent>();
  for (const event of [...remote, ...local]) {
    map.set(event.id, event);
  }
  return [...map.values()].sort((a, b) => compareIsoDesc(a.createdAt, b.createdAt)).slice(0, MAX_LEARNING_EVENTS);
}

function hasCustomLocalSettings(settings: Settings): boolean {
  return JSON.stringify(settings) !== JSON.stringify(DEFAULT_SETTINGS);
}

export function mergeSnapshots(
  local: CloudSyncSnapshot,
  remote: Partial<CloudSyncSnapshot>,
  options: { preferRemoteSettings?: boolean } = {},
): CloudSyncSnapshot {
  const remoteSettings = remote.settings && typeof remote.settings === "object" ? remote.settings : undefined;
  const localSettingsAt = local.settingsUpdatedAt ?? null;
  const remoteSettingsAt = typeof remote.settingsUpdatedAt === "string"
    ? remote.settingsUpdatedAt
    : (typeof remote.updatedAt === "string" ? remote.updatedAt : null);
  let useRemoteSettings = false;
  if (remoteSettings) {
    if (localSettingsAt && remoteSettingsAt) {
      useRemoteSettings = remoteSettingsAt.localeCompare(localSettingsAt) > 0;
    } else if (localSettingsAt && !remoteSettingsAt) {
      useRemoteSettings = false;
    } else {
      useRemoteSettings = Boolean(options.preferRemoteSettings || !hasCustomLocalSettings(local.settings));
    }
  }
  const mergedSettingsAt = useRemoteSettings ? remoteSettingsAt : (localSettingsAt ?? remoteSettingsAt);
  const remotePosition = remote.readingPosition ?? null;
  const tombstones = mergeSyncTombstones(local.tombstones ?? EMPTY_TOMBSTONES, remote.tombstones);

  return {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    settingsUpdatedAt: mergedSettingsAt,
    settings: useRemoteSettings && remoteSettings ? remoteSettings : local.settings,
    vocabulary: mergeVocabulary(local.vocabulary, Array.isArray(remote.vocabulary) ? remote.vocabulary : [], tombstones.vocabulary),
    study: mergeStudyProgress(local.study, remote.study && typeof remote.study === "object" ? remote.study : {}),
    reading: mergeReadingRecords(local.reading, Array.isArray(remote.reading) ? remote.reading : [], tombstones.annotations),
    history: mergeHistory(local.history, Array.isArray(remote.history) ? remote.history : [], tombstones.historyClearedAt),
    learning: mergeLearningEvents(local.learning, Array.isArray(remote.learning) ? remote.learning : []),
    readingPosition: options.preferRemoteSettings
      ? (remotePosition ?? local.readingPosition)
      : (local.readingPosition ?? remotePosition),
    tombstones,
  };
}

export function applySnapshotLocally(snapshot: CloudSyncSnapshot): void {
  writeStored(SETTINGS_STORAGE_KEY, snapshot.settings);
  if (snapshot.settingsUpdatedAt) {
    writeStored(SETTINGS_UPDATED_AT_STORAGE_KEY, snapshot.settingsUpdatedAt);
  }
  writeStored(VOCABULARY_STORAGE_KEY, snapshot.vocabulary);
  writeStored(STUDY_STORAGE_KEY, snapshot.study);
  writeStored(READING_STORAGE_KEY, snapshot.reading);
  writeStored(HISTORY_STORAGE_KEY, snapshot.history);
  writeStored(LEARNING_STORAGE_KEY, snapshot.learning);
  if (snapshot.readingPosition) {
    writeStored(READING_POSITION_STORAGE_KEY, snapshot.readingPosition);
  }
  writeSyncTombstones(snapshot.tombstones ?? EMPTY_TOMBSTONES);
  dispatchStorageEvent(SETTINGS_CHANGED_EVENT);
  dispatchStorageEvent(VOCABULARY_CHANGED_EVENT);
  dispatchStorageEvent(STUDY_CHANGED_EVENT);
  dispatchStorageEvent(READING_CHANGED_EVENT);
  dispatchStorageEvent(HISTORY_CHANGED_EVENT);
  dispatchStorageEvent(LEARNING_CHANGED_EVENT);
}

export async function syncNow(
  mode: "merge" | "push" = "merge",
  options: { preferRemoteSettings?: boolean } = {},
): Promise<CloudSyncMeta> {
  const session = loadCloudSession();
  if (!session) {
    return loadCloudSyncMeta();
  }
  if (syncInFlight) return syncInFlight;

  const task = (async (): Promise<CloudSyncMeta> => {
    const previous = loadCloudSyncMeta();
    isSyncingNow = true;
    saveCloudSyncMeta({ ...previous, status: "syncing", lastError: null });

    try {
      const local = collectLocalSnapshot();
      let payloadToPush = local;

      if (mode === "merge") {
        const remoteRes = await cloudRequest<{
          snapshot: Partial<CloudSyncSnapshot> | null;
          revision: number;
          updatedAt: string | null;
        }>(`/api/sync?app=${encodeURIComponent(CLOUD_APP_ID)}`, {
          method: "GET",
          token: session.token,
        });

        if (isRemoteSnapshotValid(remoteRes.snapshot)) {
          payloadToPush = mergeSnapshots(local, remoteRes.snapshot, {
            preferRemoteSettings: options.preferRemoteSettings,
          });
          applySnapshotLocally(payloadToPush);
        }
      }

      const pushRes = await cloudRequest<{ ok: boolean; revision: number; updatedAt: string }>(
        `/api/sync?app=${encodeURIComponent(CLOUD_APP_ID)}`,
        {
          method: "PUT",
          token: session.token,
          body: { payload: payloadToPush },
        },
      );

      return saveCloudSyncMeta({
        lastSyncedAt: pushRes.updatedAt || new Date().toISOString(),
        lastAutoSyncDate: getLocalDateKey(),
        revision: pushRes.revision,
        status: "idle",
        lastError: null,
      });
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 401) {
        clearCloudSession();
      }
      const message = err instanceof Error ? err.message : "同步失败，请稍后重试";
      return saveCloudSyncMeta({
        ...previous,
        status: "error",
        lastError: message,
      });
    } finally {
      isSyncingNow = false;
      syncInFlight = null;
    }
  })();

  syncInFlight = task;
  return task;
}

/**
 * 仅在每天首次打开应用时（且已登录）静默同步一次；平时不再后台频繁触发同步。
 */
export function startAutoCloudSync(): () => void {
  if (!loadCloudSession()) return () => {};
  const meta = loadCloudSyncMeta();
  const today = getLocalDateKey();
  if (meta.lastAutoSyncDate !== today) {
    void syncNow("merge");
  }
  return () => {};
}

export function useCloudSyncMeta(): CloudSyncMeta {
  const [meta, setMeta] = useState<CloudSyncMeta>(() => (
    isSyncingNow ? { ...loadCloudSyncMeta(), status: "syncing" } : loadCloudSyncMeta()
  ));
  const refresh = useCallback(() => {
    const current = loadCloudSyncMeta();
    setMeta(isSyncingNow ? { ...current, status: "syncing" } : current);
  }, []);

  useEffect(() => {
    window.addEventListener(CLOUD_SYNC_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CLOUD_SYNC_CHANGED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [refresh]);

  return meta;
}
