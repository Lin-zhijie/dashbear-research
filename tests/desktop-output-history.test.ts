import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const {
  MAX_CHANGES,
  MAX_FILE_BYTES,
  RECENT_LIMIT,
  init,
  record,
  recent,
} = createRequire(import.meta.url)("../desktop/lib/chat/output-history.cjs");

const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

describe("desktop output history", () => {
  let root: string;
  let db: DatabaseSync;

  async function write(relativePath: string, content: string | Buffer) {
    const file = path.join(root, ...relativePath.split("/"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  }

  function recordChanges(changes: Array<{ path: string; kind?: string }>, overrides: Record<string, unknown> = {}) {
    return record(db, {
      topicId: "topic-a",
      sessionId: "session-1",
      turnId: "turn-1",
      root,
      changes,
      ...overrides,
    });
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), "dashbear-output-history-"));
    db = new DatabaseSync(":memory:");
    init(db);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("init 创建带索引的独立表且重复调用幂等", () => {
    expect(() => init(db)).not.toThrow();
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'output_history'")
      .get();
    expect(table).toBeTruthy();
    const columns = (db.prepare("PRAGMA table_info(output_history)").all() as Array<{ name: string }>).map(
      (column) => column.name,
    );
    expect(columns).toEqual([
      "id",
      "topic_id",
      "relative_path",
      "session_id",
      "turn_id",
      "kind",
      "revision",
      "at",
    ]);
    expect(columns).not.toContain("content");
    expect(columns).not.toContain("body");
    const indexes = (db.prepare("PRAGMA index_list(output_history)").all() as Array<{ name: string }>).map(
      (index) => index.name,
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        "output_history_path_at",
        "output_history_path_revision_at",
        "output_history_dedupe",
      ]),
    );
  });

  it("按内容计算 sha256，规范化相对/绝对路径并只返回必要字段", async () => {
    await write("docs/note.txt", "alpha\n");
    const absoluteReadme = await write("README.md", "beta");
    const pending = recordChanges([
      { path: "docs/note.txt", kind: "add" },
      { path: absoluteReadme, kind: "update" },
    ]);
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).resolves.toEqual({ recorded: 2, skipped: 0 });

    const rows = recent(db, "topic-a", "docs/note.txt");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      sessionId: "session-1",
      turnId: "turn-1",
      kind: "add",
      revision: sha256("alpha\n"),
      at: expect.any(Number),
    });
    expect(Object.keys(rows[0])).toEqual(["sessionId", "turnId", "kind", "revision", "at"]);
    expect(recent(db, "topic-a", "README.md")[0]).toMatchObject({
      kind: "update",
      revision: sha256("beta"),
    });

    const raw = db.prepare("SELECT * FROM output_history ORDER BY id").all();
    expect(raw).toHaveLength(2);
    expect(raw.map((row: any) => row.relative_path)).toEqual(["docs/note.txt", "README.md"]);
    for (const row of raw) {
      const serialized = JSON.stringify(row);
      expect(serialized).not.toContain("alpha");
      expect(serialized).not.toContain("beta");
      expect(serialized).not.toContain(root);
    }
  });

  it("按课题与精确相对路径隔离，revision 只做完全匹配", async () => {
    await write("src/a.ts", "content");
    await write("src/a.ts.bak", "backup");
    await recordChanges(
      [
        { path: "src/a.ts", kind: "update" },
        { path: "src/a.ts.bak", kind: "update" },
      ],
      { sessionId: "s-a" },
    );
    await recordChanges([{ path: "src/a.ts", kind: "update" }], {
      topicId: "topic-b",
      sessionId: "s-b",
    });

    const aRows = recent(db, "topic-a", "src/a.ts");
    expect(aRows).toEqual([expect.objectContaining({ sessionId: "s-a" })]);
    expect(recent(db, "topic-b", "src/a.ts")).toEqual([expect.objectContaining({ sessionId: "s-b" })]);
    expect(recent(db, "topic-a", "src/a")).toEqual([]);
    expect(recent(db, "topic-a", "src/a.ts", sha256("content"))).toHaveLength(1);
    expect(recent(db, "topic-a", "src/a.ts", sha256("content").slice(0, 16))).toEqual([]);
    expect(recent(db, "topic-a", "src/a.ts", "0".repeat(64))).toEqual([]);
    if (path.sep === "\\") {
      expect(recent(db, "topic-a", "src\\a.ts")).toEqual(aRows);
    }
  });

  it("跳过根外路径、禁止目录、敏感文件、链接与目录，合法项仍记录", async () => {
    const outside = await fs.mkdtemp(path.join(tmpdir(), "dashbear-output-history-outside-"));
    try {
      await fs.writeFile(path.join(outside, "outside.txt"), "outside");
      const linkType = process.platform === "win32" ? "junction" : "dir";
      await fs.symlink(outside, path.join(root, "linked"), linkType);

      await write("safe.txt", "safe");
      await write(".dashbear/topic-auth.json", "{}");
      await write(".git/HEAD", "ref: refs/heads/main");
      await write(".env", "SECRET=1");
      await write("keys/id_rsa", "private");
      await write("keys/server.pem", "private");
      await write("config/credentials.json", "{}");
      const hardSource = await write("hard-source.txt", "hard");
      await fs.link(hardSource, path.join(root, "hard.txt"));
      await fs.mkdir(path.join(root, "plain-dir"), { recursive: true });

      const result = await recordChanges([
        { path: "safe.txt", kind: "update" },
        { path: "../outside.txt", kind: "update" },
        { path: path.join(outside, "outside.txt"), kind: "update" },
        { path: ".dashbear/topic-auth.json", kind: "update" },
        { path: ".git/HEAD", kind: "update" },
        { path: ".env", kind: "update" },
        { path: "keys/id_rsa", kind: "update" },
        { path: "keys/server.pem", kind: "update" },
        { path: "config/credentials.json", kind: "update" },
        { path: "linked/outside.txt", kind: "update" },
        { path: "hard.txt", kind: "update" },
        { path: "plain-dir", kind: "update" },
        { path: root, kind: "update" },
      ]);

      expect(result).toEqual({ recorded: 1, skipped: 12 });
      const rows = db
        .prepare("SELECT relative_path FROM output_history ORDER BY id")
        .all() as Array<{ relative_path: string }>;
      expect(rows.map((row) => row.relative_path)).toEqual(["safe.txt"]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("限制单批数量和单文件大小，并校验入口参数", async () => {
    await write("small.txt", "small");
    const bigFile = path.join(root, "big.bin");
    const handle = await fs.open(bigFile, "w");
    try {
      await handle.truncate(MAX_FILE_BYTES + 1);
    } finally {
      await handle.close();
    }

    await expect(
      recordChanges([
        { path: "small.txt", kind: "update" },
        { path: "big.bin", kind: "update" },
      ]),
    ).resolves.toEqual({ recorded: 1, skipped: 1 });
    expect(recent(db, "topic-a", "small.txt")).toHaveLength(1);
    expect(recent(db, "topic-a", "big.bin")).toEqual([]);

    const tooMany = Array.from({ length: MAX_CHANGES + 1 }, (_, index) => ({
      path: `bulk/${index}.txt`,
    }));
    await expect(recordChanges(tooMany)).rejects.toThrow();
    await expect(
      record(db, { topicId: "topic-a", sessionId: "s", turnId: "t", root: "relative", changes: [] }),
    ).rejects.toThrow();
    await expect(
      record(db, { topicId: "", sessionId: "s", turnId: "t", root, changes: [] }),
    ).rejects.toThrow();
    await expect(
      record(db, { topicId: "topic-a", sessionId: "s", turnId: "t", root, changes: "nope" }),
    ).rejects.toThrow();
    await expect(
      record(db, {
        topicId: "topic-a",
        sessionId: "s",
        turnId: "t",
        root: path.join(root, "missing"),
        changes: [{ path: "x.txt" }],
      }),
    ).rejects.toThrow();
  });

  it("重试去重且保留原记录时间，新回合的新内容另行记录", async () => {
    const file = await write("retry.txt", "v1");
    const now = 1_800_000_000_000;
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await expect(recordChanges([{ path: "retry.txt", kind: "update" }])).resolves.toEqual({
        recorded: 1,
        skipped: 0,
      });
      const first = recent(db, "topic-a", "retry.txt");
      expect(first).toEqual([
        {
          sessionId: "session-1",
          turnId: "turn-1",
          kind: "update",
          revision: sha256("v1"),
          at: now,
        },
      ]);

      spy.mockReturnValue(now + 10_000);
      await expect(recordChanges([{ path: file, kind: "update" }])).resolves.toEqual({
        recorded: 0,
        skipped: 0,
      });
      expect(recent(db, "topic-a", "retry.txt")).toEqual(first);

      await fs.writeFile(file, "v2");
      await expect(
        recordChanges([{ path: "retry.txt", kind: "update" }], { turnId: "turn-2" }),
      ).resolves.toEqual({ recorded: 1, skipped: 0 });
      const rows = recent(db, "topic-a", "retry.txt");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        turnId: "turn-2",
        revision: sha256("v2"),
        at: now + 10_000,
      });
      expect(rows[1]).toEqual(first[0]);
    } finally {
      spy.mockRestore();
    }
  });

  it("删除独立记录并去重，最近为删除时默认返回空，指定 revision 仍精确匹配", async () => {
    await write("report.md", "v1");
    await recordChanges([{ path: "report.md", kind: "add" }], { sessionId: "s1", turnId: "t1" });
    await fs.unlink(path.join(root, "report.md"));
    await recordChanges([{ path: "report.md", kind: "delete" }], { sessionId: "s2", turnId: "t2" });
    await recordChanges([{ path: "report.md", kind: "delete" }], { sessionId: "s2", turnId: "t2" });

    expect(recent(db, "topic-a", "report.md")).toEqual([]);
    const deleteRows = db
      .prepare("SELECT kind, revision, session_id FROM output_history WHERE kind = 'delete'")
      .all() as Array<{ kind: string; revision: string | null; session_id: string }>;
    expect(deleteRows).toEqual([{ kind: "delete", revision: null, session_id: "s2" }]);
    expect(recent(db, "topic-a", "report.md", sha256("v1"))).toEqual([
      expect.objectContaining({
        sessionId: "s1",
        turnId: "t1",
        kind: "add",
        revision: sha256("v1"),
      }),
    ]);

    await write("report.md", "v2");
    await recordChanges([{ path: "report.md", kind: "add" }], { sessionId: "s3", turnId: "t3" });
    const after = recent(db, "topic-a", "report.md");
    expect(after.map((row: any) => [row.sessionId, row.kind])).toEqual([
      ["s3", "add"],
      ["s2", "delete"],
      ["s1", "add"],
    ]);
    expect(after[0].revision).toBe(sha256("v2"));
  });

  it("recent 按新到旧最多返回 10 条，指定旧 revision 不受默认窗口影响", async () => {
    const spy = vi.spyOn(Date, "now").mockReturnValue(1_900_000_000_000);
    try {
      for (let index = 1; index <= 12; index += 1) {
        await write("many.txt", `v${index}`);
        await recordChanges([{ path: "many.txt", kind: "update" }], {
          sessionId: `s${index}`,
          turnId: `t${index}`,
        });
      }
      const rows = recent(db, "topic-a", "many.txt");
      expect(rows).toHaveLength(RECENT_LIMIT);
      expect(rows.map((row: any) => row.turnId)).toEqual([
        "t12",
        "t11",
        "t10",
        "t9",
        "t8",
        "t7",
        "t6",
        "t5",
        "t4",
        "t3",
      ]);
      expect(rows.every((row: any) => row.at === 1_900_000_000_000)).toBe(true);
      expect(recent(db, "topic-a", "many.txt", sha256("v1"))).toEqual([
        expect.objectContaining({ turnId: "t1", revision: sha256("v1") }),
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("不根据文件时间戳推断作者，外部触碰文件不会生成历史", async () => {
    const file = await write("timestamps.txt", "content");
    const oldTime = new Date("2001-02-03T04:05:06.000Z");
    await fs.utimes(file, oldTime, oldTime);
    const now = 1_950_000_000_000;
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await recordChanges([{ path: "timestamps.txt", kind: "add" }], {
        sessionId: "explicit-session",
        turnId: "explicit-turn",
      });
      const rows = recent(db, "topic-a", "timestamps.txt");
      expect(rows).toEqual([
        {
          sessionId: "explicit-session",
          turnId: "explicit-turn",
          kind: "add",
          revision: sha256("content"),
          at: now,
        },
      ]);
      await fs.utimes(file, new Date(), new Date());
      await fs.readFile(file);
      expect(recent(db, "topic-a", "timestamps.txt")).toEqual(rows);
      expect(db.prepare("SELECT COUNT(*) AS count FROM output_history").get()).toMatchObject({ count: 1 });
    } finally {
      spy.mockRestore();
    }
  });

  it("kind 缺省为 update，常见删除别名归一为 delete", async () => {
    await write("kind.txt", "x");
    await recordChanges([{ path: "kind.txt" }]);
    expect(recent(db, "topic-a", "kind.txt")[0]).toMatchObject({ kind: "update" });
    await fs.unlink(path.join(root, "kind.txt"));
    await recordChanges([{ path: "kind.txt", kind: "removed" }], {
      sessionId: "session-2",
      turnId: "turn-2",
    });
    expect(recent(db, "topic-a", "kind.txt")).toEqual([]);
    const kinds = db
      .prepare("SELECT kind FROM output_history ORDER BY id")
      .all() as Array<{ kind: string }>;
    expect(kinds.map((row) => row.kind)).toEqual(["update", "delete"]);
  });
});
