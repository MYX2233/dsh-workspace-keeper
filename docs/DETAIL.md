# Workspace Keeper

`dsh-plugin-dsh-workspace-keeper` 是一个 Host-only 的 DeepSeek Harness 插件。它在已注册工作区内按需整理文件，并约束 DSH 文件工具的写入位置。当前版本 `0.1.1`。

## 解决什么问题

- 工作区根目录不再堆散文件：通用文件放 `shared/<类别>/`。
- 每个会话有独立文件夹：`sessions/s-<短ID>_<标题slug>/`。
- 只读会话不产生任何文件或目录；有文件产出时才创建刚好需要的目录。
- 通过 `write`、`edit`、`apply_patch` 写工作区时，只允许写到 `shared/<类别>/…` 或当前会话的 `<类别>/…`；根目录散文件、直接放在 `shared/` 或会话根下、类别目录本身、其他会话目录、`sessions/index.json` 都会被拒绝。

## 目录

```text
<workspace>/
  shared/                 # 按需创建
    <类别>/
      ...
  sessions/               # 按需创建
    index.json            # 首次会话写入时创建
    s-<短ID>_<标题slug>/
      <类别>/
        ...
```

默认分类为 `code`、`images`、`docs`、`data`、`other`，可通过 `categories` 配置。插件不会创建 `shared/README.md`、空的类别目录或占位目录。

## 命名

- 短 ID：会话 UUID 前 8 位。
- 标题 slug：保留中英文和数字，空白/标点替换为 `_`，去掉 Windows 非法字符和尾部点/空格，截断到 `slugMaxLength`。
- 标题缺失时先用 `s-<短ID>`；文件夹首次创建后固定，标题变化只更新 `sessions/index.json`。
- 已有 `s-<短ID>` 或 `s-<短ID>_*` 文件夹会复用。

## 行为

- 不再监听 `agent/created` 或 `agent/pre-step`；`apply()` 只注册 `ctx.tools.guard()` 和 `ctx.systemPrompt.section()`。
- **按需创建**：提示词生成、路径检查、读取工具和拒绝的调用都不会创建任何东西。只有 `write` 与 `apply_patch` 的 `Add` / `Move` 在全部目标检查通过后才创建父目录；`edit`、`Update`、`Delete` 不创建目录。
- 只写 `shared/` 不创建会话目录、`sessions/` 或索引；第一次会话写入才创建该会话的目标类别目录和索引。
- `ctx.tools.guard()` 硬拦截 `write`、`edit`、`apply_patch`。`apply_patch` 解析 Add/Update/Delete/Move 涉及的全部路径，任一越界则整次拒绝，且不会提前创建其他目标。
- 路径解析使用会话 cwd，处理 `..`、绝对路径、盘符大小写；通过 `lstat` + `realpath` 解析已有路径和最近父目录，悬空符号链接直接拒绝，符号链接解析后逃出工作区的目标拒绝。
- 拒绝消息包含非法目标、原因、允许目录和按扩展名推断的具体建议路径；守卫不会自动改写参数。
- `index.json` 使用独占临时文件 + rename 原子写入，失败时清理临时文件；缺失/损坏时按现有 `s-*` 目录重建。

## 配置

`sharedDir`、`sessionsDir`、`categories`、`slugMaxLength` 可通过 `apply(ctx, config)` 覆盖。配置严格校验：只接受这四个键，目录名必须是单个安全路径段，`sharedDir` 与 `sessionsDir` 不可相同，分类非空且不区分大小写去重，`slugMaxLength` 为 1–200 的整数。非法配置在加载时抛出 `[workspace-keeper] 配置错误：…`。名称变化不迁移已有目录。

## 限制

- 不拦截 shell / PowerShell、终端、脚本、任意 `run_code` 文件系统操作、MCP 工具或外部进程写文件。
- 工作区外的文件工具写入不干预。
- 不迁移、重排或清理其他工作区已有文件；不实现文件自动分类、客户端 UI 或会话目录重命名。
- 索引原子写入只保证单进程内不会产生半截文件；跨进程并发写入仍可能丢失最后一项，尚未加锁。

## 安装与检查

- 包名：`dsh-plugin-dsh-workspace-keeper`
- 入口：`index.js`；bundle patch：`cordis.patch.yml`
- 图标：`icon.svg`；语言：`locale/en.json`、`locale/zh.json`
- 验证：`node --check index.js`，`node --test test/*.test.mjs`
- 后续计划：见 `docs/NEXT-SESSION.md`
