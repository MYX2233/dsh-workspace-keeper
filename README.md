# dsh-workspace-keeper

为 DeepSeek Harness 管理工作区文件：每个已注册 Workspace 的每个根目录独立使用 `shared/<类别>/` 存放通用文件、`sessions/<当前会话>/<类别>/` 存放会话文件、`sessions/<当前会话>/projects/<项目>/<类别>/` 存放子项目文件。

插件采用**按需创建**：只读会话、只调用读取工具、或被守卫拒绝的写入都不会产生任何目录、索引或 README。只有第一次获准写入时才创建目标类别目录；只有第一次写入当前会话目录或子项目目录时才创建会话文件夹、项目文件夹和该根目录的 `sessions/index.json`。

当前版本：`0.1.2`（DSH 0.4 多根目录版，Host + Web 客户端设置页）。

## 安装

需要 Node.js 22+ 和 DSH `0.4.0-rc.1`。本插件只适配此 DSH 版本，未对旧版 DSH 做适配。

在 DSH 的「插件 → 添加插件」中可使用正确包名 `dsh-workspace-keeper`。注意：npm 当前 latest 仍为 `0.1.1`，其 DSH 引擎要求是 `^0.3.0-rc.5`，不包含本次 DSH 0.4 更新；请下载本页 `v0.1.2` Release 的 `.tgz` 安装，不要安装旧 npm 版本。

要使用 GitHub main 当前源码，请克隆仓库并在插件管理器中添加克隆得到的本地目录：

```bash
git clone https://github.com/MYX2233/dsh-workspace-keeper.git
```

GitHub Release `v0.1.2` 包含多根目录、子项目、白名单功能以及设置 schema 修复。此版本尚未发布到 npm；请使用本页 Release 附件，或从 GitHub main 克隆源码后在插件管理器中添加克隆得到的本地目录。源码更新后重新加载或禁用/启用插件；若没有生效，重启 DSH。

Host 会自动从当前运行的 DSH 安装位置加载设置 schema，不要求设置 `DSH_INSTALL_DIR` 环境变量。

## 目录约定

每个根目录都独立拥有自己的结构：

```text
<root>/
  shared/                         # 首次获准写入共享目录时创建
    <类别>/
      ...                         # 类别下可按需再建子目录
  sessions/                       # 首次获准写入会话/项目时创建
    index.json                    # 首次会话写入时创建，之后原子更新
    s-<短ID>_<标题slug>/
      <类别>/
        ...
      projects/
        <项目名>/
          <类别>/
            ...
```

- 不自动生成 `shared/README.md`，也不预建空的类别目录、空的会话目录或空的项目目录。
- 只写共享目录不会创建会话目录、项目目录和 `sessions/index.json`。
- 已有目录不会被清理、移动或重命名；本版本不会为旧会话补建目录，也不会自动迁移旧会话目录。
- 短 ID：会话 UUID 的前 8 位，例如 `s-cab53244_工作区整理`。
- 标题 slug：保留中英文、数字；空白和标点替换为 `_`；去掉 Windows 非法字符和尾部点/空格；限制长度。标题缺失时用 `s-<短ID>`。
- 会话文件夹首次创建后固定；标题变化只更新 `sessions/index.json`，不重命名。
- `index.json` 记录 `version` 和每个会话的 `sessionId`、`folder`、`title`、`updatedAt`；缺失或损坏时按现有 `s-*` 文件夹在内存中重建，下次会话写入时修复文件。
- 已有 `s-<短ID>` 或 `s-<短ID>_*` 文件夹会复用，不重复创建。
- 项目名必须是单个安全路径段；同一项目的文件统一放进该项目的类别目录，非项目文件直接放会话的类别目录。

## 多根目录

DSH 0.4 的 Workspace 通过默认 Environment 暴露一个或多个目录资源：

- 主目录只是 `environments.mainDirectory(workspace.defaultEnvironmentId)`；
- 其余目录是同一个 Environment 的额外 `dir` 资源；
- 多个 Workspace 可以共享同一个主目录，所以插件按 **Workspace ID** 识别，而不是按路径推断。

插件对当前会话所属 Workspace 的每一个根目录独立执行同样的布局、按需创建、守卫和索引逻辑。写入第一个根目录不会创建第二个根目录下的任何目录。会话 cwd 不在任何已注册 Workspace 内时，插件不干预。

## 插件行为

1. **定位 Workspace 与根目录**：用 `workspaceRegistry.resolveBySession(session.id)` 找到会话所属 Workspace；再用 `workspaceRegistry.environments.require(defaultEnvironmentId).resources` 读取全部根目录。`workingDirectory.get(session)` 用于解析相对路径。
2. **只注册守卫、提示词和设置页**：`apply()` 不监听 `agent/created` 或 `agent/pre-step`，只注册 `tools.guard()`、`systemPrompt.section()`，并通过 `settings.configure({auto:false})` 关闭自动设置页、提供自定义白名单页面。
3. **按需创建**：所有目标路径校验通过后，才为 `write` 以及 `apply_patch` 的 `Add` / `Move` 目标创建父目录。`edit`、`Update`、`Delete` 不创建目录；`apply_patch` 中任一目标越界则整次拒绝，且不会提前创建其他目标。
4. **硬拦截**：`write`、`edit`、`apply_patch` 的相对路径按会话 cwd 解析；目标在工作区外不干预；目标在任一受管理根目录内时，必须严格位于 `shared/<类别>/…`、当前会话 `<类别>/…` 或当前会话 `projects/<项目>/<类别>/…`。根目录本身、`shared/` 或会话根、`sessions/index.json`、其他会话目录、类别目录本身和 `projects/` 根都会被拒绝。
5. **多根目录归属**：先用真实路径匹配根目录；关键词路径只在词法匹配时用于给出清晰拒绝。若目标词法上在根目录内、真实路径却逃到根目录外，拒绝。
6. **符号链接安全**：解析已有路径和最近已存在的父目录的真实路径，拒绝悬空或无效符号链接；类别内指向工作区外部的链接不会被写入。若链接仍指向允许的类别目录内，则按真实路径放行。
7. **可读的拒绝**：拒绝消息包含非法目标、原因、允许的目录和按扩展名给出的具体建议路径（例如根目录 `README.md` → `sessions/<当前会话>/docs/README.md`）。守卫只给建议，不会自动改写工具参数。
8. **原子索引**：先写同目录临时文件（独占创建），再重命名为 `index.json`；失败时清理临时文件并返回错误，不留下半截索引。

## 白名单设置页

在「插件」中打开 `dsh-workspace-keeper` 的详情页，可设置：

- **工作区白名单**：勾选后整个 Workspace 完全跳过——不显示提示词、不创建目录、不拦截写入。
- **根目录白名单**：每行一个绝对路径；该根目录及其子目录完全跳过。填写的是根目录前缀，不是 glob。

保存后立即生效，不需要重载插件。白名单中的 Workspace 或根目录既不会被插件管理，也不会出现在系统提示词里。修改配置会写回 DSH 设置存储。

`apply(ctx, config)` 仍支持以下可选字段：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `sharedDir` | `shared` | 共享目录名，单个安全路径段 |
| `sessionsDir` | `sessions` | 会话目录名，单个安全路径段，且不能与 `sharedDir` 相同 |
| `categories` | `['code','images','docs','data','other']` | 非空、去重（不区分大小写）的安全类别名数组 |
| `slugMaxLength` | `40` | 标题 slug 最大长度，1–200 的整数 |
| `whitelistWorkspaces` | `[]` | 完全跳过的 Workspace ID 列表（通常由设置页写入） |
| `whitelistRoots` | `[]` | 完全跳过的根目录绝对路径列表（通常由设置页写入） |

前四项是静态配置，修改需重载；后两项是 live 配置，设置页可直接修改。配置会严格校验：未知字段、空值、路径分隔符、`.` / `..`、Windows 非法字符与保留名、尾部点/空格、重复类别、越界长度都会让 `apply()` 直接抛出 `[workspace-keeper] 配置错误：…`。名称变化不会迁移已有目录。

## 边界

- 不拦截 shell / PowerShell、终端、脚本、任意 `run_code` 文件系统操作、MCP 工具或外部进程写文件；这些操作仍可能绕过本插件。
- 工作区外的文件工具写入不受限制。
- 不迁移、重排或清理已有文件；不自动分类、不重命名会话目录。
- 索引写入是单进程内同步且原子的；多个进程同时写同一个 `index.json` 仍可能互相覆盖最后一项，尚未加跨进程锁。
- 白名单按绝对路径前缀匹配，不支持 glob；根目录路径必须以实际使用的绝对路径为准。

## 测试

```bash
node --check index.js
node --check client.js
node --test test/*.test.mjs
```

测试覆盖按需创建、多根目录独立、白名单完全跳过、项目目录、索引重建与原子写入、符号链接逃逸/悬空链接、补丁全量预检、配置校验和设置页注册。

兼容性仅验证 DSH `0.4.0-rc.1`；旧版 DSH 未适配、未验证。
