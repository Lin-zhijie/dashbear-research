// Run in the frame's own parent realm so plugins can verify event.source === parent.
window.sendToPluginFrame = (frame, message) => frame.contentWindow?.postMessage(message, "*");
