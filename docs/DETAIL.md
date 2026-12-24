# Workspace Keeper

`dsh-workspace-keeper` 是一个 Host-only 的 DeepSeek Harness 插件，自动整理工作区文件并约束 DSH 文件工具的写入位置。

## 解决什么问题

- 工作区根目录不再堆散文件：通用文件统一放 `shared/<分类>/`。
- 每个会话有独立文件夹：`sessions/s-<短ID>_<标题slug>/`。
- 通过 `write`、`edit`、`apply_patch` 写工作区时，只允许写到 `shared/<分类>/…` 或当前会话的 `<分类>/…`；根目录散文件、直接放在 `shared/` 或会话根下、其他会话目录、`sessions/index.json` 都会被拒绝。

## 目录

```text
<workspace>/
  shared/
    README.md
    code/  images/  docs/  data/  other/
  sessions/
    index.json
    s-<短ID>_<标题slug>/
      code/  images/  docs/  data/  other/
```

分类固定为 `code`、`images`、`docs`、`data`、`other`，可通过 `categories` 配置。

## 命名

- 短 ID：会话 UUID 前 8 位。
- 标题 slug：保留中英文和数字，空白/标点替换为 `_`，去掉 Windows 非法字符和尾部点/空格，截断到 `slugMaxLength`。
- 标题缺失时先用 `s-<短ID>`；文件夹首次创建后固定，标题变化只更新 `sessions/index.json`。
- 已有 `s-<短ID>` 或 `s-<短ID>_*` 文件夹会复用。

## 行为

- `agent/created` 和 `agent/pre-step` 自动调用 `ensureWorkspace`，创建目录结构和索引；`agent/pre-step` 处理完后继续 `next()`。
- `ctx.systemPrompt.section()` 动态注入当前会话目录、共享目录、分类和约束说明。
- `ctx.tools.guard()` 硬拦截 `write`、`edit`、`apply_patch`。
- 路径解析使用会话 cwd，处理 `..`、绝对路径、盘符大小写，并解析已有路径/最近父目录的 realpath，避免符号链接逃逸。
- `apply_patch` 会解析 Add/Update/Delete/Move 涉及的全部路径，任一越界则整次拒绝。

## 配置

`sharedDir`、`sessionsDir`、`categories`、`slugMaxLength` 可通过 `apply(ctx, config)` 覆盖。名称变化不迁移已有目录。

## 限制

- 不拦截 shell / PowerShell、终端、脚本、任意 `run_code` 文件系统操作、MCP 工具或外部进程写文件。
- 工作区外的文件工具写入不干预。
- 不迁移、重排或清理其他工作区已有文件；不实现文件自动分类、客户端 UI 或会话目录重命名。

## 安装与检查

- 包名：`dsh-workspace-keeper`
- 入口：`index.js`；bundle patch：`cordis.patch.yml`
- 图标：`icon.svg`；语言：`locale/en.json`、`locale/zh.json`
- 验证：`node --check index.js`，`node --test test/*.test.mjs`
