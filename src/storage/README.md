# 存储

| 资产 | 用途 |
|---|---|
| [database.ts](database.ts) | SQLite WAL、迁移和立即事务。 |
| [topic-repository.ts](topic-repository.ts) | Topic、幂等和审计数据访问。 |
| [run-repository.ts](run-repository.ts) | Run、patch 查询与状态更新。 |
| [guidance-repository.ts](guidance-repository.ts) | 通用 / 课题经验类别、条目、作用域筛选、注册表版本、查询和写入审计。 |
| [topic-handoff-repository.ts](topic-handoff-repository.ts) | 课题级交接快照、读取和原子认领。 |
| [run-progress-repository.ts](run-progress-repository.ts) | 每个 Run 的当前进展报告、版本和状态同步。 |
| [migrations/](migrations/README.md) | 只向前数据库迁移。 |
