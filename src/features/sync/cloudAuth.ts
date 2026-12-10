import { useCallback, useEffect, useState } from "react";

import { dispatchStorageEvent, readStored, writeStored } from "@/lib/browserStorage";

export const DEFAULT_CLOUD_SERVER_URL = "https://landict-sync.landict-cloud-9923c8.workers.dev";
export const CLOUD_APP_ID = "landict";

export const CLOUD_SESSION_STORAGE_KEY = "landict.cloud.session.v1";
export const CLOUD_SERVER_URL_STORAGE_KEY = "landict.cloud.server-url.v1";
export const CLOUD_AUTH_CHANGED_EVENT = "landict:cloud-auth-changed";

export type CloudUser = {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
};

export type CloudSession = {
  token: string;
  user: CloudUser;
  expiresAt?: string;
};

export type AuthPayload = {
  email: string;
  password: string;
  displayName?: string;
};

function isCloudUser(value: unknown): value is CloudUser {
  if (!value || typeof value !== "object") return false;
  const user = value as Partial<CloudUser>;
  return typeof user.id === "string"
    && typeof user.email === "string"
    && typeof user.displayName === "string"
    && typeof user.createdAt === "string";
}

function isCloudSession(value: unknown): value is CloudSession | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const session = value as Partial<CloudSession>;
  return typeof session.token === "string" && session.token.length > 0 && isCloudUser(session.user);
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_CLOUD_SERVER_URL;
  return trimmed;
}

export function getCloudServerUrl(): string {
  const envUrl = typeof import.meta !== "undefined" && import.meta.env?.VITE_CLOUD_SYNC_URL
    ? String(import.meta.env.VITE_CLOUD_SYNC_URL).trim()
    : "";
  const stored = readStored<string>(CLOUD_SERVER_URL_STORAGE_KEY, "", (v): v is string => typeof v === "string");
  return normalizeServerUrl(stored || envUrl || DEFAULT_CLOUD_SERVER_URL);
}

export function setCloudServerUrl(raw: string): string {
  const normalized = normalizeServerUrl(raw);
  if (normalized === DEFAULT_CLOUD_SERVER_URL) {
    window.localStorage.removeItem(CLOUD_SERVER_URL_STORAGE_KEY);
  } else {
    writeStored(CLOUD_SERVER_URL_STORAGE_KEY, normalized);
  }
  dispatchStorageEvent(CLOUD_AUTH_CHANGED_EVENT);
  return normalized;
}

export function loadCloudSession(): CloudSession | null {
  return readStored<CloudSession | null>(CLOUD_SESSION_STORAGE_KEY, null, isCloudSession);
}

export function saveCloudSession(session: CloudSession): void {
  writeStored(CLOUD_SESSION_STORAGE_KEY, session);
  dispatchStorageEvent(CLOUD_AUTH_CHANGED_EVENT);
}

export function clearCloudSession(): void {
  window.localStorage.removeItem(CLOUD_SESSION_STORAGE_KEY);
  dispatchStorageEvent(CLOUD_AUTH_CHANGED_EVENT);
}

export class CloudApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "CloudApiError";
    this.status = status;
  }
}

export async function cloudRequest<T>(
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; token?: string | null } = {},
): Promise<T> {
  const baseUrl = getCloudServerUrl();
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let response: Response;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new CloudApiError("连接云端超时，请检查网络后重试", 0);
    }
    throw new CloudApiError("无法连接云端服务，请检查网络或稍后重试", 0);
  } finally {
    clearTimeout(timeoutId);
  }

  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const message = parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error?: unknown }).error === "string"
      ? (parsed as { error: string }).error
      : `云端请求失败（HTTP ${response.status}）`;
    throw new CloudApiError(message, response.status);
  }

  return parsed as T;
}

function getDeviceName(): string {
  if (typeof navigator === "undefined") return "LanDict";
  const platform = navigator.platform || "Desktop";
  return `LanDict (${platform})`;
}

export async function registerAccount(input: AuthPayload): Promise<CloudSession> {
  const result = await cloudRequest<CloudSession>("/api/auth/register", {
    method: "POST",
    body: {
      email: input.email.trim(),
      password: input.password,
      displayName: input.displayName?.trim() || undefined,
      deviceName: getDeviceName(),
    },
  });
  saveCloudSession(result);
  return result;
}

export async function loginAccount(input: AuthPayload): Promise<CloudSession> {
  const result = await cloudRequest<CloudSession>("/api/auth/login", {
    method: "POST",
    body: {
      email: input.email.trim(),
      password: input.password,
      deviceName: getDeviceName(),
    },
  });
  saveCloudSession(result);
  return result;
}

export async function logoutAccount(): Promise<void> {
  const session = loadCloudSession();
  clearCloudSession();
  if (!session) return;
  try {
    await cloudRequest<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
      token: session.token,
    });
  } catch {
    // Local session is already cleared; network failure during remote revoke is non-fatal.
  }
}

export async function verifyCloudSession(): Promise<CloudUser | null> {
  const session = loadCloudSession();
  if (!session) return null;
  try {
    const result = await cloudRequest<{ user: CloudUser }>("/api/auth/me", {
      method: "GET",
      token: session.token,
    });
    saveCloudSession({ ...session, user: result.user });
    return result.user;
  } catch (err) {
    if (err instanceof CloudApiError && err.status === 401) {
      clearCloudSession();
      return null;
    }
    return session.user;
  }
}

export function useCloudSession(): CloudSession | null {
  const [session, setSession] = useState<CloudSession | null>(() => loadCloudSession());
  const refresh = useCallback(() => setSession(loadCloudSession()), []);

  useEffect(() => {
    window.addEventListener(CLOUD_AUTH_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CLOUD_AUTH_CHANGED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [refresh]);

  return session;
}
