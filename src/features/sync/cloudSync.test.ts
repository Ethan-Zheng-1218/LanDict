import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addHistory, clearHistory, listHistory } from "@/features/history/historyStore";
import { addLearningEvent, listLearningEvents } from "@/features/learning/learningStore";
import { addReadingAnnotation, listReadingRecords, removeReadingAnnotation, updateReadingFavorite, updateReadingProgress } from "@/features/reading/readingStore";
import { loadSettings, saveSettings } from "@/features/settings/settingsStore";
import { readProgress, recordGrade } from "@/features/study/studyStore";
import { listVocabulary, removeVocabulary, saveVocabulary } from "@/features/vocabulary/vocabularyStore";
import {
  clearCloudSession,
  loadCloudSession,
  loginAccount,
  logoutAccount,
  registerAccount,
} from "./cloudAuth";
import {
  CLOUD_SYNC_META_STORAGE_KEY,
  collectLocalSnapshot,
  loadCloudSyncMeta,
  mergeSnapshots,
  startAutoCloudSync,
  syncNow,
  type CloudSyncSnapshot,
} from "./cloudSync";

describe("cloudAuth and cloudSync", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("registers, persists session, and logs out cleanly", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          token: "tok-123",
          expiresAt: "2027-03-01T00:00:00.000Z",
          user: { id: "u1", email: "demo@example.com", displayName: "Demo", createdAt: "2026-12-08T00:00:00.000Z" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const session = await registerAccount({ email: "demo@example.com", password: "password123", displayName: "Demo" });
    expect(session.user.email).toBe("demo@example.com");
    expect(loadCloudSession()?.token).toBe("tok-123");

    await logoutAccount();
    expect(loadCloudSession()).toBeNull();
  });

  it("merges local and remote snapshots across vocabulary, study, reading, history, and settings", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T10:00:00.000Z"));
    saveSettings({ appearance: { theme: "lime" } });
    saveVocabulary({
      word: "serendipity",
      meaning: "意外发现珍奇事物的本领",
      source: "query",
      sourceType: "lookup",
      updatedAt: "2026-12-08T10:00:00.000Z",
    });
    recordGrade("serendipity", "known", new Date("2026-12-08T10:00:00.000Z"));
    updateReadingProgress("art-1", 40, "Article 1");
    addHistory({ query: "serendipity", kind: "word", source: "oxford" });
    addLearningEvent({ type: "lookup", label: "serendipity" });

    const local = collectLocalSnapshot();
    const remote: Partial<CloudSyncSnapshot> = {
      schemaVersion: 1,
      updatedAt: "2026-12-08T12:00:00.000Z",
      settings: {
        ...loadSettings(),
        appearance: { theme: "black" },
      },
      vocabulary: [
        {
          id: "v-remote-1",
          word: "ephemeral",
          phonetic: "",
          britishPhonetic: "",
          americanPhonetic: "",
          meaning: "短暂的",
          definition: "",
          partOfSpeech: "adj.",
          collocations: [],
          collocationTranslations: {},
          examples: [],
          example: "",
          source: "reading",
          sourceType: "reading",
          status: "learning",
          note: "from another pc",
          createdAt: "2026-12-08T11:00:00.000Z",
          updatedAt: "2026-12-08T11:00:00.000Z",
        },
      ],
      study: {
        ephemeral: { level: 3, dueAt: "2026-12-15T00:00:00.000Z", updatedAt: "2026-12-08T11:00:00.000Z" },
      },
      reading: [
        {
          articleId: "art-1",
          title: "Article 1",
          progress: 85,
          lastReadAt: "2026-12-08T12:00:00.000Z",
          completed: false,
          favorite: true,
          annotations: [],
          queriedWords: ["ephemeral"],
        },
      ],
      history: [
        {
          id: "h-remote",
          query: "ephemeral",
          kind: "word",
          source: "oxford",
          createdAt: "2026-12-08T11:30:00.000Z",
        },
      ],
      learning: [
        { id: "l-remote", type: "reading", label: "Article 1", createdAt: "2026-12-08T12:00:00.000Z" },
      ],
    };

    const merged = mergeSnapshots(local, remote, { preferRemoteSettings: true });
    expect(merged.settings.appearance.theme).toBe("black");
    expect(merged.vocabulary.map((v) => v.word).sort()).toEqual(["ephemeral", "serendipity"]);
    expect(merged.study.ephemeral?.level).toBe(3);
    expect(merged.study.serendipity).toBeDefined();
    expect(merged.reading[0]).toMatchObject({ articleId: "art-1", progress: 85, favorite: true });
    expect(merged.history.map((h) => h.query)).toContain("ephemeral");
    expect(merged.learning.map((l) => l.id)).toContain("l-remote");
  });

  it("uses settings timestamps before the remote preference and snapshot timestamp", () => {
    const local = collectLocalSnapshot();
    local.settings.appearance.theme = "lime";
    local.settingsUpdatedAt = "2026-12-08T11:00:00.000Z";
    const remote: Partial<CloudSyncSnapshot> = {
      updatedAt: "2026-12-08T13:00:00.000Z",
      settingsUpdatedAt: "2026-12-08T10:00:00.000Z",
      settings: { ...local.settings, appearance: { theme: "black" } },
    };

    const older = mergeSnapshots(local, remote, { preferRemoteSettings: true });
    expect(older.settings.appearance.theme).toBe("lime");
    expect(older.settingsUpdatedAt).toBe(local.settingsUpdatedAt);

    remote.settingsUpdatedAt = "2026-12-08T12:00:00.000Z";
    const newer = mergeSnapshots(local, remote);
    expect(newer.settings.appearance.theme).toBe("black");
    expect(newer.settingsUpdatedAt).toBe(remote.settingsUpdatedAt);
  });

  it("pulls remote data, merges locally, and pushes merged snapshot on syncNow", async () => {
    const remoteSnapshot = collectLocalSnapshot();
    remoteSnapshot.settings.appearance.theme = "black";
    remoteSnapshot.vocabulary = [
      {
        id: "remote-word",
        word: "resilient",
        phonetic: "",
        britishPhonetic: "",
        americanPhonetic: "",
        meaning: "有韧性的",
        definition: "",
        partOfSpeech: "adj.",
        collocations: [],
        collocationTranslations: {},
        examples: [],
        example: "",
        source: "lookup",
        sourceType: "lookup",
        status: "mastered",
        note: "",
        createdAt: "2026-12-08T09:00:00.000Z",
        updatedAt: "2026-12-08T09:00:00.000Z",
      },
    ];
    updateReadingFavorite("art-local", true, "Local Article");

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          token: "tok-sync",
          user: { id: "u2", email: "ethan@example.com", displayName: "Ethan", createdAt: "2026-12-08T00:00:00.000Z" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          snapshot: remoteSnapshot,
          revision: 2,
          updatedAt: "2026-12-08T10:00:00.000Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          revision: 3,
          updatedAt: "2026-12-08T10:05:00.000Z",
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await loginAccount({ email: "ethan@example.com", password: "password123" });
    const meta = await syncNow("merge", { preferRemoteSettings: true });

    expect(meta.status).toBe("idle");
    expect(meta.revision).toBe(3);
    expect(loadCloudSyncMeta().revision).toBe(3);
    expect(loadSettings().appearance.theme).toBe("black");
    expect(listVocabulary().map((v) => v.word)).toContain("resilient");
    expect(listReadingRecords().map((r) => r.articleId)).toContain("art-local");
    expect(listHistory()).toEqual([]);
    expect(listLearningEvents()).toEqual([]);
    expect(readProgress()).toEqual({});

    clearCloudSession();
  });

  it("propagates vocabulary, annotation, and history deletions across devices without resurrecting them", () => {
    saveVocabulary({
      word: "obsolete",
      meaning: "过时的",
      source: "query",
      sourceType: "lookup",
      updatedAt: "2026-12-08T08:00:00.000Z",
    });
    addReadingAnnotation("art-del", {
      id: "ann-1",
      start: 0,
      end: 5,
      quote: "hello",
      kind: "highlight",
      color: "yellow",
      createdAt: Date.parse("2026-12-08T08:00:00.000Z"),
    }, "Del Article");
    addHistory({ query: "oldword", kind: "word", source: "oxford" });

    // Remote still has all 3 items (PC-B hasn't seen deletions yet).
    const remote = collectLocalSnapshot();
    remote.vocabulary[0].updatedAt = "2026-12-08T08:00:00.000Z";
    remote.history[0].createdAt = "2026-12-08T08:00:00.000Z";

    // PC-A deletes the word, deletes the annotation, and clears history.
    removeVocabulary("obsolete");
    removeReadingAnnotation("art-del", "ann-1");
    clearHistory();

    const local = collectLocalSnapshot();
    const merged = mergeSnapshots(local, remote);

    expect(merged.vocabulary).toEqual([]);
    expect(merged.reading[0].annotations).toEqual([]);
    expect(merged.history).toEqual([]);
  });

  it("allows re-adding a previously deleted vocabulary word after its deletion timestamp", () => {
    const local = collectLocalSnapshot();
    local.tombstones = {
      vocabulary: { phoenix: "2026-12-08T09:00:00.000Z" },
      annotations: {},
      historyClearedAt: null,
    };
    const remote: Partial<CloudSyncSnapshot> = {
      vocabulary: [
        {
          id: "v-phoenix",
          word: "phoenix",
          phonetic: "",
          britishPhonetic: "",
          americanPhonetic: "",
          meaning: "凤凰",
          definition: "",
          partOfSpeech: "n.",
          collocations: [],
          collocationTranslations: {},
          examples: [],
          example: "",
          source: "lookup",
          sourceType: "lookup",
          status: "pending",
          note: "",
          createdAt: "2026-12-08T10:00:00.000Z",
          updatedAt: "2026-12-08T10:00:00.000Z",
        },
      ],
    };

    const merged = mergeSnapshots(local, remote);
    expect(merged.vocabulary.map((v) => v.word)).toEqual(["phoenix"]);
    expect(merged.tombstones?.vocabulary.phoenix).toBeUndefined();
  });

  it("recovers from a stale persisted syncing status and only auto-syncs once per day", async () => {
    window.localStorage.setItem(CLOUD_SYNC_META_STORAGE_KEY, JSON.stringify({
      version: 1,
      data: { lastSyncedAt: null, lastAutoSyncDate: null, revision: 1, status: "syncing", lastError: null },
    }));
    expect(loadCloudSyncMeta().status).toBe("idle");

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          token: "tok-daily",
          user: { id: "u3", email: "daily@example.com", displayName: "Daily", createdAt: "2026-12-08T00:00:00.000Z" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ snapshot: null, revision: 0, updatedAt: null }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, revision: 1, updatedAt: "2026-12-08T17:00:00.000Z" }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await loginAccount({ email: "daily@example.com", password: "password123" });
    const stop1 = startAutoCloudSync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop1();
    expect(fetchMock).toHaveBeenCalledTimes(3); // login + GET + PUT

    // Editing local data or starting again the same day must NOT trigger background sync.
    saveSettings({ appearance: { theme: "lime" } });
    const stop2 = startAutoCloudSync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop2();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps newer local settings instead of reverting to older remote settings on manual sync", () => {
    saveSettings({ appearance: { theme: "lime" } });
    const local = collectLocalSnapshot();
    const olderRemote: Partial<CloudSyncSnapshot> = {
      schemaVersion: 1,
      updatedAt: "2025-01-01T00:00:00.000Z",
      settingsUpdatedAt: "2025-01-01T00:00:00.000Z",
      settings: { ...loadSettings(), appearance: { theme: "black" } },
    };

    const merged = mergeSnapshots(local, olderRemote, { preferRemoteSettings: true });
    expect(merged.settings.appearance.theme).toBe("lime");
  });
});
