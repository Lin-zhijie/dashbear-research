/**
 * 后台维护阈值的初始值。管理台 Run 设置可修改本机默认值。
 * 工作区可以用 `.dashbear/governance.json` 覆盖挂起与自动归档阈值；
 * 缺省、读不到或内容非法时一律回退到本机默认值，不引入任何门禁。
 */
export const ACTIVE_WARNING_HOURS = 24;
/** 超过这个时长没有任何真实活动的未落地 Run 由内核自动挂起。 */
export const SUSPEND_AFTER_HOURS = 72;
/** 活跃池里静止超过该时长的 Run 由内核自动归档；AI 再次活动会刷新最后活动时间。 */
export const AUTO_ARCHIVE_AFTER_HOURS = 24;
