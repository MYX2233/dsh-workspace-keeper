# Workspace Keeper

`dsh-workspace-keeper` 是一个带 Web 设置页的 DeepSeek Harness 插件。它在每个已注册 Workspace 的每个根目录中按需整理文件，并约束 DSH 文件工具的写入位置。当前 main 版本 `0.1.3`，面向 DSH `0.4.0-rc.1`；旧版 DSH 未适配。

## 解决什么问题

- 工作区根目录不再堆散文件：通用文件放 `shared/<类别>/`。
- 每个会话有独立文件夹：`sessions/s-<短ID>_<标题slug>/`。
- 同一会话的多个子项目可各自成套存放：`sessions/<当前会话>/projects/<项目>/<类别>/`。
- 只读会话不产生任何文件或目录；有文件产出时才创建刚好需要的目录。
- 一个 Workspace 的多个根目录互不影响；可以在设置页按 Workspace 或按根目录完全跳过管理。

## 目录

每个根目录独立拥有自己的结构：

```text
<root>/
  shared/                         # 首次获准写入共享目录时创建
    <类别>/
      ...
  sessions/                       # 首次获准写入会话/项目时创建
    index.json                    # 首次会话写入时创建
    s-<短ID>_<标题slug>/
      <类别>/
        ...
      projects/
        <项目名>/
          <类别>/
            ...
```

默认分类为 `code`、`images`、`docs`、`data`、`other`，可通过 `categories` 配置。类别目录下可以按需再建子目录。插件不会创建 `shared/README.md`、空的类别目录或占位目录；只写共享目录不会创建会话目录、项目目录或索引。

## 命名

- 短 ID：会话 UUID 前 8 位。
- 标题 slug：保留中英文和数字，空白/标点替换为 `_`，去掉 Windows 非法字符和尾部点/空格，截断到 `slugMaxLength`。
- 标题缺失时先用 `s-<短ID>`；文件夹首次创建后固定，标题变化只更新 `sessions/index.json`。
- 已有 `s-<短ID>` 或 `s-<短ID>_*` 文件夹会复用。
- 项目名必须是单个安全路径段，不能包含路径分隔符或 `..`。

## 多根目录与归属

- 用 `workspaceRegistry.resolveBySession(session.id)` 按会话找到所属 Workspace，而不是按路径猜。
- 根目录来自 `workspaceRegistry.environments.require(workspace.defaultEnvironmentId).resources` 中所有 `kind === 'dir'` 的资源。`mainDirectory()` 只是其中之一。
- 相对路径按 `workingDirectory.get(session)` 解析。会话 cwd 可以位于任一受管理根目录内；不在任何已注册 Workspace 内时不干预。
- 每个根目录独立建 `shared/`、`sessions/` 和 `index.json`。写入第一个根目录不会创建第二个根目录下的任何东西。

## 行为

- 不再监听 `agent/created` 或 `agent/pre-step`；`apply()` 只注册 `ctx.tools.guard()`、`ctx.systemPrompt.section()` 和自定义设置页。
- **按需创建**：提示词生成、路径检查、读取工具和拒绝的调用都不会创建任何东西。只有 `write` 与 `apply_patch` 的 `Add` / `Move` 在全部目标检查通过后才创建父目录；`edit`、`Update`、`Delete` 不创建目录。
- 只写 `shared/` 不创建会话目录、`sessions/` 或索引；第一次会话或项目写入才创建该会话的目标类别目录和索引。
- `ctx.tools.guard()` 硬拦截 `write`、`edit`、`apply_patch`。`apply_patch` 解析 Add/Update/Delete/Move 涉及的全部路径，任一越界则整次拒绝，且不会提前创建其他目标。
- 工作区内只允许严格位于 `shared/<类别>/…`、当前会话 `<类别>/…` 或当前会话 `projects/<项目>/<类别>/…` 的目标。根目录、`shared/`、会话根、类别目录本身、`projects/` 根、`sessions/index.json`、其他会话目录都拒绝。
- 路径解析处理 `..`、绝对路径、盘符大小写；通过 `lstat` + `realpath` 解析已有路径和最近父目录。悬空符号链接直接拒绝；词法上在根目录内、真实路径却逃到根目录外的目标拒绝；仍指向允许类别目录内的链接按真实路径放行。
- 拒绝消息包含非法目标、原因、允许目录和按扩展名推断的具体建议路径；守卫不会自动改写参数。
- `index.json` 使用独占临时文件 + rename 原子写入，失败时清理临时文件；缺失/损坏时按现有 `s-*` 目录重建。

## 设置页与白名单

插件在 `plugins.bundle.config` 槽位注册自定义设置页，关闭自动生成的表单；页面通过 DSH 的 `configForms` 服务读取、订阅并保存本插件的 live 配置，不依赖插槽未提供的 `form` 属性。Host 从当前运行的 DSH 安装目录自动解析 `@deepseek-ai/schemastery`，不依赖 `DSH_INSTALL_DIR` 环境变量；默认导出对象同时携带 `Config`，确保 Cordis Loader 能发布设置 schema。

- **工作区白名单**：勾选整个 Workspace 完全跳过——不显示提示词、不创建目录、不拦截写入。
- **根目录白名单**：每行一个绝对路径，按路径前缀匹配（不是 glob）；命中的根目录及其子目录完全跳过。
- 保存后立即生效，不需要重载插件。保存会通过 DSH 设置存储写回 live 配置。

`apply(ctx, config)` 的可选字段：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `sharedDir` | `shared` | 共享目录名，单个安全路径段 |
| `sessionsDir` | `sessions` | 会话目录名，单个安全路径段，不能与 `sharedDir` 相同 |
| `categories` | `['code','images','docs','data','other']` | 非空、不区分大小写去重的安全类别名数组 |
| `slugMaxLength` | `40` | 标题 slug 最大长度，1–200 的整数 |
| `whitelistWorkspaces` | `[]` | 完全跳过的 Workspace ID 列表（live） |
| `whitelistRoots` | `[]` | 完全跳过的根目录绝对路径列表（live） |

配置严格校验：只接受这六个键；目录名必须是单个安全路径段，不能是 Windows 保留名、不能以点或空格结尾；分类不能重复；非法配置在加载时抛出 `[workspace-keeper] 配置错误：…`。名称变化不迁移已有目录。

## 限制

- 不拦截 shell / PowerShell、终端、脚本、任意 `run_code` 文件系统操作、MCP 工具或外部进程写文件。
- 工作区外的文件工具写入不干预。
- 不迁移、重排或清理已有文件；不自动分类、不重命名会话目录。
- 索引原子写入只保证单进程内不会产生半截文件；跨进程并发写入仍可能丢失最后一项，尚未加锁。
- 白名单只按绝对路径前缀匹配，不支持 glob；根目录路径必须以实际使用的绝对路径为准。

## 安装与检查

- 包名：`dsh-workspace-keeper`；当前 main 版本 `0.1.3`
- Host 入口：`index.js`；Web 客户端：`client.js`；bundle patch：`cordis.patch.yml`
- 图标：`icon.svg`；语言：`locale/en.json`、`locale/zh.json`
- 验证：`node --check index.js`，`node --check client.js`，`node --test test/*.test.mjs`
- 后续计划：见 `docs/NEXT-SESSION.md`
