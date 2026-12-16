import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { KernelConfig } from "../config.js";
import type { CallerIdentity, CallerWithTokenHash } from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";

export interface AuthenticatedRequest extends IncomingMessage {
  auth?: AuthInfo;
}

function readBearerToken(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

function tokenHash(token: string): Buffer {
  // Fixed-length hashes avoid leaking useful timing information while comparing tokens.
  return createHash("sha256").update(token).digest();
}

function findCaller(token: string, callers: readonly CallerWithTokenHash[]): CallerWithTokenHash | undefined {
  const actual = tokenHash(token);
  for (const caller of callers) {
    const candidate = caller.tokenHash;
    if (candidate.length === actual.length && timingSafeEqual(candidate, actual)) {
      return caller;
    }
  }
  return undefined;
}

export function authenticateRequest(request: IncomingMessage, config: KernelConfig): AuthInfo {
  const token = readBearerToken(request);
  if (token === undefined) {
    throw new ResearchError("AUTH_REQUIRED", "Missing Bearer token");
  }
  const caller = findCaller(token, config.callers);
  if (caller === undefined) {
    throw new ResearchError("AUTH_REQUIRED", "Invalid Bearer token");
  }
  const identity: CallerIdentity = {
    id: caller.id,
    kind: caller.kind,
  };
  return {
    token,
    clientId: caller.id,
    scopes: ["research:read", "research:write"],
    extra: { caller: identity },
  };
}

export function callerFromAuthInfo(authInfo: AuthInfo | undefined): CallerIdentity {
  const caller = authInfo?.extra?.caller;
  if (
    typeof caller !== "object" ||
    caller === null ||
    !("id" in caller) ||
    !("kind" in caller) ||
    typeof caller.id !== "string" ||
    (caller.kind !== "external-agent" && caller.kind !== "dsh-session" && caller.kind !== "user-ui")
  ) {
    throw new ResearchError("AUTH_REQUIRED", "Authenticated caller context is missing");
  }
  return {
    id: caller.id,
    kind: caller.kind,
  };
}
