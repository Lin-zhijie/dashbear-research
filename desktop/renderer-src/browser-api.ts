export type BrowserItem = { id: string; url: string; title: string; createdAt: number; text?: string };
export type BrowserSite = { origin: string; cookies: number };
export type BrowserSection = "bookmarks" | "history" | "excerpts" | "passwords" | "sites";
export interface BrowserLibrary {
  bookmarks: BrowserItem[];
  history: BrowserItem[];
  excerpts: BrowserItem[];
  passwords: { id: string; origin: string; username: string; createdAt: number }[];
  passwordsAvailable: boolean;
}
export type BrowserAction =
  | { kind: "bookmark"; id?: string; url: string; title: string }
  | { kind: "excerpt"; url: string; title: string; text: string }
  | { kind: "password"; id?: string; origin: string; username: string; password: string }
  | { kind: "fill"; id: string }
  | { kind: "remove"; collection: keyof Pick<BrowserLibrary, "bookmarks" | "history" | "excerpts" | "passwords">; id: string }
  | { kind: "clearHistory" };
export interface BrowserEvent {
  lease: string;
  type: "open" | "selection" | "ask" | "excerpt" | "new" | "close" | "address" | "bookmark" | "find" | "dirty";
  url?: string;
  title?: string;
  text?: string;
}
export interface BrowserApi {
  acquire(topicId: string, mode?: "preview"): Promise<{ lease: string; partition: string }>;
  release(lease: string): Promise<void>;
  subscribe(handler: (event: BrowserEvent) => void): () => void;
  library(topicId: string): Promise<BrowserLibrary>;
  change(topicId: string, action: BrowserAction, lease?: string): Promise<BrowserLibrary>;
  sites(topicId: string): Promise<BrowserSite[]>;
  clear(topicId: string, origin?: string): Promise<void>;
}
