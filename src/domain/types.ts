import { z } from "zod";

export const callerKindSchema = z.enum(["external-agent", "dsh-session", "user-ui"]);
export type CallerKind = z.infer<typeof callerKindSchema>;

export interface CallerIdentity {
  id: string;
  kind: CallerKind;
}

export interface CallerWithTokenHash extends CallerIdentity {
  tokenHash: Buffer;
}

export const topicStatusSchema = z.enum(["active", "archived"]);
export type TopicStatus = z.infer<typeof topicStatusSchema>;

export const topicPreferencesSchema = z.record(z.string(), z.unknown());
export type TopicPreferences = z.infer<typeof topicPreferencesSchema>;

export interface Topic {
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  status: TopicStatus;
  version: number;
  owner: {
    id: string;
    kind: CallerKind;
  };
  preferences: TopicPreferences;
  createdAt: string;
  updatedAt: string;
}

export interface TopicRecord extends Topic {
  workspaceKey: string;
}

export interface TopicTrace {
  readonly traceId: string;
  step(name: string, details?: Record<string, unknown>): void;
}
