import React from "react";
import { createRoot } from "react-dom/client";
import "@dashbear/ui-tokens/tokens.css";
import "@dashbear/ui-tokens/base.css";
import "./shell.css";
import "./workspace.css";
import { App } from "./App.js";
import { MarkdownLinkMenu } from "./MarkdownLinkMenu.js";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<><App /><MarkdownLinkMenu /></>);
}
