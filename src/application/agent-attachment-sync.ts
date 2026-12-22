import { readFileSync, realpathSync, watchFile, unwatchFile, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { z } from "zod";
import { topicAuthPath, validForTopic } from "./topic-auth-service.js";
import type { TopicService } from "./topic-service.js";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TopicRecord } from "../domain/types.js";
import type { PluginHost } from "./plugin-host.js";

export interface TopicAgentsResult {
  workspaceRoot: string;
  targetPath: string;
  exists: boolean;
  installed: boolean;
  inSync: boolean;
  changed: boolean;
  skipped: boolean;
  reason?: string;
  error?: string;
}

interface RawTopicAgentsResult {
  targetPath: string;
  exists: boolean;
  installed: boolean;
  inSync: boolean;
  changed?: boolean;
  skipped?: boolean;
  reason?: string;
}

interface AttachmentsOptions {
  plugins?: ReturnType<PluginHost["enabledManifests"]> | undefined;
  policy?: string;
  guard?: () => void;
  expectedHash?: string | null;
  onlyOutdated?: boolean;
  topicId?: string;
}

interface State extends RawTopicAgentsResult {
  status: string;
  hash?: string | null;
  actual?: string | null;
  document?: { renderedText: string; segments: unknown[] };
  canCreate?: boolean;
}
interface EditorState extends State {
  userContent: string;
  managedBlock: string;
  hash: string | null;
}
interface AttachmentsModule {
  defaultPolicyPath(): string;
  buildManagedDocument(options: AttachmentsOptions): NonNullable<State["document"]>;
  getTopicAgentsState(root: string, options: AttachmentsOptions): Promise<State>;
  readTopicAgents(root: string, options: AttachmentsOptions): Promise<EditorState>;
  writeTopicAgents(root: string, input: unknown, options: AttachmentsOptions): Promise<EditorState>;
  topicAgentsPath(workspaceRoot: string): string;
  ensureTopicAgentsBlock(workspaceRoot: string, options?: AttachmentsOptions): Promise<State>;
  removeTopicAgentsBlockSync(workspaceRoot: string): RawTopicAgentsResult;
}

const require = createRequire(import.meta.url);
const modulePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "shared",
  "agent-attachments.cjs",
);
const attachments = require(modulePath) as AttachmentsModule;

function toResult(topic: TopicRecord, raw: RawTopicAgentsResult): TopicAgentsResult {
  return {
    workspaceRoot: topic.workspaceRoot,
    targetPath: raw.targetPath,
    exists: raw.exists,
    installed: raw.installed,
    inSync: raw.inSync,
    changed: raw.changed === true,
    skipped: raw.skipped === true,
    ...(raw.reason === undefined ? {} : { reason: raw.reason }),
  };
}

/**
 * 注入或更新一个课题工作区的受管区块（核心主干 + 动态已启用插件发现段）。
 */
export async function syncTopicAgentsBlock(
  topic: TopicRecord,
  pluginHost?: PluginHost,
): Promise<TopicAgentsResult> {
  const raw = await attachments.ensureTopicAgentsBlock(topic.workspaceRoot, {
    plugins: pluginHost?.enabledManifests(),
    topicId: topic.id,
  });
  return toResult(topic, raw);
}

/** 批量同步；单个课题失败只记录错误，不影响其余课题，也不影响内核可用性。 */
export async function syncTopicAgentsBlocks(
  topics: TopicRecord[],
  pluginHost?: PluginHost,
): Promise<TopicAgentsResult[]> {
  const results: TopicAgentsResult[] = [];
  for (const topic of topics) {
    try {
      results.push(await syncTopicAgentsBlock(topic, pluginHost));
    } catch (error) {
      console.error(
        `Failed to inject DashBear AGENTS.md managed block for ${topic.workspaceRoot}`,
        error,
      );
      results.push({
        workspaceRoot: topic.workspaceRoot,
        targetPath: attachments.topicAgentsPath(topic.workspaceRoot),
        exists: false,
        installed: false,
        inSync: false,
        changed: false,
        skipped: true,
        reason: "error",
        error: (error as Error).message,
      });
    }
  }
  return results;
}

/** 同步移除课题工作区 AGENTS.md 的受管区块；失败只记录，不阻断课题删除或归档。 */
export function removeTopicAgentsBlock(workspaceRoot: string): boolean {
  try {
    return attachments.removeTopicAgentsBlockSync(workspaceRoot).changed === true;
  } catch (error) {
    console.error(
      `Failed to remove DashBear AGENTS.md managed block in ${workspaceRoot}`,
      error,
    );
    return false;
  }
}

// 管理端只传课题 ID。所有路径、模板与实际已加载插件快照由同一个内核解析。
const topicId = z.string().regex(/^top_[0-9a-f-]{36}$/i);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preview"), topicId: topicId.optional() }),
  z.strictObject({ action: z.literal("inspect") }),
  z.strictObject({ action: z.literal("sync"), sourceVersion: digest, scope: z.enum(["outdated", "single", "install"]),
    topicId: topicId.optional(), expectedHash: digest.nullable().optional() }),
  z.strictObject({ action: z.literal("read"), topicId }),
  z.strictObject({ action: z.literal("save"), topicId, expectedHash: digest.nullable(), userContent: z.string() }),
]);

const actor = { id: "l1", kind: "user-ui" } as const;
const trace = { traceId: "l1", step() {} };
type Registry = Pick<TopicService, "listTopics" | "getTopic">;

export function activeTopics(registry: Registry) {
  const topics: TopicRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = registry.listTopics(actor, { status: "active", limit: 100, ...(cursor ? { cursor } : {}) }, trace);
    topics.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return topics;
}

// 同批最多四个文件在读，保持列表顺序。单题失败不阻断同批其它课题。
async function mapTopics<T>(topics: TopicRecord[], fn: (topic: TopicRecord) => Promise<T>) {
  const rows: T[] = [];
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(4, topics.length) }, async () => {
    while (index < topics.length) {
      const i = index++;
      rows[i] = await fn(topics[i]!);
    }
  }));
  return rows;
}

function source(host: PluginHost, policyPath: string) {
  const policy = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(policyPath));
  if (!policy.includes("{{BOOTSTRAP_CALL}}") && !policy.includes('research_get_guidance(category="bootstrap")')) {
    throw Error("L1 模板缺少主干启动入口，已停止同步");
  }
  const options = { policy, plugins: structuredClone(host.enabledManifests()) };
  const document = attachments.buildManagedDocument(options);
  const sourceVersion = createHash("sha256").update(JSON.stringify(document)).digest("hex");
  return { options, sourceVersion, document };
}

export class L1Service {
  private timer?: NodeJS.Timeout;
  private pending = new Set<string>();
  private all = false;
  private running: Promise<void> | undefined;
  private syncedVersion = "";

  constructor(private registry: Registry, private host: PluginHost,
    private policyPath = attachments.defaultPolicyPath()) {}

  private check(topic: TopicRecord) {
    const current = this.registry.getTopic(actor, topic.id, trace);
    const auth = topicAuthPath(topic);
    if (current.status !== "active" || current.workspaceRoot !== topic.workspaceRoot ||
        realpathSync(topic.workspaceRoot).toLowerCase() !== current.workspaceKey ||
        lstatSync(path.dirname(auth)).isSymbolicLink() || !lstatSync(auth).isFile() ||
        !validForTopic(JSON.parse(readFileSync(auth, "utf8")), current)) {
      throw Error("登记、课题认证或工作区路径已变化");
    }
  }

  private options(topic: TopicRecord, snapshot: ReturnType<typeof source>) {
    this.check(topic);
    return { ...snapshot.options, topicId: topic.id, guard: () => {
      this.check(topic);
      if (source(this.host, this.policyPath).sourceVersion !== snapshot.sourceVersion) throw Error("L1 来源已变化，请刷新");
    } };
  }

  private async batch(topics: TopicRecord[], snapshot: ReturnType<typeof source>, write?: AttachmentsOptions,
    registrations?: Set<string>) {
    return mapTopics(topics, async topic => {
      const meta = { topicId: topic.id, title: topic.title, workspaceRoot: topic.workspaceRoot };
      try {
        const options = this.options(topic, snapshot);
        // 后台只有本次明确登记的课题可以首次注入，不能把用户移除的标记静默补回。
        const state = write
          ? await attachments.ensureTopicAgentsBlock(topic.workspaceRoot, { ...options, ...write,
            ...(registrations ? { onlyOutdated: !registrations.has(topic.id) } : {}) })
          : await attachments.getTopicAgentsState(topic.workspaceRoot, options);
        const outcome = state.skipped ? "skipped" : state.changed ? "changed" : "unchanged";
        return { ...meta, status: state.status, hash: state.hash, canCreate: state.canCreate, reason: state.reason,
          ...(write ? { outcome } : {}) };
      } catch (error) {
        return { ...meta, status: "unreadable_or_missing", reason: String(error), outcome: write ? "failed" : undefined };
      }
    });
  }

  async execute(input: unknown) {
    const req = requestSchema.parse(input);
    const snapshot = source(this.host, this.policyPath);
    const { sourceVersion, document } = snapshot;
    const id = "topicId" in req ? req.topicId : undefined;
    const topic = id ? this.registry.getTopic(actor, id, trace) : undefined;
    switch (req.action) {
      case "preview": {
        const info = { sourceVersion, policyPath: this.policyPath, pendingRestart: this.host.pendingRestart(),
          diagnostics: this.host.discoveryDiagnostics().map(d => d.message) };
        if (!topic) return { ...info, document };
        const state = await attachments.getTopicAgentsState(topic.workspaceRoot, this.options(topic, snapshot));
        return { ...info, document: state.document ?? attachments.buildManagedDocument({ ...snapshot.options, topicId: topic.id }),
          actual: state.actual, status: state.status, reason: state.reason, hash: state.hash };
      }
      case "inspect":
        return { sourceVersion, topics: await this.batch(activeTopics(this.registry), snapshot) };
      case "sync": {
        if (req.sourceVersion !== sourceVersion) throw Error("L1 来源已变化，请刷新");
        const bulk = req.scope === "outdated";
        if (bulk ? !!topic : !topic || req.expectedHash === undefined) throw Error("请选择同步范围并刷新课题基线");
        const rows = await this.batch(topic ? [topic] : activeTopics(this.registry), snapshot, {
          onlyOutdated: req.scope !== "install",
          ...(req.expectedHash !== undefined ? { expectedHash: req.expectedHash } : {}),
        });
        return { sourceVersion, topics: rows };
      }
      case "read":
      case "save": {
        if (!topic) throw Error("缺少课题");
        const options = this.options(topic, snapshot);
        const state = req.action === "read" ? await attachments.readTopicAgents(topic.workspaceRoot, options)
          : await attachments.writeTopicAgents(topic.workspaceRoot, req, options);
        return { ...state, topic: { id: topic.id, title: topic.title, workspaceRoot: topic.workspaceRoot } };
      }
    }
  }

  // 模板替换可能经过短暂空文件。延迟合并，执行期间到达的变更留给下一批。
  start() {
    watchFile(this.policyPath, { interval: 750, persistent: false }, () => this.schedule());
    this.schedule();
  }

  schedule(id?: string) {
    if (id) this.pending.add(id);
    else this.all = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.running = (this.running ?? Promise.resolve()).then(async () => {
        const ids = this.pending;
        this.pending = new Set();
        const all = this.all;
        this.all = false;
        const snapshot = source(this.host, this.policyPath);
        const full = all && this.syncedVersion !== snapshot.sourceVersion;
        const topics = full ? activeTopics(this.registry) : [...ids].flatMap(key => {
          try { return [this.registry.getTopic(actor, key, trace)]; }
          catch (error) { console.error("L1 课题已不可用", key, error); return []; }
        });
        const rows = await this.batch(topics, snapshot, {}, ids);
        for (const row of rows) {
          if (row.reason) console.error("L1 自动同步未完成", row.topicId, row.reason);
        }
        if (full) this.syncedVersion = snapshot.sourceVersion;
      }).catch(error => console.error("L1 后台同步失败", error));
    }, 250);
    this.timer.unref();
  }

  async stop() {
    unwatchFile(this.policyPath);
    clearTimeout(this.timer);
    await this.running;
  }
}
