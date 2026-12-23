import type { ChatModel, ChatProvider, ChatSelection } from "../../chat-types.js";
import type { ModelCatalog } from "./modelCatalog.js";
import { providers } from "./logic.js";

export type Catalogs = Partial<Record<ChatProvider, ModelCatalog>>;
export interface ModelChoice {
  provider: ChatProvider;
  model: ChatModel | undefined;
  key: string;
  current: boolean;
}

// 同名模型可以来自不同登录或服务。完整路径也是键盘定位的依据，迟到的目录不能挪走光标。
export function modelChoices(
  visible: ChatProvider[],
  catalogs: Catalogs,
  current: ChatSelection,
  query: string,
) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  const rows: ModelChoice[] = [];
  const seen = new Set<string>();
  for (const provider of visible) {
    const add = (model?: ChatModel) => {
      if (terms[0]) {
        const target = [providers[provider], provider, model?.label ?? "默认模型", model?.group, model?.id]
          .join(" ")
          .toLowerCase();
        if (!terms.every((term) => target.includes(term))) return;
      }
      const key = JSON.stringify([provider, model?.profileId, model?.id]);
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({
        provider,
        model,
        key,
        current:
          provider === current.provider &&
          model?.id === current.model &&
          model?.profileId === current.profileId,
      });
    };
    add();
    for (const model of catalogs[provider]?.models ?? []) add(model);
  }
  // 超长目录重新展开时，把当前项放在首屏，避免为定位勾选项渲染数千个按钮。
  if (!terms[0]) {
    const selected = rows.findIndex((row) => row.current);
    if (selected >= 100) rows.unshift(...rows.splice(selected, 1));
  }
  return rows;
}

const efforts: Record<string, string> = {
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
  ultra: "极高",
};
export function effortLabel(value?: string) {
  return value ? (efforts[value] ?? value) : "默认";
}
export function reroutes(session: ChatSelection, next: Partial<ChatSelection>) {
  return (
    (next.provider !== undefined && next.provider !== session.provider) ||
    (Object.hasOwn(next, "model") && next.profileId !== session.profileId)
  );
}
