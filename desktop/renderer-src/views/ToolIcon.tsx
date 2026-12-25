import React from "react";
import codex from "@lobehub/icons-static-svg/icons/codex-color.svg";
import agy from "@lobehub/icons-static-svg/icons/antigravity-color.svg";
import claude from "@lobehub/icons-static-svg/icons/claudecode-color.svg";
import minimax from "@lobehub/icons-static-svg/icons/minimax-color.svg";
import gemini from "@lobehub/icons-static-svg/icons/geminicli-color.svg";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg";
import copilot from "@lobehub/icons-static-svg/icons/githubcopilot.svg";
import kimi from "@lobehub/icons-static-svg/icons/kimi-color.svg";
import qwen from "@lobehub/icons-static-svg/icons/qwen-color.svg";
import { TerminalIcon } from "../icons.js";

// Lobe Icons (MIT). Bundle only the marks used by local CLI adapters.
const marks: Record<string, string> = {codex, claude, agy, mcode: minimax, gemini, opencode, copilot, kimi, qwen};

export function ToolIcon({ kind }: { kind: string }) {
  const src = marks[kind];
  return src ? <img alt="" className="wb-tool-icon" data-kind={kind} src={src} width={17} height={17} />
    : <TerminalIcon size={16}/>;
}
