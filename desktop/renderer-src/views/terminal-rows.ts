import { Terminal } from "@xterm/xterm";

// xterm 6.0.0 has a read-only public buffer. Keep the version-specific access
// here: copying a BufferLine preserves wide/combined cells and extended styles.
// Never send synthetic text, resets or cursor movement through the live parser.
type Line = {
  length: number;
  clone(): Line;
  resize(cols: number, blank: unknown): void;
  translateToString(trim: boolean): string;
};
type Buffer = {
  _bufferService: { scrollLines(delta: number): void };
  ybase: number;
  ydisp: number;
  getNullCell(): unknown;
  lines: {
    get(index: number): Line;
    length: number;
    maxLength: number;
    trimStart(count: number): void;
    splice(start: number, count: number, ...lines: Line[]): void;
  };
};

function liveBuffer(term: Terminal) {
  const view = term.buffer.active;
  const buffer = (view as unknown as { _buffer?: Buffer })._buffer;
  if (view.type !== "normal" || !buffer?.lines?.get?.(view.baseY)?.clone ||
      !buffer.lines.splice || !buffer.lines.trimStart || !buffer.getNullCell || !buffer._bufferService?.scrollLines ||
      buffer.ybase !== view.baseY || buffer.lines.length !== view.baseY + term.rows) return;
  return buffer;
}

type Row = { text: string; data: Line | string };
type History = { previous: Row[]; lost: Row[]; total: number; displacedPrompt?: Row };
const histories = new Map<string, History>();
const limit = 1600;

// Find a block moving up past pinned rows. A spinner, an edited prompt or
// a recolor alone is not a scroll. Only keep rows actually seen leaving.
function observe(history: History, rows: Row[]) {
  const old = history.previous;
  history.previous = rows;
  // On attach Herdr first crops to the new height. Codex then pins the
  // question again, painting over one more output row without shifting the
  // rest. Keep that row, not a second copy of the same question.
  const pinned = history.displacedPrompt;
  delete history.displacedPrompt;
  if (pinned && rows[0]?.text === pinned.text && old[0]?.text && old[0].text !== pinned.text &&
      old[1]?.text === rows[1]?.text && old[2]?.text === rows[2]?.text) {
    const index = history.lost.lastIndexOf(pinned);
    if (index >= 0) {
      history.lost.splice(index, 1);
      history.lost.push(old[0]);
      return;
    }
  }
  let first = 0;
  while (first < old.length && first < rows.length && old[first]!.text === rows[first]!.text) first++;
  if (first >= old.length || first >= rows.length) return;
  let anchor = first;
  while (anchor < rows.length && !rows[anchor]!.text) anchor++;
  if (anchor >= rows.length) return;
  for (let i = anchor + 1; i < old.length; i++) {
    if (old[i]!.text !== rows[anchor]!.text) continue;
    let matches = 0;
    for (let j = 0; i + j < old.length && anchor + j < rows.length; j++) {
      if (old[i + j]!.text !== rows[anchor + j]!.text) break;
      if (old[i + j]!.text && ++matches === 2) {
        const count = i - anchor;
        if (first === 0 && /^[›❯] /.test(old[0]!.text)) history.displacedPrompt = old[0]!;
        history.lost.push(...old.slice(first, first + count));
        history.total += count;
        if (history.lost.length > limit) history.lost.splice(0, history.lost.length - limit);
        return;
      }
    }
  }
}

// Chat polling supplies physical Herdr rows with SGR colors, never a CLI log.
// Decode only displaced rows, in an unmounted parser without an input channel.
async function copyRows(rows: Row[], cols: number, blank: unknown) {
  const ansi = rows.flatMap((r) => typeof r.data === "string" ? [r.data] : []);
  const decoded: Line[] = [];
  if (ansi.length) {
    const parser = new Terminal({ cols, rows: Math.max(2, ansi.length), scrollback: 0 });
    try {
      const data = "\x1b[?7l" + ansi.map((line) => "\x1b[0m" + line).join("\r\n");
      await new Promise<void>((resolve) => parser.write(data, resolve));
      const buffer = liveBuffer(parser);
      if (!buffer) return [];
      for (let i = 0; i < ansi.length; i++) decoded.push(buffer.lines.get(i).clone());
    } finally {
      parser.dispose();
    }
  }
  let i = 0;
  return rows.map((row) => {
    const line = typeof row.data === "string" ? decoded[i++]! : row.data.clone();
    if (line.length !== cols) line.resize(cols, blank);
    return line;
  });
}

export function trackRows(key: string, screens: string[]) {
  const history: History = histories.get(key) ?? { previous: [], lost: [], total: 0 };
  histories.delete(key);
  if (histories.size >= 4) histories.delete(histories.keys().next().value!);
  histories.set(key, history);
  for (const frame of screens) {
    const plain = frame.replace(/\x1b\[[\d;:]*m/g, "");
    if (/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(plain)) continue;
    const lines = plain.split("\n");
    observe(history, frame.split("\n").map((data, i) => ({ text: lines[i]!.trimEnd(), data })));
  }
  let installed = 0;
  return {
    capture(term: Terminal) {
      const buffer = liveBuffer(term);
      if (!buffer) return;
      const rows = Array.from({ length: term.rows }, (_, i) => {
        const line = buffer.lines.get(buffer.ybase + i);
        return { text: line.translateToString(true).trimEnd(), data: line.clone() };
      });
      observe(history, rows);
    },
    resize() {
      history.previous = [];
      delete history.displacedPrompt;
    },
    async insert(term: Terminal, current: () => boolean) {
      const buffer = liveBuffer(term);
      if (!buffer) return;
      const total = history.total;
      const count = buffer.ybase ? total - installed : history.lost.length;
      if (!count) return;
      const cols = term.cols;
      const rows = await copyRows(history.lost.slice(-count), cols, buffer.getNullCell());
      if (!rows.length || !current() || cols !== term.cols || liveBuffer(term) !== buffer) return;
      const lines = buffer.lines;
      const trim = Math.max(0, lines.length + rows.length - lines.maxLength);
      if (trim > buffer.ybase) return;
      if (trim) lines.trimStart(trim);
      lines.splice(buffer.ybase - trim, 0, ...rows);
      buffer.ybase += rows.length - trim;
      // Notify xterm's viewport of its new size before applying the wheel
      // delta. Directly changing ydisp leaves the DOM scrollbar at zero.
      buffer._bufferService.scrollLines(buffer.ybase - buffer.ydisp);
      installed = total;
    },
  };
}
