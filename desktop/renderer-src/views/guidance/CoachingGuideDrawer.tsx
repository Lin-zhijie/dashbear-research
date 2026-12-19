import React from "react";

interface CoachingGuideDrawerProps {
  open: boolean;
  onClose: () => void;
  onOpenQuickTeach: () => void;
  onInspectRawBootstrap: () => void;
}

export const CoachingGuideDrawer: React.FC<CoachingGuideDrawerProps> = ({
  open,
  onClose,
  onOpenQuickTeach,
  onInspectRawBootstrap,
}) => {
  if (!open) return null;

  return (
    <div className="db-modal-backdrop db-g-drawer-backdrop" onClick={onClose}>
      <aside
        className="db-g-help-drawer"
        role="dialog"
        aria-label="AI 调教指南"
        data-testid="coaching-guide-drawer"
        onClick={e => e.stopPropagation()}
      >
        <div className="db-g-modal-head">
          <div>
            <h3>AI 调教指南</h3>
            <p className="db-g-drawer-sub">用最直观的方式把你的规矩放进最合适的一层，让 AI 真正记住并照做</p>
          </div>
          <button type="button" className="db-btn db-btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="db-g-help-scroll">
          <section className="db-g-help-section">
            <h4>四层指导架构怎么协同工作？</h4>
            <div className="db-g-help-layers">
              <div className="db-g-help-layer-card">
                <div className="db-g-help-layer-head">
                  <strong>L1 · 入口发现（AGENTS.md）</strong>
                  <span className="db-g-badge is-builtin">开局入口</span>
                </div>
                <p>
                  每个课题工作区根目录的 <code>AGENTS.md</code> 由内核自动维护，负责在对话第一轮告诉 AI：先调用
                  <code>research_get_guidance(category="bootstrap")</code>，以及当前挂载了哪些专业插件（如文献台）。
                </p>
              </div>

              <div className="db-g-help-layer-card">
                <div className="db-g-help-layer-head">
                  <strong>L2 · 指导与方法（规范 / Playbook / 我的经验 / 插件）</strong>
                  <span className="db-g-badge is-muted">按需检索 + 总纲直达</span>
                </div>
                <p>
                  除「核心行动总纲」每次开局直接送入上下文外，其余规范、Playbook 与个人经验会在开局时以
                  <strong>标题 + 摘要 + 触发词</strong>目录形式暴露给 AI（你的自建经验会排在最前），AI 判断相关后读取全文。
                </p>
              </div>

              <div className="db-g-help-layer-card">
                <div className="db-g-help-layer-head">
                  <strong>L3 · 行为红线（Instructions）</strong>
                  <span className="db-g-badge is-always">每次开局 100% 直达</span>
                </div>
                <p>
                  所有启用的 L3 红线都会随着开局 bootstrap <strong>百分之百直接进入 AI 上下文</strong>。不需要 AI 检索匹配，适合短小、铁律级别的底线要求。
                </p>
              </div>

              <div className="db-g-help-layer-card">
                <div className="db-g-help-layer-head">
                  <strong>L4 · 动作即时提示（Just-in-Time）</strong>
                  <span className="db-g-badge is-l4">动作触发强拉动</span>
                </div>
                <p>
                  当 AI 调用 <code>create_run</code>、<code>resume_run</code>、<code>apply_patch</code> 或生成自由叙事
                  <code>README.md</code> 骨架时，内核在回执里当场弹出对应提醒，并附带可直接执行的
                  <code>nextRead</code> 强拉动指令点名让 AI 读指定 Playbook 或经验！
                </p>
              </div>
            </div>
          </section>

          <section className="db-g-help-section">
            <h4>一条规矩该放哪一层？（速查表）</h4>
            <table className="db-g-lookup-table">
              <thead>
                <tr>
                  <th>你想让 AI 记住什么</th>
                  <th>推荐放哪一层</th>
                  <th>AI 如何发现它</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>“绝对不能编造数据”“改完代码必须跑测试”这类短铁律</td>
                  <td><strong>L3 行为红线</strong></td>
                  <td>每次开局 100% 直达</td>
                </tr>
                <tr>
                  <td>“每次新建实验任务时提醒我先写对照表并读我的实验规范”</td>
                  <td><strong>L4 动作即时提示</strong></td>
                  <td>执行对应动作时当场弹出并强拉动</td>
                </tr>
                <tr>
                  <td>“做一次完整架构评审/代码改动/文献调研的分步操作流程”</td>
                  <td><strong>Playbook 剧本</strong></td>
                  <td>绑定 workflow 后动作强拉动 + 目录按需匹配</td>
                </tr>
                <tr>
                  <td>“我的论文写作口吻、图表配色偏好、常见避坑清单”</td>
                  <td><strong>我的经验</strong></td>
                  <td>目录优先靠前展示，按触发词读取（可随时一键升级到 L3/L4）</td>
                </tr>
                <tr>
                  <td>“只在某一个特定课题生效的仓库规范或目录约定”</td>
                  <td><strong>课题 AGENTS.md</strong></td>
                  <td>在具体课题的「概览 / 文件」里编辑用户区块</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="db-g-help-section">
            <h4>如何验证 AI 到底有没有读到？</h4>
            <p className="db-g-help-note">
              切换到顶部 <strong>「AI 学习轨迹」</strong> 标签页，按具体课题筛选，就能清楚看到 AI 在该课题下哪些条目<strong>真正读了正文</strong>、哪些<strong>只扫过目录</strong>、哪些仍是<strong>未触达盲区</strong>。
            </p>
          </section>
        </div>

        <div className="db-g-help-foot">
          <button
            type="button"
            className="db-btn"
            onClick={() => {
              onClose();
              onInspectRawBootstrap();
            }}
          >
            查看原始 Bootstrap JSON
          </button>
          <button
            type="button"
            className="db-btn db-btn-primary"
            onClick={() => {
              onClose();
              onOpenQuickTeach();
            }}
          >
            + 现在就教 AI 一条规矩
          </button>
        </div>
      </aside>
    </div>
  );
};
