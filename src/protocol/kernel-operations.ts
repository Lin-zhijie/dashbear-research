import type { CoreRegistry } from "./core-registry.js";
import type { RunCleanup } from "../application/run-cleanup.js";
import { defaultRunSettings, type RunSettings } from "../application/run-settings.js";
import type { GuidanceService } from "../application/guidance-service.js";
import type { PatchService } from "../application/patch-service.js";
import type { PluginHost } from "../application/plugin-host.js";
import type { RunGovernanceService } from "../application/run-governance-service.js";
import type { RunProgressService } from "../application/run-progress-service.js";
import type { RunService } from "../application/run-service.js";
import type { TopicHandoffService } from "../application/topic-handoff-service.js";
import type { TopicService } from "../application/topic-service.js";
import type { WorkspaceService } from "../application/workspace-service.js";
import type { TraceSink } from "../audit/trace.js";
import type { CallerIdentity, TopicRecord } from "../domain/types.js";
import { registerGitTools } from "../tools/git-tools.js";
import { registerGuidanceTools } from "../tools/guidance-tools.js";
import { registerPatchTools } from "../tools/patch-tools.js";
import { registerRunGovernanceTools } from "../tools/run-governance-tools.js";
import { registerRunProgressTools } from "../tools/run-progress-tools.js";
import { registerRunTools } from "../tools/run-tools.js";
import { registerTopicHandoffTools } from "../tools/topic-handoff-tools.js";
import { registerTopicTools } from "../tools/topic-tools.js";
import { registerWorkspaceTools } from "../tools/workspace-tools.js";

export interface KernelOperations {
  caller: CallerIdentity;
  topicService: TopicService;
  workspaceService: WorkspaceService;
  runService: RunService;
  guidanceService: GuidanceService;
  topicHandoffService: TopicHandoffService;
  runProgressService: RunProgressService;
  runGovernanceService: RunGovernanceService;
  patchService: PatchService;
  cleanup?: RunCleanup;
  loadSettings?: () => Promise<RunSettings>;
  pluginHost?: PluginHost;
  l1?: import("../application/agent-attachment-sync.js").L1Service;
  traceSink: TraceSink;
  onTopicCreated?: (topic: TopicRecord) => void | Promise<void>;
}

// The CLI build collects definitions without starting services or invoking any handlers.
export function registerOperations(target: CoreRegistry, options: KernelOperations): void {
  const registry: CoreRegistry = {
    registerTool(name, definition, call) {
      target.registerTool(name, definition, async args => {
        const { runId } = args as Record<string, unknown>;
        const release = typeof runId === "string" ? options.cleanup?.hold(runId) : undefined;
        try {
          const result = await call(args);
          if (result.isError || !result.structuredContent ||
            !["research_create_run", "research_resume_run", "research_prepare_run_workspace"].includes(name)) {
            return result;
          }
          // Malformed settings stop maintenance. A completed write must still return its receipt.
          const cleanupPolicy = await options.loadSettings?.().catch(() => ({
            ...defaultRunSettings, tmpCleanupEnabled: false,
          })) ?? defaultRunSettings;
          const structuredContent = { ...result.structuredContent, cleanupPolicy };
          return { ...result, structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
        } finally {
          release?.();
        }
      });
    },
  };
  registerTopicTools(registry, {
    caller: options.caller,
    service: options.topicService,
    linkManifests: () => options.pluginHost?.enabledManifests() ?? [],
    traceSink: options.traceSink,
    ...(options.onTopicCreated ? { onTopicCreated: options.onTopicCreated } : {}),
  });
  registerRunTools(registry, {
    caller: options.caller,
    service: options.runService,
    traceSink: options.traceSink,
    onCallerTopic: (callerId, topicId) => {
      options.guidanceService?.recordCallerTopic?.(callerId, topicId);
    },
  });
  registerGuidanceTools(registry, {
    caller: options.caller,
    service: options.guidanceService,
    enabledPlugins: () => options.pluginHost?.enabledManifests() ?? [],
    traceSink: options.traceSink,
  });
  registerTopicHandoffTools(registry, {
    caller: options.caller,
    service: options.topicHandoffService,
    traceSink: options.traceSink,
  });
  registerRunProgressTools(registry, {
    caller: options.caller,
    service: options.runProgressService,
    traceSink: options.traceSink,
  });
  registerRunGovernanceTools(registry, {
    caller: options.caller,
    service: options.runGovernanceService,
    traceSink: options.traceSink,
  });
  registerWorkspaceTools(registry, {
    caller: options.caller,
    service: options.workspaceService,
    traceSink: options.traceSink,
  });
  registerPatchTools(registry, {
    caller: options.caller,
    service: options.patchService,
    traceSink: options.traceSink,
    governance: options.runGovernanceService,
    resolveRunContext: runId => {
      const run = options.runService?.getRunsRepository?.().findById(runId);
      return run === undefined ? undefined : { runType: run.runType, categories: run.categories };
    },
    l4RuleMatcher: context => options.guidanceService?.matchL4Rules?.(context) ?? [],
  });
  registerGitTools(registry, {
    caller: options.caller,
    service: options.workspaceService.gitService,
    traceSink: options.traceSink,
  });
}
