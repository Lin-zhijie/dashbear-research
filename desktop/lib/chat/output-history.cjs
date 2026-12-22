const { createHash } = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_CHANGES = 200;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const RECENT_LIMIT = 10;

const BLOCKED_SEGMENTS = new Set([
  ".dashbear",
  ".git",
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
]);
const SENSITIVE_NAMES = new Set([
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  ".htpasswd",
  ".dockercfg",
  ".pgpass",
  ".my.cnf",
  "auth.json",
  "token.json",
  "cookies",
  "cookies.txt",
  "topic-auth.json",
  "service-account.json",
  "credentials.json",
  "secrets.json",
]);
const SENSITIVE_SUFFIXES = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".ppk",
  ".kdbx",
  ".ovpn",
  ".age",
  ".secret",
  ".secrets",
  ".token",
]);
const SENSITIVE_NAME_PATTERN =
  /(?:^|[._-])(?:secret|secrets|passwd|password|credential|credentials|token|apikey|api[_-]?key|private[_-]?key)(?:[._-]|$)/i;
const DELETE_KINDS = new Set(["delete", "deleted", "remove", "removed", "rm"]);

function assertDb(db) {
  if (!db || typeof db.exec !== "function" || typeof db.prepare !== "function") {
    throw new TypeError("db 必须是 node:sqlite DatabaseSync 实例");
  }
}

function init(db) {
  assertDb(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS output_history (
      id INTEGER PRIMARY KEY,
      topic_id TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      revision TEXT,
      at INTEGER NOT NULL,
      CHECK ((kind = 'delete' AND revision IS NULL) OR (kind <> 'delete' AND revision IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS output_history_path_at
      ON output_history(topic_id, relative_path, at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS output_history_path_revision_at
      ON output_history(topic_id, relative_path, revision, at DESC, id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS output_history_dedupe
      ON output_history(topic_id, relative_path, session_id, turn_id, kind, COALESCE(revision, ''));
  `);
  return db;
}

function normalizeKind(value) {
  if (typeof value !== "string") return "update";
  const kind = value.trim().toLowerCase();
  if (!kind) return "update";
  if (DELETE_KINDS.has(kind)) return "delete";
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(kind) ? kind : "update";
}

function isBlockedPath(relativePath) {
  const parts = relativePath.split("/");
  for (const part of parts) {
    if (BLOCKED_SEGMENTS.has(part.toLowerCase())) return true;
  }
  const name = parts[parts.length - 1].toLowerCase();
  if (!name) return true;
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) return true;
  if (SENSITIVE_NAMES.has(name)) return true;
  if (/^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)/.test(name)) return true;
  if (/^(?:secrets?|credentials?)(?:\.|$)/.test(name)) return true;
  if (SENSITIVE_NAME_PATTERN.test(name)) return true;
  const dot = name.lastIndexOf(".");
  return dot >= 0 && SENSITIVE_SUFFIXES.has(name.slice(dot));
}

function normalizeQueryPath(value) {
  if (typeof value !== "string" || !value || value.includes("\0") || path.isAbsolute(value)) return null;
  const slashed = path.sep === "\\" ? value.replace(/\\/g, "/") : value;
  if (slashed.startsWith("/") || /^[a-zA-Z]:/.test(slashed)) return null;
  const parts = [];
  for (const part of slashed.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}

function relativeInside(root, candidate) {
  const relative = path.relative(root, candidate);
  if (!relative || relative === "." || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    return null;
  }
  return relative;
}

function platformRelativeToStored(relative) {
  const parts = relative.split(path.sep);
  if (!parts.length || parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts.join("/");
}

function resolveChangePath(givenRoot, canonicalRoot, rawPath) {
  if (typeof rawPath !== "string" || !rawPath || rawPath.includes("\0")) return null;
  if (path.isAbsolute(rawPath)) {
    const candidate = path.resolve(rawPath);
    const fromCanonical = relativeInside(canonicalRoot, candidate);
    if (fromCanonical !== null) return platformRelativeToStored(fromCanonical);
    const fromGiven = relativeInside(givenRoot, candidate);
    return fromGiven === null ? null : platformRelativeToStored(fromGiven);
  }
  if (/^[a-zA-Z]:/.test(rawPath)) return null;
  const candidate = path.resolve(canonicalRoot, rawPath);
  const relative = relativeInside(canonicalRoot, candidate);
  return relative === null ? null : platformRelativeToStored(relative);
}

async function resolveRoot(root) {
  if (typeof root !== "string" || !root || root.includes("\0") || !path.isAbsolute(root)) {
    throw new TypeError("root 必须是课题的绝对路径");
  }
  const givenRoot = path.resolve(root);
  let canonicalRoot;
  try {
    canonicalRoot = await fs.realpath(givenRoot);
    const stat = await fs.stat(canonicalRoot);
    if (!stat.isDirectory()) throw new TypeError("root 必须是目录");
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new Error("课题根目录不存在或无法访问");
  }
  return { givenRoot, canonicalRoot };
}

async function inspectPath(canonicalRoot, relativePath, deletion) {
  const parts = relativePath.split("/");
  let current = canonicalRoot;
  let targetStat = null;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    if (relativeInside(canonicalRoot, current) === null) return { ok: false };
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        return deletion ? { ok: true, missing: true } : { ok: false };
      }
      throw error;
    }
    if (stat.isSymbolicLink()) return { ok: false };
    const last = index === parts.length - 1;
    if (!last) {
      if (!stat.isDirectory()) return { ok: false };
      continue;
    }
    targetStat = stat;
  }
  if (!targetStat || targetStat.nlink !== 1) return { ok: false };
  const realTarget = await fs.realpath(current);
  if (relativeInside(canonicalRoot, realTarget) === null) return { ok: false };
  if (deletion) return targetStat.isFile() ? { ok: true } : { ok: false };
  if (!targetStat.isFile() || targetStat.size > MAX_FILE_BYTES) return { ok: false };
  return { ok: true, target: current };
}

async function hashFile(target) {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const handle = await fs.open(target, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES) return null;
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > MAX_FILE_BYTES) return null;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function record(db, input) {
  assertDb(db);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("record 参数无效");
  }
  const { topicId, sessionId, turnId, root, changes } = input;
  for (const [name, value] of [
    ["topicId", topicId],
    ["sessionId", sessionId],
    ["turnId", turnId],
  ]) {
    if (typeof value !== "string" || !value.trim() || value.length > 512 || value.includes("\0")) {
      throw new TypeError(`${name} 无效`);
    }
  }
  if (!Array.isArray(changes)) throw new TypeError("changes 必须是数组");
  if (changes.length > MAX_CHANGES) throw new RangeError(`单次最多记录 ${MAX_CHANGES} 个文件变更`);

  const { givenRoot, canonicalRoot } = await resolveRoot(root);
  if (!changes.length) return { recorded: 0, skipped: 0 };

  const at = Date.now();
  const rows = [];
  let skipped = 0;
  for (const change of changes) {
    if (!change || typeof change !== "object" || typeof change.path !== "string") {
      skipped += 1;
      continue;
    }
    const relativePath = resolveChangePath(givenRoot, canonicalRoot, change.path);
    if (!relativePath || isBlockedPath(relativePath)) {
      skipped += 1;
      continue;
    }
    const kind = normalizeKind(change.kind);
    const deletion = kind === "delete";
    try {
      const inspected = await inspectPath(canonicalRoot, relativePath, deletion);
      if (!inspected.ok) {
        skipped += 1;
        continue;
      }
      if (deletion) {
        rows.push({ topicId, relativePath, sessionId, turnId, kind, revision: null, at });
        continue;
      }
      const revision = await hashFile(inspected.target);
      if (!revision) {
        skipped += 1;
        continue;
      }
      rows.push({ topicId, relativePath, sessionId, turnId, kind, revision, at });
    } catch (error) {
      if (error && typeof error.code === "string") {
        skipped += 1;
        continue;
      }
      throw error;
    }
  }
  if (!rows.length) return { recorded: 0, skipped };

  const insert = db.prepare(
    `INSERT OR IGNORE INTO output_history
      (topic_id, relative_path, session_id, turn_id, kind, revision, at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let recorded = 0;
  const nested = db.isTransaction === true;
  if (!nested) db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const result = insert.run(
        row.topicId,
        row.relativePath,
        row.sessionId,
        row.turnId,
        row.kind,
        row.revision,
        row.at,
      );
      recorded += Number(result.changes) || 0;
    }
    if (!nested) db.exec("COMMIT");
  } catch (error) {
    if (!nested) db.exec("ROLLBACK");
    throw error;
  }
  return { recorded, skipped };
}

function recent(db, topicId, relativePath, revision) {
  assertDb(db);
  if (typeof topicId !== "string" || !topicId.trim() || topicId.includes("\0")) return [];
  const normalizedPath = normalizeQueryPath(relativePath);
  if (!normalizedPath || isBlockedPath(normalizedPath)) return [];
  const hasRevision = revision !== undefined && revision !== null;
  if (hasRevision && typeof revision !== "string") return [];

  if (!hasRevision) {
    const latest = db
      .prepare(
        `SELECT kind FROM output_history
         WHERE topic_id = ? AND relative_path = ?
         ORDER BY at DESC, id DESC LIMIT 1`,
      )
      .get(topicId, normalizedPath);
    if (!latest || latest.kind === "delete") return [];
  }

  const rows = hasRevision
    ? db
        .prepare(
          `SELECT session_id, turn_id, kind, revision, at FROM output_history
           WHERE topic_id = ? AND relative_path = ? AND revision = ?
           ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .all(topicId, normalizedPath, revision, RECENT_LIMIT)
    : db
        .prepare(
          `SELECT session_id, turn_id, kind, revision, at FROM output_history
           WHERE topic_id = ? AND relative_path = ?
           ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .all(topicId, normalizedPath, RECENT_LIMIT);

  return rows.map((row) => ({
    sessionId: row.session_id,
    turnId: row.turn_id,
    kind: row.kind,
    revision: row.revision ?? null,
    at: row.at,
  }));
}

module.exports = {
  MAX_CHANGES,
  MAX_FILE_BYTES,
  RECENT_LIMIT,
  init,
  record,
  recent,
};
