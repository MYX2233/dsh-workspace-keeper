# dsh-workspace-keeper

为 DeepSeek Harness 提供工作区文件整理：所有已注册工作区统一使用 `shared/<类别>/` 存放通用文件、`sessions/<当前会话>/<类别>/` 存放会话文件。

插件采用**按需创建**：只读会话、只调用读取工具、或被守卫拒绝的写入都不会产生任何目录、索引或 README。只有第一次获准写入时，才创建目标类别目录；只有第一次写入当前会话目录时，才创建该会话的文件夹和 `sessions/index.json`。通过 DSH 文件工具写工作区时，`write` / `edit` / `apply_patch` 只允许落到 `shared/<类别>/…` 或当前会话的 `<类别>/…`。

当前版本：`0.1.1`（npm 包名 `dsh-workspace-keeper`，Host-only，无客户端 UI）。

## 安装

需要 Node.js 22+ 和 DSH 0.3.0-rc.5。

在 DSH 的「插件 → 添加插件」中输入包名：

```text
dsh-workspace-keeper
```

也可以直接安装 npm 包：

```bash
npm install dsh-workspace-keeper
```

正确包名已恢复为 `dsh-workspace-keeper`，但 npm 发布目前仍需完成账户的 2FA 验证；在 npm 包可用前，请从 [GitHub v0.1.1 Release](https://github.com/MYX2233/dsh-workspace-keeper/releases/tag/v0.1.1) 下载 `.tgz` 安装。

源码更新后，重新加载或禁用/启用插件；若没有生效，重启 DSH。

## 目录约定

```text
<workspace>/
  shared/                 # 首次获准写入共享目录时按需创建
    <类别>/
      ...                 # 类别下可按需再建子目录
  sessions/               # 首次获准写入本会话时按需创建
    index.json            # 首次会话写入时创建，之后原子更新
    s-<短ID>_<标题slug>/
      <类别>/
        ...
```

- 不自动生成 `shared/README.md`，也不预建空的类别目录或空的会话目录。
- 只写共享目录不会创建当前会话目录和 `sessions/index.json`。
- 已有目录不会被清理、移动或重命名；本版本不会为旧会话补建目录。
- 短 ID：会话 UUID 的前 8 位，例如 `s-cab53244_工作区整理`。
- 标题 slug：保留中英文、数字；空白和标点替换为 `_`；去掉 Windows 非法字符和尾部点/空格；限制长度。标题缺失时用 `s-<短ID>`。
- 会话文件夹首次创建后固定；标题变化只更新 `sessions/index.json`，不重命名。
- `index.json` 记录 `version` 和每个会话的 `sessionId`、`folder`、`title`、`updatedAt`；缺失或损坏时按现有 `s-*` 文件夹在内存中重建，下次会话写入时修复文件。
- 已有 `s-<短ID>` 或 `s-<短ID>_*` 文件夹会复用，不重复创建。
- 会话移动到另一个工作区时，在新工作区为新会话目录做同样处理；旧目录保留，不自动搬文件。

## 插件行为

1. **定位工作区根**：用 `workingDirectory.get(session)` 取得会话当前 cwd，再从 `workspaceRegistry.list()` 中找包含该 cwd 的已注册工作区（最长匹配）。没有注册工作区时退回 cwd。
2. **只注册守卫和提示词**：`apply()` 不再监听 `agent/created` 或 `agent/pre-step`，只注册 `tools.guard()` 与 `systemPrompt.section()`。生成提示词、检查路径、调用读取工具都不会创建文件或目录。
3. **按需创建**：路径检查全部通过后，才为 `write` 以及 `apply_patch` 的 `Add` / `Move` 目标创建父目录。`edit`、`Update`、`Delete` 不创建目录；`apply_patch` 中任一目标越界则整次拒绝，且不会提前创建其他目标。
4. **硬拦截**：`write`、`edit`、`apply_patch` 的相对路径按会话 cwd 解析；目标在工作区外不干预；目标在工作区内时，必须严格位于 `shared/<类别>/…`（至少一层文件）或当前会话 `<类别>/…`。工作区根目录、`shared/` 或会话根目录本身、`sessions/index.json`、其他会话目录、类别目录本身都会被拒绝。
5. **符号链接安全**：解析已有路径和最近已存在的父目录的真实路径，拒绝悬空或无效符号链接；词法上在工作区内但真实路径逃到工作区外的目标会被拒绝，类别内指向工作区外部的链接不会被写入。若链接仍指向允许的类别目录内，则按真实路径放行。
6. **可读的拒绝**：拒绝消息包含非法目标、原因、允许的目录和按扩展名给出的具体建议路径（例如根目录 `README.md` → `sessions/<当前会话>/docs/README.md`）。守卫只给建议，不会自动改写工具参数。
7. **原子索引**：先写同目录临时文件（独占创建），再重命名为 `index.json`；失败时清理临时文件并返回错误，不留下半截索引。

## 配置

`apply(ctx, config)` 支持以下可选字段：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `sharedDir` | `shared` | 共享目录名，单个安全路径段 |
| `sessionsDir` | `sessions` | 会话目录名，单个安全路径段，且不能与 `sharedDir` 相同 |
| `categories` | `['code','images','docs','data','other']` | 非空、去重（不区分大小写）的安全类别名数组 |
| `slugMaxLength` | `40` | 标题 slug 最大长度，1–200 的整数 |

配置会严格校验：未知字段、空值、路径分隔符、`.` / `..`、Windows 非法字符与保留名、尾部点/空格、重复类别、越界长度都会让 `apply()` 直接抛出 `[workspace-keeper] 配置错误：…`。名称变化不会迁移已有目录。

## 边界

- 不拦截 shell / PowerShell、终端、脚本、任意 `run_code` 文件系统操作、MCP 工具或外部进程写文件；这些操作仍可能绕过本插件。
- 工作区外的文件工具写入不受限制。
- 不迁移、重排或清理已有文件；不自动分类、不重命名会话目录、不实现 UI。
- 索引写入是单进程内同步且原子的；多个进程同时写同一个 `index.json` 仍可能互相覆盖最后一项，尚未加跨进程锁。
- 工作流模式（strict / guided / advisory）、根目录白名单、归档/发布到 shared、CLI/UI 等尚未实现，见 [后续会话计划](docs/NEXT-SESSION.md)。

## 测试

```bash
node --check index.js
node --test test/*.test.mjs
```

当前测试覆盖按需创建、索引重建与原子失败清理、符号链接逃逸/悬空链接（Windows 下优先用无需管理员权限的 junction 覆盖）、补丁全量预检、配置校验等 24 个用例。
