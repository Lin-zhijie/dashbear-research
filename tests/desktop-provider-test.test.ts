import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { testEndpoint } = require("../desktop/lib/workbench-providers.cjs");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("自定义供应商连通性测试", () => {
  it("200 OK 返回耗时、地址与检测到的模型数且不回显密钥", async () => {
    const key = "sk-secret-value-123456";
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "m1" }, { id: "m2" }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await testEndpoint({ codex: "https://api.example.com/v1" }, key);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.modelCount).toBe(2);
    expect(res.endpoint).toBe("https://api.example.com/v1/models");
    expect(res.message).toContain("连通正常");
    expect(res.message).toContain("2 个模型");
    expect(JSON.stringify(res)).not.toContain(key);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/v1/models",
      expect.objectContaining({
        redirect: "error",
        headers: { Authorization: "Bearer " + key },
      }),
    );
  });

  it("401 与 404 返回明确可读的原因", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false,
      status: 401,
      body: { cancel: async () => {} },
    })));
    const r401 = await testEndpoint({ codex: "https://api.example.com/v1" }, "bad-key");
    expect(r401.ok).toBe(false);
    expect(r401.status).toBe(401);
    expect(r401.message).toContain("API Key 无效或无权限");

    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false,
      status: 404,
      body: { cancel: async () => {} },
    })));
    const r404 = await testEndpoint({ claude: "https://proxy.example.com" }, "k");
    expect(r404.ok).toBe(false);
    expect(r404.status).toBe(404);
    expect(r404.message).toContain("未提供模型列表接口");
  });

  it("超时与网络异常返回友好提示而非抛错", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }));
    const timeout = await testEndpoint({ codex: "https://api.example.com/v1" }, "k");
    expect(timeout.ok).toBe(false);
    expect(timeout.message).toContain("连接超时");

    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed");
    }));
    const netErr = await testEndpoint({ codex: "https://api.example.com/v1" }, "k");
    expect(netErr.ok).toBe(false);
    expect(netErr.message).toContain("无法连接服务");
  });
});
