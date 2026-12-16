# dashbear patch reconcile

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear patch reconcile --help` 核对选项。

用于修复“外部已落地，但内核还未登记”的状态差异。任何调用方都可以执行；它记录外部来源，不能冒充内核曾执行应用。

输入：runId、patchId、evidencePath（课题根目录内证据文件相对路径）、reason（至少3字）。允许核对已完成 Run，拒绝将 reversed patch 改称已应用。

内核检查 patch 归属与哈希、B→F 可计算性、当前受影响文件全部等于 F，以及证据文件可读。通过后返回 patch，状态 applied，validation.receipt 保存 origin=authorized-external、authorizedBy、原因、证据路径和 SHA256、核对时间；原创建来源仍保留。

核对成功后 patch 记为已落地，该 Run 的未落地计数随之减少。

越权为 PERMISSION_DENIED，后像不符为 PATCH_APPLY_FAILED，状态不符为 PATCH_STATUS_CONFLICT。证据只是外部操作的可核验附件，历史操作归因不能仅由当前内容证明。

本接口不写业务文件、不执行 patch、不自动提交，只把现状与登记对齐。
