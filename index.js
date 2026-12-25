/**
 * dsh-workspace-keeper — Host-only DSH bundle.
 *
 * Keeps a registered workspace tidy: shared category folders, one category
 * folder set per Session, and a sessions/index.json ledger. Nothing is created
 * until an allowed file-tool write actually targets the workspace. A monotonic
 * tool guard denies workspace-internal writes outside the allowed folders.
 */
import fs from 'node:fs'
import path from 'node:path'

export const name = 'dsh-workspace-keeper'
export const inject = ['tools', 'systemPrompt', 'workingDirectory', 'workspaceRegistry', 'sessionTitle']

export const DEFAULT_CONFIG = Object.freeze({
  sharedDir: 'shared',
  sessionsDir: 'sessions',
  categories: ['code', 'images', 'docs', 'data', 'other'],
  slugMaxLength: 40,
})

const INDEX_VERSION = 1
const INDEX_FILE = 'index.json'
const CONFIG_KEYS = new Set(['sharedDir', 'sessionsDir', 'categories', 'slugMaxLength'])
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const UNSAFE_SEGMENT = /[<>:"/\\|?*\u0000-\u001f]/
let tempCounter = 0

const CATEGORY_BY_EXTENSION = new Map([
  ...[
    '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.py', '.pyw',
    '.rb', '.php', '.go', '.rs', '.java', '.kt', '.kts', '.scala', '.c', '.h', '.cc',
    '.cpp', '.cxx', '.hpp', '.cs', '.swift', '.m', '.mm', '.sh', '.bash', '.zsh', '.fish',
    '.ps1', '.psm1', '.bat', '.cmd', '.sql', '.html', '.htm', '.css', '.scss', '.sass',
    '.less', '.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
    '.gradle', '.dockerfile',
  ].map((ext) => [ext, 'code']),
  ...[
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.tif', '.tiff',
    '.avif', '.heic', '.psd', '.ai', '.eps',
  ].map((ext) => [ext, 'images']),
  ...[
    '.md', '.markdown', '.mdx', '.txt', '.rst', '.adoc', '.pdf', '.doc', '.docx', '.odt',
    '.rtf', '.ppt', '.pptx', '.odp', '.tex',
  ].map((ext) => [ext, 'docs']),
  ...[
    '.csv', '.tsv', '.jsonl', '.ndjson', '.log', '.xls', '.xlsx', '.xlsm', '.ods', '.db',
    '.sqlite', '.sqlite3', '.parquet', '.feather', '.dat', '.bin',
  ].map((ext) => [ext, 'data']),
])

const CATEGORY_BY_FILENAME = new Map([
  ['dockerfile', 'code'],
  ['makefile', 'code'],
  ['cmakelists.txt', 'code'],
  ['.gitignore', 'code'],
  ['.editorconfig', 'code'],
  ['.env', 'code'],
  ['.env.example', 'code'],
])

function configError(message) {
  throw new TypeError(`[workspace-keeper] 配置错误：${message}`)
}

function assertSafeSegment(value, label) {
  if (typeof value !== 'string') configError(`${label} 必须是字符串`)
  const text = value.trim()
  if (!text) configError(`${label} 不能为空`)
  if (text === '.' || text === '..') configError(`${label} 不能是 . 或 ..`)
  if (UNSAFE_SEGMENT.test(text)) configError(`${label} 不能包含路径分隔符、盘符或非法字符`)
  if (/[. ]$/.test(text)) configError(`${label} 不能以点或空格结尾`)
  if (process.platform === 'win32' && WINDOWS_RESERVED_NAME.test(text)) {
    configError(`${label} 不能使用 Windows 保留名称`)
  }
  return text
}

export function normalizeConfig(config = {}) {
  const raw = config === undefined || config === null ? {} : config
  if (typeof raw !== 'object' || Array.isArray(raw)) configError('配置必须是对象')
  for (const key of Object.keys(raw)) {
    if (!CONFIG_KEYS.has(key)) configError(`未知配置项：${key}`)
  }

  const sharedDir = raw.sharedDir === undefined
    ? DEFAULT_CONFIG.sharedDir
    : assertSafeSegment(raw.sharedDir, 'sharedDir')
  const sessionsDir = raw.sessionsDir === undefined
    ? DEFAULT_CONFIG.sessionsDir
    : assertSafeSegment(raw.sessionsDir, 'sessionsDir')
  if (sharedDir.toLowerCase() === sessionsDir.toLowerCase()) {
    configError('sharedDir 与 sessionsDir 不能相同')
  }

  let categories
  if (raw.categories === undefined) {
    categories = [...DEFAULT_CONFIG.categories]
  } else {
    if (!Array.isArray(raw.categories) || raw.categories.length === 0) {
      configError('categories 必须是非空字符串数组')
    }
    categories = raw.categories.map((item, index) => assertSafeSegment(item, `categories[${index}]`))
  }
  const seen = new Set()
  for (const category of categories) {
    const key = category.toLowerCase()
    if (seen.has(key)) configError(`categories 不能包含重复项：${category}`)
    seen.add(key)
  }

  let slugMaxLength = DEFAULT_CONFIG.slugMaxLength
  if (raw.slugMaxLength !== undefined) {
    if (!Number.isInteger(raw.slugMaxLength) || raw.slugMaxLength < 1 || raw.slugMaxLength > 200) {
      configError('slugMaxLength 必须是 1 到 200 之间的整数')
    }
    slugMaxLength = raw.slugMaxLength
  }

  return { sharedDir, sessionsDir, categories, slugMaxLength }
}

export function slugifyTitle(title, maxLength = DEFAULT_CONFIG.slugMaxLength) {
  if (title === undefined || title === null) return ''
  const text = String(title).normalize('NFKC')
  const runs = text.match(/[\p{L}\p{N}]+/gu) ?? []
  let slug = runs.join('_').replace(/_+/g, '_').replace(/^_+|_+$/g, '')
  const chars = Array.from(slug)
  if (chars.length > maxLength) slug = chars.slice(0, maxLength).join('').replace(/_+$/g, '')
  return slug
}

export function shortSessionId(sessionId) {
  const raw = String(sessionId ?? '')
  const uuid = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  if (uuid) return uuid[0].slice(0, 8).toLowerCase()
  const compact = raw.replace(/^session[-_:]/i, '').replace(/[^a-zA-Z0-9]/g, '')
  return compact.slice(0, 8).toLowerCase()
}

export function sessionFolderName(sessionId, title, maxLength = DEFAULT_CONFIG.slugMaxLength) {
  const base = `s-${shortSessionId(sessionId)}`
  const slug = slugifyTitle(title, maxLength)
  return slug ? `${base}_${slug}` : base
}

function toKey(value) {
  const resolved = path.resolve(value)
  const trimmed = resolved.length > path.parse(resolved).root.length
    ? resolved.replace(/[\\/]+$/, '')
    : resolved
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

export function isPathWithin(parent, child) {
  const p = toKey(parent)
  const c = toKey(child)
  if (p === c) return true
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

function isStrictlyWithin(parent, child) {
  return isPathWithin(parent, child) && toKey(parent) !== toKey(child)
}

export function pickWorkspaceForCwd(workspaces, cwd) {
  const cwdAbs = path.resolve(cwd)
  let best
  for (const workspace of workspaces ?? []) {
    if (!workspace || typeof workspace.path !== 'string') continue
    if (!isPathWithin(workspace.path, cwdAbs)) continue
    if (!best || path.resolve(workspace.path).length > path.resolve(best.path).length) best = workspace
  }
  return best
}

function stripQuotes(value) {
  const text = String(value).trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return text.slice(1, -1).trim()
  }
  return text
}

export function extractPatchOperations(input) {
  if (typeof input !== 'string') return []
  const operations = []
  const lines = input.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const line of lines) {
    const fileLine = /^\*\*\* (Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line)
    if (fileLine) {
      const target = stripQuotes(fileLine[2])
      if (target) operations.push({ action: fileLine[1].toLowerCase(), path: target })
      continue
    }
    const moveLine = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line)
    if (moveLine) {
      const target = stripQuotes(moveLine[1])
      if (target) operations.push({ action: 'move', path: target })
    }
  }
  return operations
}

export function extractPatchPaths(input) {
  return extractPatchOperations(input).map((operation) => operation.path)
}

/**
 * Resolve realpath of the nearest existing ancestor, then append the
 * non-existing tail. A symlink (including a dangling one) is never skipped:
 * lstat sees it and realpath must resolve it, otherwise this throws.
 */
export function resolveRealPathLoose(input) {
  let current = path.resolve(input)
  const tail = []
  while (true) {
    let present = true
    try {
      fs.lstatSync(current)
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) present = false
      else throw error
    }
    if (present) {
      const real = typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(current)
        : fs.realpathSync(current)
      return tail.length ? path.join(real, ...tail.reverse()) : real
    }
    const parent = path.dirname(current)
    if (parent === current) return path.resolve(input)
    tail.push(path.basename(current))
    current = parent
  }
}

function matchAllowedCategory({
  root,
  sharedDir = DEFAULT_CONFIG.sharedDir,
  sessionsDir = DEFAULT_CONFIG.sessionsDir,
  sessionFolder,
  categories = DEFAULT_CONFIG.categories,
  absolutePath,
}) {
  if (!sessionFolder) return null
  const abs = path.resolve(absolutePath)
  const candidates = [
    { kind: 'shared', base: path.join(root, sharedDir) },
    { kind: 'session', base: path.join(root, sessionsDir, sessionFolder) },
  ]
  for (const { kind, base } of candidates) {
    for (const category of categories) {
      const dir = path.join(base, category)
      if (isStrictlyWithin(dir, abs)) return { kind, category, dir }
    }
  }
  return null
}

export function isAllowedWorkspaceTarget({
  root,
  sharedDir = DEFAULT_CONFIG.sharedDir,
  sessionsDir = DEFAULT_CONFIG.sessionsDir,
  sessionFolder,
  categories = DEFAULT_CONFIG.categories,
  absolutePath,
}) {
  if (!sessionFolder) return false
  const abs = path.resolve(absolutePath)
  if (!isPathWithin(root, abs)) return true
  return Boolean(matchAllowedCategory({
    root, sharedDir, sessionsDir, sessionFolder, categories, absolutePath: abs,
  }))
}

function indexPath(sessionsDir) {
  return path.join(sessionsDir, INDEX_FILE)
}

function emptyIndex() {
  return { version: INDEX_VERSION, sessions: [] }
}

function isSafeSessionFolderName(folder) {
  return typeof folder === 'string'
    && folder.length > 0
    && folder.startsWith('s-')
    && folder !== 's-..'
    && !/[\\/:*?"<>|\u0000-\u001f]/.test(folder)
    && !/[. ]$/.test(folder)
}

function normalizeIndexEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const folder = typeof raw.folder === 'string' ? raw.folder.trim() : ''
  if (!isSafeSessionFolderName(folder)) return null
  return {
    sessionId: raw.sessionId === undefined || raw.sessionId === null ? '' : String(raw.sessionId),
    folder,
    title: typeof raw.title === 'string' ? raw.title : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  }
}

export function parseIndexText(text) {
  try {
    const parsed = JSON.parse(text)
    if (!parsed || parsed.version !== INDEX_VERSION || !Array.isArray(parsed.sessions)) return null
    const sessions = parsed.sessions.map(normalizeIndexEntry).filter(Boolean)
    return { version: INDEX_VERSION, sessions }
  } catch {
    return null
  }
}

function listSessionFolders(sessionsDir) {
  try {
    return fs.readdirSync(sessionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('s-'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function rebuildIndex(sessionsDir) {
  const index = emptyIndex()
  for (const folder of listSessionFolders(sessionsDir)) {
    index.sessions.push({ sessionId: '', folder, title: '', updatedAt: '' })
  }
  return index
}

function readIndex(sessionsDir) {
  const file = indexPath(sessionsDir)
  try {
    const parsed = parseIndexText(fs.readFileSync(file, 'utf8'))
    if (parsed) return parsed
  } catch {
    // Missing or unreadable index: recover from folders below.
  }
  return rebuildIndex(sessionsDir)
}

function writeIndex(sessionsDir, index) {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const file = indexPath(sessionsDir)
  const payload = `${JSON.stringify({ version: INDEX_VERSION, sessions: index.sessions }, null, 2)}\n`
  const tmp = `${file}.${process.pid}.${Date.now()}.${tempCounter += 1}.tmp`
  try {
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // Best-effort cleanup; the original error is more useful.
    }
    throw error
  }
}

function findFolderByShortId(sessionsDir, shortId) {
  const base = `s-${shortId}`
  const candidates = listSessionFolders(sessionsDir)
    .filter((name) => name === base || name.startsWith(`${base}_`))
    .sort((a, b) => a.length - b.length || a.localeCompare(b))
  return candidates[0]
}

function sessionTitleOf(ctx, session) {
  try {
    return ctx.sessionTitle.get(session)?.title ?? ''
  } catch {
    return ''
  }
}

function sessionCwd(ctx, session) {
  try {
    return ctx.workingDirectory.get(session)
  } catch {
    return session?.header?.cwd ?? process.cwd()
  }
}

function workspaceRootFor(ctx, session) {
  const cwd = sessionCwd(ctx, session)
  const workspaces = ctx.workspaceRegistry.list()
  const workspace = pickWorkspaceForCwd(workspaces, cwd)
  return { cwd, root: workspace ? workspace.path : cwd, workspace }
}

function sessionFolderForGuard(ctx, session, root, config) {
  const sessionsDir = path.join(root, config.sessionsDir)
  const index = readIndex(sessionsDir)
  const entry = index.sessions.find((item) => item.sessionId === String(session.id))
  if (entry?.folder) return entry.folder
  const existing = findFolderByShortId(sessionsDir, shortSessionId(session.id))
  if (existing) return existing
  return sessionFolderName(session.id, sessionTitleOf(ctx, session), config.slugMaxLength)
}

function recordSessionWrite(sessionsDir, sessionId, folder, title) {
  const index = readIndex(sessionsDir)
  const id = String(sessionId)
  let entry = index.sessions.find((item) => item.sessionId === id)
  if (!entry) entry = index.sessions.find((item) => item.folder === folder)
  if (!entry) {
    entry = { sessionId: id, folder, title, updatedAt: '' }
    index.sessions.push(entry)
  }
  entry.sessionId = id
  entry.folder = folder
  entry.title = title
  entry.updatedAt = new Date().toISOString()
  writeIndex(sessionsDir, index)
}

export function suggestCategory(target, categories = DEFAULT_CONFIG.categories) {
  const base = path.basename(String(target ?? '')).toLowerCase()
  const preferred = CATEGORY_BY_FILENAME.get(base)
    ?? CATEGORY_BY_EXTENSION.get(path.extname(base))
    ?? 'other'
  if (categories.includes(preferred)) return preferred
  if (categories.includes('other')) return 'other'
  return categories[0]
}

export function suggestTargetPath({
  cwd,
  sharedDir,
  sessionsDir,
  folder,
  target,
  categories = DEFAULT_CONFIG.categories,
}) {
  const absolute = path.resolve(cwd, target)
  const category = suggestCategory(target, categories)
  const basename = path.basename(absolute) || 'file'
  const suggestion = isPathWithin(sharedDir, absolute)
    ? path.join(sharedDir, category, basename)
    : path.join(sessionsDir, folder, category, basename)
  const relative = path.relative(cwd, suggestion)
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative)
    ? relative.split(path.sep).join('/')
    : suggestion
}

function denialMessage({ root, cwd, sharedDir, sessionsDir, folder, categories, target, reason }) {
  const shownTarget = String(target).replace(/[\r\n]+/g, ' ')
  const suggestion = suggestTargetPath({ cwd, sharedDir, sessionsDir, folder, target, categories })
  const sharedName = path.relative(root, sharedDir).split(path.sep).join('/')
  const sessionsName = path.relative(root, sessionsDir).split(path.sep).join('/')
  return [
    `工作区文件守卫：不允许写入 ${shownTarget}。`,
    `原因：${reason}。`,
    `允许写入：${root} 下的 ${sharedName}/{${categories.join(',')}}/… 或 ${sessionsName}/${folder}/{${categories.join(',')}}/…。`,
    `建议改为：${suggestion}。`,
  ].join(' ')
}

function operationsFor(exec) {
  const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
  if (exec.name === 'write') return [{ action: 'write', path: args.file_path, materialize: true }]
  if (exec.name === 'edit') return [{ action: 'edit', path: args.file_path, materialize: false }]
  if (exec.name === 'apply_patch') {
    return extractPatchOperations(args.input).map((operation) => ({
      ...operation,
      materialize: operation.action === 'add' || operation.action === 'move',
    }))
  }
  return []
}

/**
 * The monotonic ToolGuard callback. Returns a denial string or undefined.
 * Directories and the session index are materialized lazily, after every
 * target in the call has passed validation and only for allowed targets.
 */
export function guardToolExecution(ctx, exec, config = DEFAULT_CONFIG) {
  if (!exec || !['write', 'edit', 'apply_patch'].includes(exec.name)) return undefined
  const session = exec.agent?.session
  if (!session) return undefined
  const operations = operationsFor(exec).filter((operation) => (
    typeof operation.path === 'string' && operation.path.trim()
  ))
  if (!operations.length) return undefined

  const cfg = normalizeConfig(config)
  const { cwd, root } = workspaceRootFor(ctx, session)
  const sharedDir = path.join(root, cfg.sharedDir)
  const sessionsDir = path.join(root, cfg.sessionsDir)
  const folder = sessionFolderForGuard(ctx, session, root, cfg)

  let realRoot
  try {
    realRoot = resolveRealPathLoose(root)
  } catch {
    return denialMessage({
      root, cwd, sharedDir, sessionsDir, folder, categories: cfg.categories, target: operations[0].path,
      reason: '无法解析工作区根目录，可能包含悬空或无效的符号链接',
    })
  }

  const materializations = []
  for (const operation of operations) {
    const target = operation.path
    const absolute = path.resolve(cwd, target)
    let real
    try {
      real = resolveRealPathLoose(absolute)
    } catch {
      return denialMessage({
        root, cwd, sharedDir, sessionsDir, folder, categories: cfg.categories, target,
        reason: '目标路径无法解析，可能包含悬空或无效的符号链接',
      })
    }

    const lexicalInside = isPathWithin(root, absolute)
    const realInside = isPathWithin(realRoot, real)
    if (!lexicalInside && !realInside) continue

    const match = realInside
      ? matchAllowedCategory({
        root: realRoot,
        sharedDir: cfg.sharedDir,
        sessionsDir: cfg.sessionsDir,
        sessionFolder: folder,
        categories: cfg.categories,
        absolutePath: real,
      })
      : null
    if (!match) {
      return denialMessage({
        root, cwd, sharedDir, sessionsDir, folder, categories: cfg.categories, target,
        reason: lexicalInside && !realInside
          ? '目标经符号链接解析后位于工作区外'
          : '目标不在允许的类别目录中',
      })
    }
    if (operation.materialize) materializations.push({ realDir: path.dirname(real), kind: match.kind })
  }

  if (!materializations.length) return undefined

  try {
    for (const item of materializations) fs.mkdirSync(item.realDir, { recursive: true })
    if (materializations.some((item) => item.kind === 'session')) {
      recordSessionWrite(
        path.join(realRoot, cfg.sessionsDir),
        session.id,
        folder,
        sessionTitleOf(ctx, session),
      )
    }
  } catch (error) {
    return `工作区文件守卫：路径检查已通过，但无法准备目标目录或索引：${error?.message ?? error}`
  }
  return undefined
}

function buildPrompt(ctx, session, config) {
  if (!session) return ''
  const cfg = normalizeConfig(config)
  const { root } = workspaceRootFor(ctx, session)
  const sharedDir = path.join(root, cfg.sharedDir)
  const sessionsDir = path.join(root, cfg.sessionsDir)
  const folder = sessionFolderForGuard(ctx, session, root, cfg)
  const sessionDir = path.join(sessionsDir, folder)
  const sharedName = cfg.sharedDir
  const sessionsName = cfg.sessionsDir
  return [
    '## 工作区文件管理（Workspace Keeper）',
    `工作区根目录：${root}`,
    `本会话目录：${sessionDir}`,
    `共享目录：${sharedDir}`,
    `类别：${cfg.categories.join('、')}`,
    '规则：',
    `- 在已注册工作区内新建或修改文件时，只能放在 ${sharedName}/<类别>/ 或当前会话目录 ${sessionsName}/<当前会话>/<类别>/ 下。`,
    '- 目录和索引只在首次获准写入时按需创建；只读会话和仅调用读取工具不会产生任何目录或文件。',
    `- 工作区根目录、${sessionsName} 根目录、${sessionsName}/index.json、其他会话目录以及非类别子目录会被工具守卫拒绝。`,
    '- 工作区外的路径不受本插件限制。',
    '- 类别目录下可以按需再建子目录；不要提前创建空的类别目录占位。',
    '- 守卫拒绝时会给出一个建议目标路径，但不会自动改写工具参数。',
    '- 请按内容选择类别：code（代码/脚本/配置）、images（图片/截图）、docs（文档/笔记）、data（数据/表格/日志）、other（其他）。',
  ].join('\n')
}

export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)

  ctx.effect(() => ctx.tools.guard((exec) => guardToolExecution(ctx, exec, config)))
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'workspace-keeper',
    order: 900,
    text: (context) => buildPrompt(ctx, context.session, config),
  }))
}

export default { name, inject, apply }
