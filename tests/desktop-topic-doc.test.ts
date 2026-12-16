import { describe, expect, it } from "vitest";
import { decideDraftAfterLoad, friendlyTopicDocError } from "../desktop/renderer-src/topic-doc.js";

describe("课题文档草稿合并规则", () => {
  it("首次加载后填充草稿", () => {
    expect(decideDraftAfterLoad({ loaded: false, dirty: false, forceOverwrite: false })).toBe("replace");
  });

  it("已加载过时，后台刷新不覆盖草稿", () => {
    expect(decideDraftAfterLoad({ loaded: true, dirty: false, forceOverwrite: false })).toBe("keep");
  });

  it("存在未保存草稿时，任何刷新都不覆盖", () => {
    expect(decideDraftAfterLoad({ loaded: false, dirty: true, forceOverwrite: false })).toBe("keep");
    expect(decideDraftAfterLoad({ loaded: true, dirty: true, forceOverwrite: false })).toBe("keep");
  });

  it("主进程缺处理函数时给出重启提示，其余错误原样透出", () => {
    expect(
      friendlyTopicDocError("Error invoking remote method 'manager:get-topic-readme': Error: No handler registered for 'manager:get-topic-readme'"),
    ).toContain("重新启动");
    expect(friendlyTopicDocError("README.md 已在其他位置修改，请刷新后再保存")).toBe(
      "README.md 已在其他位置修改，请刷新后再保存",
    );
  });

  it("强制重新加载时丢弃草稿，回到磁盘内容", () => {
    expect(decideDraftAfterLoad({ loaded: true, dirty: true, forceOverwrite: true })).toBe("replace");
  });
});
