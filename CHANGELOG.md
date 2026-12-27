# Changelog

## 0.1.2 — 2026-12-27

- 适配 DSH 0.4：按 Workspace ID 和 Environment 的全部 `dir` 资源管理多根目录，每个根目录独立建 `shared/`、`sessions/`、`index.json`。
- 新增子项目布局：`sessions/<当前会话>/projects/<项目>/<类别>/`。
- 新增 Web 设置页（`plugins.bundle.config`）：工作区白名单、根目录白名单，保存后立即生效。
- 修复设置页加载状态及白名单编辑：客户端通过 `configForms` 读取和订阅配置表单，并随加载、可写状态更新。
- Host 自动从当前 DSH 安装位置解析 `@deepseek-ai/schemastery`，默认导出携带 `Config`，确保 Cordis Loader 能加载设置 schema。
- 配置改为严格校验，新增 live 配置 `whitelistWorkspaces`、`whitelistRoots`。
- 保持按需创建：只读、只写共享目录、被拒绝的写入都不产生会话目录或索引。
- 文档更新为多根目录版本。

## 0.1.1 — 2026-12-26

- 按需创建：去掉 `agent/created` / `agent/pre-step` 自动建目录，只在首次获准写入时创建目标目录与索引。
- 修复悬空/越界符号链接逃逸；索引改为独占临时文件 + rename 原子写入。
- 配置严格校验；拒绝消息提供具体建议路径；补充安全与生命周期测试。

## 0.1.0 — 2026-12-24

- 首个版本：`shared/<类别>/` + `sessions/s-<短ID>_<标题slug>/<类别>/`，硬守卫 `write`、`edit`、`apply_patch`。
