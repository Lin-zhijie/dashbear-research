import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { trackRows } from "../desktop/renderer-src/views/terminal-rows.js";

const { Terminal } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");
const ready = () => true;
const terminal = () => new Terminal({ cols: 44, rows: 7, scrollback: 4000 });
type Term = InstanceType<typeof Terminal>;
const write = (term: Term, lines: string[]) =>
  new Promise<void>((resolve) => term.write("\x1b[H\x1b[2J" + lines.join("\r\n"), resolve));
function screen(term: Term) {
  const b = term.buffer.active;
  return Array.from({ length: term.rows }, (_, i) => {
    const line = b.getLine(b.viewportY + i)!;
    return Array.from({ length: term.cols }, (_, x) => {
      const c = line.getCell(x)!;
      return [c.getChars(), c.getWidth(), c.getFgColorMode(), c.getFgColor(), c.getBgColorMode(), c.getBgColor(),
        c.isBold(), c.isUnderline(), c.isInverse(), c.isItalic(), c.isDim(), c.isStrikethrough()];
    });
  });
}
const rows = [
  "\x1b[1;4;38;2;3;141;230;48;5;52m甲 e\u0301  ┃  表格\x1b[0m",
  "\x1b[2;3;7;9;32m  ━━━━━ ━━━━━━━━━\x1b[0m",
  "",
  "older", "middle", "newer", "last", "next", "final",
];

describe("terminal physical scrollback", () => {
  it("preserves every displaced cell without rewriting the live frame, modes or cursor", async () => {
    const term = terminal();
    const history = trackRows("live", []);
    const inputs: string[] = [];
    term.onData((data) => inputs.push(data));
    await write(term, rows.slice(0, 7));
    const earlier = screen(term);
    history.capture(term);
    await write(term, rows.slice(2));
    history.capture(term);
    const latest = screen(term);
    const { cursorX, cursorY } = term.buffer.active;
    const original = term.write;
    term.write = () => { throw Error("unexpected write"); };
    await history.insert(term, ready);
    expect(term.buffer.active.baseY).toBe(2);
    term.scrollLines(-2);
    expect(screen(term)).toEqual(earlier);
    term.scrollLines(2);
    expect(screen(term)).toEqual(latest);
    expect(term.buffer.active).toMatchObject({ cursorX, cursorY });
    await history.insert(term, ready);
    expect(term.buffer.active.baseY).toBe(2);
    expect(inputs).toEqual([]);
    term.write = original;
    term.dispose();
  });

  it("keeps styled chat-poll rows, cancels stale inserts and separates windows", async () => {
    const term = terminal();
    await write(term, rows.slice(0, 7));
    const earlier = screen(term);
    const history = trackRows("chat", [rows.slice(0, 7).join("\n")]);
    await write(term, rows.slice(2));
    history.capture(term);
    await history.insert(term, () => false);
    expect(term.buffer.active.baseY).toBe(0);
    await trackRows("other", []).insert(term, ready);
    expect(term.buffer.active.baseY).toBe(0);
    await trackRows("chat", []).insert(term, ready);
    term.scrollLines(-2);
    expect(screen(term)).toEqual(earlier);
    term.dispose();
  });

  it("ignores spinner changes, control sequences and screen resizes", async () => {
    const term = terminal();
    const history = trackRows("safety", ["\x1b[6n\nolder\nmiddle\nnewer"]);
    for (const mark of ["a", "b", "c"]) {
      await write(term, [mark, ...rows.slice(3)]);
      history.capture(term);
    }
    history.resize();
    await write(term, rows.slice(4));
    history.capture(term);
    await history.insert(term, ready);
    expect(term.buffer.active.baseY).toBe(0);
    term.dispose();
  });

  it("keeps the row overwritten when Codex pins the same question again after attach", async () => {
    const term = terminal();
    const history = trackRows("repin", ["› question\nfirst\nsecond\nthird\n\nfourth\nfifth\nsixth"]);
    await write(term, ["third", "", "fourth", "fifth", "sixth"]);
    history.capture(term);
    await write(term, ["› question", "", "fourth", "fifth", "sixth"]);
    history.capture(term);
    await history.insert(term, ready);
    expect(Array.from({ length: 5 }, (_, i) => term.buffer.active.getLine(i)?.translateToString(true)))
      .toEqual(["first", "second", "third", "› question", ""]);
    term.dispose();
  });
});
