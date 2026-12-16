-- 删除归档完整性核对：内核不再校验归档 manifest，也不再展示完整性状态。
DROP TABLE IF EXISTS run_integrity_status;
