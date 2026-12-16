import { useCallback, useEffect, useRef, useState } from "react";

export interface TopicDocController {
  data: any | null;
  draft: string;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  setDraft: (value: string) => void;
  reload: (forceOverwrite?: boolean) => Promise<void>;
  /** 保存成功返回 true；失败已通过 onError 报告，返回 false。 */
  save: () => Promise<boolean>;
}

export interface TopicDocOptions {
  /** 只有当前页签被选中时才加载。 */
  enabled: boolean;
  /** 课题或页签变化时用于重置并重新加载的稳定键。 */
  resetKey: string;
  load: () => Promise<any>;
  save: (draft: string, expectedHash: string | null) => Promise<any>;
  /** 从读写接口返回体里取出可编辑内容（README 为整份正文，AGENTS 为用户区块）。 */
  pickContent: (data: any) => string;
  onError?: (message: string) => void;
}

/**
 * 管理台主进程只有在应用启动时才会加载 main.cjs：渲染层热更新后调用新通道，
 * 旧主进程会返回 "No handler registered"，这里翻译成可执行的提示。
 */
export function friendlyTopicDocError(message: string): string {
  if (/No handler registered/i.test(message)) {
    return "管理台主进程还是旧版本：请完全退出管理台（托盘右键退出）后重新启动，再打开课题文档。";
  }
  return message;
}

/**
 * 一次加载完成后该如何落到草稿上：已加载过（retained）或用户有未保存草稿时绝不覆盖，
 * 只有强制重新加载（reload 按钮）才丢弃草稿。
 */
export function decideDraftAfterLoad(options: {
  loaded: boolean;
  dirty: boolean;
  forceOverwrite: boolean;
}): "keep" | "replace" {
  if (options.forceOverwrite) return "replace";
  return options.loaded || options.dirty ? "keep" : "replace";
}

/**
 * 课题级 Markdown 文档（README.md / AGENTS.md）的加载、草稿与保存。
 * 加载与保存都用 ref 取最新回调，避免内联函数导致重复拉取。
 */
export function useTopicDoc(options: TopicDocOptions): TopicDocController {
  const { enabled, resetKey } = options;
  const [data, setData] = useState<any | null>(null);
  const [draft, setDraftState] = useState("");
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const dataRef = useRef<any | null>(null);
  const loadedRef = useRef(false);
  const draftRef = useRef("");
  const dirtyRef = useRef(false);

  const reload = useCallback(async (forceOverwrite = false) => {
    setLoading(true);
    try {
      const next = await optionsRef.current.load();
      dataRef.current = next;
      setData(next);
      const decision = decideDraftAfterLoad({
        loaded: loadedRef.current,
        dirty: dirtyRef.current,
        forceOverwrite,
      });
      if (decision === "replace") {
        const content = optionsRef.current.pickContent(next);
        draftRef.current = content;
        dirtyRef.current = false;
        setDraftState(content);
        setDirty(false);
      }
      loadedRef.current = true;
    } catch (error) {
      optionsRef.current.onError?.(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    dataRef.current = null;
    loadedRef.current = false;
    draftRef.current = "";
    dirtyRef.current = false;
    setData(null);
    setDraftState("");
    setDirty(false);
  }, [resetKey]);

  useEffect(() => {
    if (!enabled) return;
    void reload(false);
  }, [enabled, resetKey, reload]);

  const setDraft = useCallback((value: string) => {
    draftRef.current = value;
    dirtyRef.current = true;
    setDraftState(value);
    setDirty(true);
  }, []);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const saved = await optionsRef.current.save(draftRef.current, dataRef.current?.hash ?? null);
      const content = optionsRef.current.pickContent(saved);
      dataRef.current = saved;
      draftRef.current = content;
      dirtyRef.current = false;
      setData(saved);
      setDraftState(content);
      setDirty(false);
      return true;
    } catch (error) {
      optionsRef.current.onError?.(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  return { data, draft, dirty, loading, saving, setDraft, reload, save };
}
