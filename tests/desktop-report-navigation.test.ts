import { afterEach, describe, expect, it, vi } from "vitest";
import { canSelectReport, isReportEditing, trackReportEditing } from "../desktop/renderer-src/report-editing.js";

describe("报告导航与未保存草稿", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("隐藏或换窗不解除保护，旧实例清理不影响新实例和其他课题", () => {
    const old = trackReportEditing("topic-a");
    expect(isReportEditing("topic-a")).toBe(true);
    expect(isReportEditing("topic-b")).toBe(false);
    const release = trackReportEditing("topic-a");
    old();
    expect(isReportEditing("topic-a")).toBe(true);
    release();
    expect(isReportEditing("topic-a")).toBe(false);
  });

  it.each([null, "reports/b.md"])("离开有草稿的报告前需确认，目标为 %s", next => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("window", { confirm });
    expect(canSelectReport("reports/a.md", next, true, false)).toBe(false);
    expect(canSelectReport("reports/a.md", next, true, false)).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("同一报告和已保存报告免确认，保存过程中不会换到另一篇", () => {
    const confirm = vi.fn();
    vi.stubGlobal("window", { confirm });
    const key = "reports/a.md";
    expect(canSelectReport(key, key, true, false)).toBe(true);
    expect(canSelectReport(key, null, false, false)).toBe(true);
    expect(canSelectReport(null, key, false, false)).toBe(true);
    expect(canSelectReport(key, "reports/b.md", true, true)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});
