import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");

const temps: string[] = [];
const hosts: any[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("全站模型目录自动探测与并发去重", () => {
  it("同客户端并发刷新仅启动一次探测，auto 模式在已有缓存时直接复用不重复拉起", async () => {
    const dir = mkdtempSync(join(tmpdir(), "db-cat-auto-"));
    temps.push(dir);
    let release!: () => void;
    const discover = vi.fn(async (s: any) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        models: [{ id: `${s.provider}-fast`, label: `${s.provider} Fast`, efforts: ["low", "high"] }],
        commands: [],
      };
    });
    const host = new Host(dir, () => {}, (s: any) => ({
      catalog: { models: [], commands: [] },
      discover: () => discover(s),
      async close() {},
    }));
    hosts.push(host);

    const p1 = host.listModelCatalog({ provider: "agy", refresh: true });
    const p2 = host.listModelCatalog({ provider: "agy", refresh: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(r1.byProvider.agy.map((m: any) => m.id)).toContain("agy-fast");
    expect(r2.byProvider.agy.map((m: any) => m.id)).toContain("agy-fast");

    // 已有缓存后，auto: true 直接命中缓存不再重新探测
    const r3 = await host.listModelCatalog({ provider: "agy", auto: true });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(r3.byProvider.agy.map((m: any) => m.id)).toContain("agy-fast");
  });

  it("重新探测为空或失败时移除旧目录，跳过已卸载的客户端", async () => {
    const dir = mkdtempSync(join(tmpdir(), "db-cat-empty-"));
    temps.push(dir);
    const discover = vi.fn().mockResolvedValueOnce({ models: [] }).mockRejectedValueOnce(Error("offline"));
    const host = new Host(dir, () => {}, () => ({ discover, async close() {} }));
    hosts.push(host);
    host.localProviders = async () => new Set(["agy"]);
    for (const provider of ["codex", "agy", "agy"]) {
      host.recordModelCatalog(JSON.stringify([provider, ""]), [{ id: "old" }]);
      const result = await host.listModelCatalog({ provider, refresh: true });
      expect(result.byProvider).toEqual({ agy: [] });
    }
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it("warmMissingModelCatalogs 自动补齐已安装但尚无缓存的客户端，跳过已缓存与未安装客户端", async () => {
    const dir = mkdtempSync(join(tmpdir(), "db-cat-warm-"));
    temps.push(dir);
    const probed: string[] = [];
    const host = new Host(dir, () => {}, (s: any) => ({
      catalog: { models: [], commands: [] },
      async discover() {
        probed.push(s.provider);
        return {
          models: [{ id: `${s.provider}-m1`, label: `${s.provider} M1`, efforts: ["high"] }],
          commands: [],
        };
      },
      async close() {},
    }));
    hosts.push(host);

    // 预置 codex 已有缓存
    host.recordModelCatalog(JSON.stringify(["codex", ""]), [{ id: "gpt-cached", label: "GPT", efforts: ["high"] }]);
    await host.warmMissingModelCatalogs([
      { provider: "codex", available: true },
      { provider: "agy", available: true },
      { provider: "dsh", available: false },
    ]);
    expect(probed).toEqual(["agy"]);
    const snap = await host.listModelCatalog();
    expect(snap.byProvider.codex.map((m: any) => m.id)).toContain("gpt-cached");
    expect(snap.byProvider.agy.map((m: any) => m.id)).toContain("agy-m1");
  });
});
