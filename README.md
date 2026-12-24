# dsh-workspace-keeper

A Host-only DeepSeek Harness (DSH) bundle for organizing workspace files and guarding DSH file-tool writes.
为 DSH 工作区自动建立共享目录与会话目录，并约束 `write`、`edit`、`apply_patch` 的落盘位置。

![Node >=22](https://img.shields.io/badge/node-%3E%3D22-43853d)
![License MIT](https://img.shields.io/badge/license-MIT-blue)
![CI](https://github.com/MYX2233/dsh-workspace-keeper/actions/workflows/ci.yml/badge.svg)

## 为什么需要

工作区根目录容易堆满文档、代码和截图，不同会话的产物也容易互相污染。`dsh-workspace-keeper` 会按类别建立共享目录，并为每个已注册工作区的每个会话建立固定目录。

## 目录结构

```text
<workspace>/
  shared/
    README.md
    code/
    images/
    docs/
    data/
    other/
  sessions/
    index.json
    s-<8位会话短ID>_<标题slug>/
      code/
      images/
      docs/
      data/
      other/
```

类别默认固定为 `code`、`images`、`docs`、`data`、`other`；可通过配置覆盖。

## 功能

- 在 `agent/created` 和 `agent/pre-step` 时确保目录、共享说明和会话索引存在。
- 通过 `ctx.systemPrompt.section()` 注入 `workspace-keeper` 提示区（`order: 900`）。
- 通过 `ctx.tools.guard()` 拦截 `write`、`edit`、`apply_patch`。
- 使用当前 `cwd` 定位当前工作区；未注册时退回当前目录。
- 首次创建会话目录后固定目录名，标题变化只更新索引，不重命名目录。
- 缺失或损坏的 `sessions/index.json` 可按现有 `s-*` 目录重建。
- 对已有路径及最近已有父目录执行 realpath 检查，阻止符号链接逃逸。

## 安装

前提：Node.js 22+，DSH 0.3.0-rc.5。

从 GitHub Release 下载对应版本的 `.tgz`，再交给兼容的 DSH 插件管理器或插件安装命令安装。仓库内不发布到 npm，因此不要使用 `npm install dsh-workspace-keeper`。

也可直接安装 Git 仓库标签：

```text
<DSH插件管理器> <GitHub仓库URL>#v0.1.0
```

具体插件管理器命令以当前 DSH 客户端为准。`index.js` 是入口，`cordis.patch.yml` 是 bundle patch。

## 快速开始

插件加载后，在已注册工作区中创建或进入 Agent 会话：

1. 自动生成 `shared/` 和类别目录。
2. 自动生成 `sessions/index.json`。
3. 自动生成当前会话目录及类别目录。
4. 系统提示中出现当前工作区、当前会话、共享目录和允许规则。

示例：

```text
shared/docs/design.md
sessions/s-cab53244_工作区_整理/code/main.js
```

## 命名规则

- 短 ID：会话 UUID 前 8 位十六进制，小写。
- 标题 slug：保留 Unicode 字母和数字，空白和标点归一为 `_`，去除首尾 `_`。
- 默认最多保留 40 个字符，可通过 `slugMaxLength` 修改。
- 缺少标题时使用 `s-<短ID>`。
- 已有 `s-<短ID>` 或 `s-<短ID>_*` 目录时复用，不复制多个目录。
- 目录首次创建后固定；标题变化只更新 `sessions/index.json` 中的标题。
- 多个注册工作区嵌套时，选择包含当前 `cwd` 的最长工作区路径。

## 写入规则

工作区外的目标不受此插件干预。工作区内的规则如下：

| 路径或工具行为 | 结果 |
|---|---|
| `shared/<类别>/…` | 允许 |
| 当前会话目录下的 `<类别>/…` | 允许 |
| 工作区根目录散文件 | 拒绝 |
| `shared/` 根目录或共享非类别子目录 | 拒绝 |
| 当前会话目录根或非类别子目录 | 拒绝 |
| `sessions/` 根目录或 `sessions/index.json` | 拒绝 |
| 其他会话目录 | 拒绝 |
| 包含 `..`、绝对路径或盘符大小写逃逸 | 拦截 |
| 指向工作区外的符号链接或符号链接逃逸 | 拒绝 |
| `apply_patch` 中任一路径越界 | 整次拒绝 |
| 工作区外目标 | 不干预 |

守卫会解析绝对路径、相对路径和 `..`；`apply_patch` 的 `Add`、`Update`、`Delete` 和 `Move` 涉及的全部路径都会检查。

## 配置

配置通过 `apply(ctx, config)`传入：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `sharedDir` | `shared` | 共享目录名 |
| `sessionsDir` | `sessions` | 会话目录名 |
| `categories` | `["code","images","docs","data","other"]` | 允许的类别目录 |
| `slugMaxLength` | `40` | 标题 slug 最大字符数 |

修改目录名不会迁移已存在的目录。

## 测试

在仓库根目录运行：

```text
node --check index.js
npm test
```

最终可复现基线：15 项，14 项通过，1 项跳过，0 项失败。跳过项是 Windows 上创建符号链接所需权限不可用或环境不允许时的 realpath 防逃逸测试；因此该项仅在可创建符号链接的机器上执行。在支持符号链接的机器上预期为 15 项全过。

## 兼容性

已验证：

- Windows
- Node.js 24.20.0
- DSH 0.3.0-rc.5

当前仅对以上组合作实测声明，Node.js 22+ 为包声明的最低引擎，其他组合和平台未验证兼容性。

## 已知边界与安全说明

> **这不是安全沙箱，只是 DSH 文件工具层的约定守卫。**

它只约束插件看到的 `write`、`edit`、`apply_patch` 调用。`pwsh`、shell、终端、脚本、任意 `run_code` 文件系统操作、MCP 工具和外部进程仍能绕过此守卫写入任意文件。

此插件不迁移或重排已有文件，不做自动分类、不提供客户端 UI，也不重命名已经存在的会话目录。

## 故障排查

- Windows 测试报告 symlink 用例为跳过：以管理员或已启用 Developer Mode 的环境运行，或让测试用户具有创建符号链接的权限。
- 中文或 Unicode 标题生成乱码：确认文件和网络传输使用 UTF-8。
- 无法写入新文件：检查操作是否落在允许的类别目录，根目录、共享根、会话根和其他会话目录按设计拒绝。
- 工作区外写入：按设计不拦截，不代表该插件会提供外部目录保护。

## 文档与许可

详细实现说明见 [docs/DETAIL.md](docs/DETAIL.md)。本项目采用 [MIT License](LICENSE)。