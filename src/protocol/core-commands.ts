// Shared agent operations. Plugins register their own role-specific tools.
export const agentNames = new Set([
  "research_get_guidance", "research_list_topics", "research_get_topic",
  "research_list_runs", "research_get_run", "research_create_run", "research_resume_run",
  "research_get_run_progress", "research_update_run_progress",
  "research_prepare_run_workspace", "research_release_run_workspace",
  "research_create_patch", "research_validate_patch", "research_apply_patch", "research_reverse_patch",
]);

export const mcpNames = agentNames;

export const cliOperations: Readonly<Record<string, string>> = {
  research_create_topic: "topic create",
  research_update_topic: "topic update",
  research_delete_topic: "topic unregister",
  research_update_run: "run update",
  research_delete_run: "run unregister",
  research_set_run_favorite: "run favorite",
  research_topic_handoff: "handoff",
  research_reconcile_runs: "run reconcile",
  research_reconcile_patch: "patch reconcile",
  research_archive_run: "run archive",
  research_list_commits: "git log",
  research_get_commit: "git show",
};

export const guidanceWrites = new Map([
  ["/desktop/guidance/l1", "desktop_l1"],
  ["/desktop/guidance/category", "research_upsert_guidance_category"],
  ["/desktop/guidance/entry", "research_upsert_guidance_entry"],
  ["/desktop/guidance/reset", "research_reset_guidance_entry"],
  ["/desktop/guidance/flow", "research_get_guidance_flow"],
  ["/desktop/guidance/instructions", "research_manage_guidance_instructions"],
  ["/desktop/guidance/l4-rules", "research_manage_l4_rules"],
]);

export const supportsDetail = new Set([
  "research_create_run", "research_resume_run", "research_get_run",
  "research_create_patch", "research_validate_patch", "research_apply_patch", "research_reverse_patch",
]);
