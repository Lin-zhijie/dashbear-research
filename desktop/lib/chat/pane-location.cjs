// Only a short, rendered location crosses the chat boundary. Never forward
// arbitrary page state, selection, clipboard, web/terminal data or a plugin payload.
function paneLocation(value) {
  if (typeof value !== "string" || !value.length || value.length > 360) return undefined;
  return value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ").trim() || undefined;
}

function paneBlock(value) {
  const label = paneLocation(value);
  return label ? "【右栏位置·仅定位】" + JSON.stringify(label) + "\n" : "";
}

module.exports = { paneLocation, paneBlock };

