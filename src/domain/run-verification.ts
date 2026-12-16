/** 一次针对某个工作区内容状态的验证记录：内核记录树哈希、命令与时间戳。 */
export interface RunVerificationRecord {
  id: string;
  runId: string;
  topicId: string;
  /** 验证针对的工作区绝对路径（独享 worktree 或正式工作区）。 */
  workspacePath: string;
  /** 验证时该工作区的内容树哈希；归档时据此判断证据是否对应当前内容。 */
  treeHash: string;
  /** 实际执行的验证命令。 */
  command: string;
  note?: string;
  createdBy: string;
  createdByKind: string;
  createdAt: string;
}
