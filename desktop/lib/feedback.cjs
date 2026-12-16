const endpoint = "https://feedback.linzhj.top/v1/feedback";
const MiB = 1024 * 1024;

// Only explicit form fields leave the app. Do not forward paths, cookies or logs.
async function sendFeedback(input, request = fetch) {
  const { id, text, contact, images } = input || {};
  if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) ||
      typeof text !== "string" || typeof contact !== "string" ||
      text.length > 5000 || contact.length > 160 ||
      !Array.isArray(images) || images.length > 4 || (!text.trim() && !images.length)) {
    throw Error("请填写问题描述或添加截图。");
  }
  const data = new FormData();
  data.set("id", id);
  data.set("text", text.trim());
  data.set("contact", contact.trim());
  let total = 0;
  for (const bytes of images) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 5 * MiB ||
        (total += bytes.length) > 12 * MiB) throw Error("截图过大，请压缩后再试。");
    data.append("image", new Blob([bytes]), "screenshot");
  }
  const signal = AbortSignal.timeout(60000);
  try {
    const response = await request(endpoint, {
      method: "POST", body: data, redirect: "error", credentials: "omit", signal,
    });
    if (response.status === 413) return { error: "图片过大，请移除部分图片再提交。" };
    if (response.status === 429) return { error: "提交过于频繁，请稍后再试。" };
    if (response.status === 400) return { error: "请检查描述与图片，支持 PNG、JPEG 截图，单张不超过 2400 万像素。" };
    if (response.ok) {
      const result = await response.json();
      if (typeof result?.receipt === "string" && /^[a-f0-9]{16}$/.test(result.receipt)) return { receipt: result.receipt };
    }
  } catch {
    if (signal.aborted) return { error: "提交超时，草稿已保留，请稍后重试。" };
  }
  return { error: "未收到反馈回执，请检查网络后重试。草稿已保留。" };
}
module.exports = { sendFeedback };
