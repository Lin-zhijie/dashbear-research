const { uuid } = require("./session-title.cjs");

function isolatedCodex(version) {
  const parts = version?.match(/(?:^|\s)v?(\d+)\.(\d+)\./);
  return !!parts && (+parts[1] > 0 || +parts[2] >= 178);
}

// Herdr forwards these through the user's shell. No command text, free-form
// titles, "latest" or credential material may come from the renderer.
function resumeArgs(kind, id, version, route = [], fork = false) {
  const pattern = kind === "opencode" ? /^ses_[a-zA-Z0-9_-]{5,120}$/ :
    kind === "gemini" ? /^(?:\d{1,8}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i : uuid;
  if (typeof id !== "string" || !pattern.test(id)) throw Error("请填写完整的原生会话 ID");
  switch (kind) {
    case "codex":
      return ["--no-alt-screen", ...(isolatedCodex(version) ? ["--no-daemon"] : []), ...route, fork ? "fork" : "resume", id];
    case "claude": return [...route, "--resume", id, ...(fork ? ["--fork-session"] : [])];
    case "gemini": case "qwen": return ["--resume", id];
    case "kimi": case "opencode": return ["--session", id];
    case "copilot": return ["--resume=" + id];
    default: throw Error("该工具不支持恢复会话");
  }
}
function hasComposer(kind, text) {
  // Claude uses a non-breaking space after its cursor. Codex's inline
  // renderer can paint empty rows instead of the two horizontal rules.
  const rows = text.trimEnd().split("\n").map(row => row.trimEnd());
  if (kind === "claude") {
    const index = rows.lastIndexOf("❯");
    return index >= 0 && index >= rows.length - 5 && /^[─━]{4,}$/.test(rows[index + 1]);
  }
  if (kind !== "codex") return true;
  return rows.slice(-6).some(row => /^›(?:\s+.*)?$/.test(row)) &&
    rows.slice(-2).some(row => /\? for shortcuts/.test(row));
}

module.exports = { resumeArgs, isolatedCodex, hasComposer };
