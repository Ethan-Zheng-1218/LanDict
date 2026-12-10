const PBKDF2_ITERATIONS = 100000;
const SESSION_TTL_DAYS = 90;
const MAX_SYNC_BYTES = 4 * 1024 * 1024;
const APP_ID_PATTERN = /^[a-z0-9_-]{1,32}$/;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function errorResponse(message, status = 400) {
  return jsonResponse({ error: message }, status);
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Base64Url(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToBase64Url(new Uint8Array(digest));
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(new Uint8Array(derived))}`;
}

async function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10000) return false;
  const salt = base64UrlToBytes(parts[2]);
  const expected = base64UrlToBytes(parts[3]);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      key,
      expected.length * 8,
    ),
  );
  return constantTimeEqual(derived, expected);
}

function normalizeAccount(raw) {
  return String(raw || "").trim().toLowerCase();
}

function validateAccount(account) {
  if (!account || account.length < 3 || account.length > 120 || /\s/.test(account)) {
    return "请输入有效的邮箱或用户名（3–120 位，不含空格）";
  }
  return null;
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 6 || password.length > 128) {
    return "密码长度需在 6–128 位之间";
  }
  return null;
}

async function readJsonBody(request, maxBytes = 65536) {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw Object.assign(new Error("请求体过大"), { status: 413 });
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw Object.assign(new Error("请求体过大"), { status: 413 });
  }
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw Object.assign(new Error("无效的 JSON 请求体"), { status: 400 });
  }
}

async function createSession(env, userId, deviceName = "") {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = bytesToBase64Url(rawBytes);
  const tokenHash = await sha256Base64Url(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, device_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(tokenHash, userId, String(deviceName || "").slice(0, 80), now.toISOString(), expiresAt)
    .run();
  return { token, expiresAt };
}

async function authenticateRequest(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;
  const tokenHash = await sha256Base64Url(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.created_at, s.expires_at, s.token_hash
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
  )
    .bind(tokenHash)
    .first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return {
    tokenHash: row.token_hash,
    user: {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      createdAt: row.created_at,
    },
  };
}

function getAppId(url) {
  const raw = (url.searchParams.get("app") || "landict").trim().toLowerCase();
  if (!APP_ID_PATTERN.test(raw)) return null;
  return raw;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (request.method === "GET" && pathname === "/health") {
        return jsonResponse({ ok: true, service: "landict-sync", time: new Date().toISOString() });
      }

      if (request.method === "POST" && pathname === "/api/auth/register") {
        const body = await readJsonBody(request);
        const email = normalizeAccount(body.email);
        const accountError = validateAccount(email);
        if (accountError) return errorResponse(accountError, 400);
        const passwordError = validatePassword(body.password);
        if (passwordError) return errorResponse(passwordError, 400);

        const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
        if (existing) {
          return errorResponse("该账号已注册，请直接登录", 409);
        }

        const userId = crypto.randomUUID();
        const now = new Date().toISOString();
        const displayName = String(body.displayName || email.split("@")[0] || email).trim().slice(0, 40) || email;
        const passwordHash = await hashPassword(body.password);

        await env.DB.prepare(
          "INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
          .bind(userId, email, displayName, passwordHash, now, now)
          .run();

        const { token, expiresAt } = await createSession(env, userId, body.deviceName);
        return jsonResponse(
          {
            token,
            expiresAt,
            user: { id: userId, email, displayName, createdAt: now },
          },
          201,
        );
      }

      if (request.method === "POST" && pathname === "/api/auth/login") {
        const body = await readJsonBody(request);
        const email = normalizeAccount(body.email);
        const accountError = validateAccount(email);
        if (accountError) return errorResponse(accountError, 400);
        if (typeof body.password !== "string" || !body.password) {
          return errorResponse("请输入密码", 400);
        }

        const userRow = await env.DB.prepare(
          "SELECT id, email, display_name, password_hash, created_at FROM users WHERE email = ?",
        )
          .bind(email)
          .first();

        if (!userRow || !(await verifyPassword(body.password, userRow.password_hash))) {
          return errorResponse("账号或密码不正确", 401);
        }

        const { token, expiresAt } = await createSession(env, userRow.id, body.deviceName);
        return jsonResponse({
          token,
          expiresAt,
          user: {
            id: userRow.id,
            email: userRow.email,
            displayName: userRow.display_name,
            createdAt: userRow.created_at,
          },
        });
      }

      if (request.method === "GET" && pathname === "/api/auth/me") {
        const session = await authenticateRequest(request, env);
        if (!session) return errorResponse("登录已失效，请重新登录", 401);
        return jsonResponse({ user: session.user });
      }

      if (request.method === "POST" && pathname === "/api/auth/logout") {
        const session = await authenticateRequest(request, env);
        if (session) {
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(session.tokenHash).run();
        }
        return jsonResponse({ ok: true });
      }

      if (request.method === "GET" && pathname === "/api/sync") {
        const session = await authenticateRequest(request, env);
        if (!session) return errorResponse("登录已失效，请重新登录", 401);
        const appId = getAppId(url);
        if (!appId) return errorResponse("无效的 app 参数", 400);

        const row = await env.DB.prepare(
          "SELECT payload_json, revision, updated_at FROM sync_snapshots WHERE user_id = ? AND app_id = ?",
        )
          .bind(session.user.id, appId)
          .first();

        if (!row) {
          return jsonResponse({ snapshot: null, revision: 0, updatedAt: null });
        }

        let snapshot = null;
        try {
          snapshot = JSON.parse(row.payload_json);
        } catch {
          snapshot = null;
        }
        return jsonResponse({
          snapshot,
          revision: row.revision,
          updatedAt: row.updated_at,
        });
      }

      if (request.method === "PUT" && pathname === "/api/sync") {
        const session = await authenticateRequest(request, env);
        if (!session) return errorResponse("登录已失效，请重新登录", 401);
        const appId = getAppId(url);
        if (!appId) return errorResponse("无效的 app 参数", 400);

        const body = await readJsonBody(request, MAX_SYNC_BYTES);
        if (!body || typeof body.payload !== "object" || body.payload === null || Array.isArray(body.payload)) {
          return errorResponse("同步数据格式无效", 400);
        }

        const payloadJson = JSON.stringify(body.payload);
        const now = new Date().toISOString();

        await env.DB.prepare(
          `INSERT INTO sync_snapshots (user_id, app_id, payload_json, revision, updated_at)
           VALUES (?, ?, ?, 1, ?)
           ON CONFLICT(user_id, app_id) DO UPDATE SET
             payload_json = excluded.payload_json,
             revision = sync_snapshots.revision + 1,
             updated_at = excluded.updated_at`,
        )
          .bind(session.user.id, appId, payloadJson, now)
          .run();

        const updated = await env.DB.prepare(
          "SELECT revision, updated_at FROM sync_snapshots WHERE user_id = ? AND app_id = ?",
        )
          .bind(session.user.id, appId)
          .first();

        return jsonResponse({
          ok: true,
          revision: updated?.revision ?? 1,
          updatedAt: updated?.updated_at ?? now,
        });
      }

      return errorResponse("接口不存在", 404);
    } catch (err) {
      const status = typeof err?.status === "number" ? err.status : 500;
      const message = status >= 500 ? "云端服务暂时异常，请稍后重试" : String(err?.message || "请求失败");
      return errorResponse(message, status);
    }
  },
};
