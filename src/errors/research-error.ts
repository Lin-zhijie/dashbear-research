export const errorCodes = [
  "AUTH_REQUIRED",
  "PERMISSION_DENIED",
  "VALIDATION_ERROR",
  "TOPIC_NOT_FOUND",
  "TOPIC_WORKSPACE_INVALID",
  "TOPIC_WORKSPACE_CONFLICT",
  "TOPIC_STATUS_CONFLICT",
  "TOPIC_VERSION_CONFLICT",
  "PROTECTION_PATH_INVALID",
  "PROTECTION_VERSION_CONFLICT",
  "PROTECTION_WRITE_FORBIDDEN",
  "RUN_NOT_FOUND",
  "RUN_VERSION_CONFLICT",
  "RUN_STATUS_CONFLICT",
  "RUN_DIRECTORY_CONFLICT",
  "RUN_WORKSPACE_CONFLICT",
  "RUN_RELEASE_CONFLICT",
  "GUIDANCE_NOT_FOUND",
  "GUIDANCE_VERSION_CONFLICT",
  "GUIDANCE_BUILTIN_READONLY",
  "HANDOFF_ALREADY_CLAIMED",
  "TOPIC_HANDOFF_NOT_FOUND",
  "RUN_PROGRESS_NOT_FOUND",
  "RUN_PROGRESS_VERSION_CONFLICT",
  "WORKSPACE_NOT_GIT",
  "WORKSPACE_OPERATION_FAILED",
  "PATCH_NOT_FOUND",
  "PATCH_STATUS_CONFLICT",
  "PATCH_VALIDATION_FAILED",
  "PATCH_APPLY_FAILED",
  "README_REQUIRED",
  "ARCHIVE_CONFLICT",
  "PATCH_REVERSE_ORDER",
  "IDEMPOTENCY_CONFLICT",
  "INTERNAL_ERROR",
] as const;

export type ResearchErrorCode = (typeof errorCodes)[number];

export class ResearchError extends Error {
  readonly code: ResearchErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ResearchErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ResearchError";
    this.code = code;
    this.details = details;
  }
}

export function normalizeResearchError(error: unknown): ResearchError {
  if (error instanceof ResearchError) return error;
  if (error instanceof Error) {
    return new ResearchError("INTERNAL_ERROR", error.message);
  }
  return new ResearchError("INTERNAL_ERROR", "Unknown internal error");
}
