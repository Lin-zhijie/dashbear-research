// A topic has one report reader, even when its outlet is hidden or moved.
// Keep the draft itself in the reader. A late cleanup must not clear a new owner.
const editing = new Map<string, symbol>();

export function trackReportEditing(topicId: string) {
  const owner = Symbol();
  editing.set(topicId, owner);
  return () => {
    if (editing.get(topicId) === owner) editing.delete(topicId);
  };
}

export function isReportEditing(topicId: string): boolean {
  return editing.has(topicId);
}

export function canSelectReport(
  current: string | null, next: string | null, dirty: boolean, saving: boolean,
) {
  if (current === next) return true;
  return !saving && (!dirty || window.confirm("当前报告有未保存修改，确定离开并丢弃草稿吗？"));
}
