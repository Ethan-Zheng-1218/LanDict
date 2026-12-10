import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountSyncPanel } from "./AccountSyncPanel";
import { loadCloudSession } from "./cloudAuth";

describe("AccountSyncPanel", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("registers an account, syncs, and allows logging out", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          token: "tok-reg",
          user: { id: "u1", email: "new@example.com", displayName: "Ethan", createdAt: "2026-12-08T00:00:00.000Z" },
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
        json: async () => ({ ok: true, revision: 1, updatedAt: "2026-12-08T16:00:00.000Z" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(<AccountSyncPanel />);

    fireEvent.click(screen.getByRole("tab", { name: "注册" }));
    fireEvent.change(screen.getByLabelText("邮箱或用户名"), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText("昵称"), { target: { value: "Ethan" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "注册并同步" }));

    expect(await screen.findByText("Ethan")).toBeInTheDocument();
    expect(screen.getByText("new@example.com")).toBeInTheDocument();
    expect(loadCloudSession()?.token).toBe("tok-reg");

    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
    await waitFor(() => expect(loadCloudSession()).toBeNull());
    expect(screen.getByRole("button", { name: "登录并同步" })).toBeInTheDocument();
  });
});
