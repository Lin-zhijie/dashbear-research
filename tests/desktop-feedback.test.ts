import { createRequire } from "node:module";
import { describe, it, expect, vi } from "vitest";

const { sendFeedback } = createRequire(import.meta.url)("../desktop/lib/feedback.cjs");
const draft = { id: "1".repeat(32), text: "测试", contact: "", images: [] };

describe("desktop feedback", () => {
  it("sends only the explicit fields to the fixed destination", async () => {
    const request = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ receipt: "a".repeat(16) }));
    const data = { ...draft, images: [new Uint8Array([1, 2])], log: "private", url: "unused" };
    expect(await sendFeedback(data, request)).toEqual({ receipt: "a".repeat(16) });
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe("https://feedback.linzhj.top/v1/feedback");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
    const body = init.body as FormData;
    expect(Array.from(body.keys())).toEqual(["id", "text", "contact", "image"]);
    expect((body.get("image") as File).name).toBe("screenshot");
  });
  it("rejects empty reports and excessive attachments before issuing a request", async () => {
    const request = vi.fn();
    for (const input of [{ text: " " }, { images: Array(5).fill(new Uint8Array(1)) },
      { images: [new Uint8Array(5 * 1024 ** 2 + 1)] },
      { images: Array(3).fill(new Uint8Array(5 * 1024 ** 2)) }]) {
      await expect(sendFeedback({ ...draft, ...input }, request)).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
  });
  it("requires a valid receipt and gives retry guidance", async () => {
    expect((await sendFeedback(draft, async () => Response.json({}))).error).toContain("回执");
    expect((await sendFeedback(draft, async () => Response.error())).error).toContain("重试");
    expect((await sendFeedback(draft, async () => new Response(null, { status: 429 }))).error).toContain("频繁");
  });
});
