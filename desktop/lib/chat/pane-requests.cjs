const { randomUUID } = require("node:crypto");

// 右栏操作只在当前进程短暂存在。页面解析链接后须在原轮内领取一次，不能重放历史消息。
function paneRequests(post) {
  const pending = new Map();
  const errors = {
    hidden: "发起会话已切走或窗口不可见，请提供可点击的原链接。",
    busy: "目标页面正在其他会话中使用，请保留原链接，由研究者选择是否移动。",
    editing: "有尚未保存的报告，请先保留草稿并提供原链接。",
    invalid: "仅能定位本课题可用的右栏工作台链接，请核对链接类型和课题。",
    missing: "无法定位该材料，请核对入口、文件、任务或插件是否可用。",
    stale: "原会话、轮次或导航已变化，本次定位已取消。",
  };

  function open(request, signal, current) {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const abort = () => finish("stale");
      const timer = setTimeout(() => finish("timeout"), 12000);
      function finish(status) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        pending.delete(id);
        if (status === "accepted") resolve("右栏已接收定位请求。此回执不确认内容加载完成，也不代表已读取页面。");
        else reject(Error(Object.hasOwn(errors, status) ? errors[status] : "未收到右栏确认，请提供可点击的原链接。"));
      }
      if (signal?.aborted || !current()) return abort();
      let claimed = false;
      pending.set(id, status => {
        if (!current()) { abort(); return false; }
        if (status === "claim") {
          if (claimed) return false;
          claimed = true;
        } else {
          if (status === "accepted" && !claimed) return false;
          finish(status);
        }
        return true;
      });
      signal?.addEventListener("abort", abort, { once: true });
      post({ openPane: { ...request, id } });
    });
  }

  return { open, receipt: ({ id, status }) => pending.get(id)?.(status) ?? false };
}

module.exports = { paneRequests };
