import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationFeed } from "../desktop/renderer-src/views/conversation/ConversationFeed";
import { ReadingAnnotations } from "../desktop/renderer-src/annotations/Annotations";
import { Composer } from "../desktop/renderer-src/views/sessions/Composer";
import { SessionRightPane } from "../desktop/renderer-src/views/sessions/SessionRightPane";
import { currentPaneLocation } from "../desktop/renderer-src/views/sessions/PaneLocation";
import { dispatchSessionPane } from "../desktop/renderer-src/views/sessions/session-pane-bus";
import "../desktop/renderer-src/shell.css";

const scope = { topicId: "test", sessionId: "session" };
const session = { ...scope, model: "test", role: "parallel", provider: "codex", status: "idle", title: "Fixture" };
const messages = [{ type: "assistant", id: "answer", turnId: "one", createdAt: 1, settled: true,
  text: 'before\n~~~dashbear-html 城市\n<button onclick="this.textContent=\'上海\';dashbearPreview.setSelection(this.textContent)">北京</button>\n~~~\nafter' }];
window.position = () => currentPaneLocation(scope);
window.openFile = () => dispatchSessionPane({ topicId: "test", kind: "file", path: "example.htm" });
window.button = (selector, label) => Array.from(document.querySelectorAll(selector + " button")).find(b => b.textContent === label);
function Fixture() {
  const [open, toggle] = useState(false);
  return <ReadingAnnotations topic="test" source="test" active notify={console.error}>
    <main style={{ display: "flex", height: "90vh" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <ConversationFeed messages={messages} scope={() => scope} active={() => false} decorate={(m, i, body) => body}/>
        <Composer snapshot={{ session, messages, draft: { text: "draft", attachmentIds: [] } }}
          fail={console.error} path="" workspaceRoot="" offline={false} />
      </div>
      <SessionRightPane active open={open} onToggleOpen={toggle} session={session} refreshToken={0}
        topic={{ id: "test", title: "Test", workspaceRoot: "." }} onNotify={console.error}
        onSelectSession={(s, msg) => { if (s === scope.sessionId) window.returned = msg; }} />
    </main>
  </ReadingAnnotations>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
