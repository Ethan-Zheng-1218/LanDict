import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Check, Cloud, LogOut, RefreshCw, User, X } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { listHistory } from "@/features/history/historyStore";
import { listReadingRecords } from "@/features/reading/readingStore";
import { readProgress } from "@/features/study/studyStore";
import { listVocabulary } from "@/features/vocabulary/vocabularyStore";
import {
  DEFAULT_CLOUD_SERVER_URL,
  getCloudServerUrl,
  loginAccount,
  logoutAccount,
  registerAccount,
  setCloudServerUrl,
  useCloudSession,
} from "./cloudAuth";
import { resetCloudSyncMeta, syncNow, useCloudSyncMeta } from "./cloudSync";

type AuthMode = "login" | "register";

function formatSyncTime(iso: string | null): string {
  if (!iso) return "尚未同步";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function AccountSyncPanel() {
  const session = useCloudSession();
  const syncMeta = useCloudSyncMeta();

  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [serverUrl, setServerUrl] = useState(() => getCloudServerUrl());
  const [serverSaved, setServerSaved] = useState(false);

  const vocabCount = listVocabulary().length;
  const studyCount = Object.keys(readProgress()).length;
  const readingCount = listReadingRecords().length;
  const historyCount = listHistory().length;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFeedback(null);
    if (!email.trim()) {
      setFeedback({ ok: false, message: "请输入邮箱或用户名" });
      return;
    }
    if (password.length < 6) {
      setFeedback({ ok: false, message: "密码至少需要 6 位" });
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "register") {
        await registerAccount({ email, password, displayName });
        const meta = await syncNow("merge", { preferRemoteSettings: false });
        setPassword("");
        setFeedback({
          ok: meta.status !== "error",
          message: meta.status === "error"
            ? `注册成功，但首次同步失败：${meta.lastError ?? "请稍后重试"}`
            : "注册成功，当前设备数据已同步到云端",
        });
      } else {
        await loginAccount({ email, password });
        const meta = await syncNow("merge", { preferRemoteSettings: true });
        setPassword("");
        setFeedback({
          ok: meta.status !== "error",
          message: meta.status === "error"
            ? `登录成功，但云端同步失败：${meta.lastError ?? "请稍后重试"}`
            : "登录成功，已与云端数据完成合并同步",
        });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : "操作失败，请稍后重试",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleManualSync() {
    setFeedback(null);
    const meta = await syncNow("merge", { preferRemoteSettings: true });
    if (meta.status === "error") {
      setFeedback({ ok: false, message: meta.lastError ?? "同步失败，请稍后重试" });
    } else {
      setFeedback({ ok: true, message: "云端同步已完成" });
    }
  }

  async function handleLogout() {
    setFeedback(null);
    await logoutAccount();
    resetCloudSyncMeta();
    setMode("login");
    setFeedback({ ok: true, message: "已退出登录，本地数据已保留" });
  }

  function handleSaveServerUrl() {
    const normalized = setCloudServerUrl(serverUrl);
    setServerUrl(normalized);
    setServerSaved(true);
    setTimeout(() => setServerSaved(false), 2000);
  }

  return (
    <div className="account-sync-panel">
      {session ? (
        <>
          <Card className="settings-form-card account-summary-card">
            <div className="settings-form-heading">
              <div className="account-identity">
                <div className="account-avatar" aria-hidden="true">
                  <User size={18} />
                </div>
                <div>
                  <strong>{session.user.displayName}</strong>
                  <span>{session.user.email}</span>
                </div>
              </div>
              <span className={syncMeta.status === "error" ? "settings-value failed" : "settings-value configured"}>
                {syncMeta.status === "syncing" ? "同步中…" : syncMeta.status === "error" ? "同步异常" : "已连接云端"}
              </span>
            </div>

            <div className="settings-form-actions">
              <Button
                variant="primary"
                className="settings-primary-button"
                loading={syncMeta.status === "syncing"}
                onClick={() => void handleManualSync()}
                type="button"
              >
                <RefreshCw size={14} />
                {syncMeta.status === "syncing" ? "同步中…" : "立即同步"}
              </Button>
              <Button
                variant="secondary"
                className="settings-secondary-button"
                onClick={() => void handleLogout()}
                type="button"
              >
                <LogOut size={14} />
                退出登录
              </Button>
              {feedback && (
                <span className={feedback.ok ? "settings-test-result ok" : "settings-test-result failed"} role="status">
                  {feedback.ok ? <Check size={14} /> : <X size={14} />}
                  {feedback.message}
                </span>
              )}
            </div>
          </Card>

          <div className="settings-row">
            <div>
              <strong>同步状态</strong>
              <span>{syncMeta.lastError ? `上次错误：${syncMeta.lastError}` : "仅在登录、每日首次打开及点击「立即同步」时同步"}</span>
            </div>
            <span className="settings-value">{formatSyncTime(syncMeta.lastSyncedAt)}</span>
          </div>

          <div className="settings-row">
            <div>
              <strong>同步范围</strong>
              <span>生词本 {vocabCount} 词 · 背单词进度 {studyCount} 词 · 阅读记录/收藏 {readingCount} 篇 · 查词历史 {historyCount} 条 · 全部应用设置</span>
            </div>
            <span className="settings-value">版本 #{syncMeta.revision}</span>
          </div>
        </>
      ) : (
        <Card className="settings-form-card">
          <div className="settings-form-heading">
            <div>
              <strong>{mode === "login" ? "登录 LanDict 云账号" : "注册 LanDict 云账号"}</strong>
              <span>登录后自动跨设备同步生词本、背单词进度、阅读收藏/笔记与全部设置</span>
            </div>
            <div className="account-mode-tabs" role="tablist" aria-label="账号操作切换">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={mode === "login" ? "account-mode-tab active" : "account-mode-tab"}
                onClick={() => { setMode("login"); setFeedback(null); }}
              >
                登录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                className={mode === "register" ? "account-mode-tab active" : "account-mode-tab"}
                onClick={() => { setMode("register"); setFeedback(null); }}
              >
                注册
              </button>
            </div>
          </div>

          <form className="account-auth-form" autoComplete="off" onSubmit={(event) => void handleSubmit(event)}>
            <label className="settings-field">
              邮箱或用户名
              <Input
                aria-label="邮箱或用户名"
                name="landict-account"
                autoComplete="off"
                placeholder="例如 name@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>

            {mode === "register" && (
              <label className="settings-field">
                昵称（可选）
                <Input
                  aria-label="昵称"
                  name="landict-display-name"
                  autoComplete="off"
                  placeholder="留空则默认使用账号前缀"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </label>
            )}

            <label className="settings-field">
              密码
              <Input
                aria-label="密码"
                name="landict-password"
                type="password"
                autoComplete="new-password"
                placeholder="至少 6 位字符"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>

            <div className="settings-form-actions">
              <Button variant="primary" className="settings-primary-button" loading={submitting} type="submit">
                <Cloud size={14} />
                {submitting ? "处理中…" : mode === "login" ? "登录并同步" : "注册并同步"}
              </Button>
              {feedback && (
                <span className={feedback.ok ? "settings-test-result ok" : "settings-test-result failed"} role="status">
                  {feedback.ok ? <Check size={14} /> : <X size={14} />}
                  {feedback.message}
                </span>
              )}
            </div>
          </form>
        </Card>
      )}

      <details className="account-advanced">
        <summary>高级：云端服务地址</summary>
        <div className="account-advanced-body">
          <label className="settings-field">
            Cloudflare Worker 地址（已默认配置好，绑定自定义域名时可修改）
            <Input
              aria-label="云端服务地址"
              placeholder={DEFAULT_CLOUD_SERVER_URL}
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
            />
          </label>
          <div className="settings-form-actions">
            <Button variant="secondary" className="settings-secondary-button" onClick={handleSaveServerUrl} type="button">
              保存地址
            </Button>
            {serverSaved && <span className="settings-saved"><Check size={14} />已保存</span>}
          </div>
        </div>
      </details>
    </div>
  );
}
