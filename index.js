/**
 * dsh-workspace-keeper — Host-only DSH bundle.
 *
 * Keeps a registered workspace tidy: shared category folders, one category
 * folder set per Session, and a sessions/index.json ledger. A monotonic
 * tool guard denies workspace-internal writes outside those folders.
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
const README_FILE = 'README.md'

const SHARED_README = [
  '# 共享资料',
  '',
  '这个目录由 dsh-workspace-keeper 创建，用于存放跨会话共享的文件。',
  '',
  '请按内容类型放进对应子目录：',
  '',
  '- `code/`：代码、脚本、配置',
  '- `images/`：图片、截图、设计稿',
  '- `docs/`：文档、说明、笔记',
  '- `data/`：数据、表格、日志',
  '- `other/`：暂时无法归类的文件',
  '',
  '工作区根目录、`sessions/` 根目录、`index.json` 以及其他会话目录不允许直接写入。',
  '',
].join('\n')

export function normalizeConfig(config = {}) {
  const raw = config && typeof config === 'object' ? config : {}
  const categories = Array.isArray(raw.categories) && raw.categories.length
    ? raw.categories.map((item) => String(item).trim()).filter(Boolean)
    : [...DEFAULT_CONFIG.categories]
  const sharedDir = String(raw.sharedDir ?? DEFAULT_CONFIG.sharedDir).trim() || DEFAULT_CONFIG.sharedDir
  const sessionsDir = String(raw.sessionsDir ?? DEFAULT_CONFIG.sessionsDir).trim() || DEFAULT_CONFIG.sessionsDir
  const n = Number(raw.slugMaxLength)
  const slugMaxLength = Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_CONFIG.slugMaxLength
  return { sharedDir, sessionsDir, categories: [...new Set(categories)], slugMaxLength }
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

export function extractPatchPaths(input) {
  if (typeof input !== 'string') return []
  const paths = []
  for (const line of input.split(/\r?\n/)) {
    const fileLine = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line)
    if (fileLine) {
      paths.push(stripQuotes(fileLine[1]))
      continue
    }
    const moveLine = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line)
    if (moveLine) paths.push(stripQuotes(moveLine[1]))
  }
  return paths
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

export function resolveRealPathLoose(input) {
  let current = path.resolve(input)
  const tail = []
  while (true) {
    try {
      if (fs.existsSync(current)) {
        const real = typeof fs.realpathSync.native === 'function'
          ? fs.realpathSync.native(current)
          : fs.realpathSync(current)
        return tail.length ? path.join(real, ...tail.reverse()) : real
      }
    } catch {
      // Fall through to the parent walk.
    }
    const parent = path.dirname(current)
    if (parent === current) return path.resolve(input)
    tail.push(path.basename(current))
    current = parent
  }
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
  const allowedBases = [
    path.join(root, sharedDir),
    path.join(root, sessionsDir, sessionFolder),
  ]
  for (const base of allowedBases) {
    for (const category of categories) {
      if (isPathWithin(path.join(base, category), abs)) return true
    }
  }
  return false
}

function indexPath(sessionsDir) {
  return path.join(sessionsDir, INDEX_FILE)
}

function emptyIndex() {
  return { version: INDEX_VERSION, sessions: [] }
}

function normalizeIndexEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const folder = typeof raw.folder === 'string' ? raw.folder.trim() : ''
  if (!folder) return null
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
  const payload = { version: INDEX_VERSION, sessions: index.sessions }
  fs.writeFileSync(indexPath(sessionsDir), `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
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

function resolveSessionFolder(sessionsDir, sessionId, title, config, create) {
  const index = readIndex(sessionsDir)
  const id = String(sessionId)
  let entry = index.sessions.find((item) => item.sessionId === id)
  if (entry?.folder) {
    const folder = entry.folder
    if (title) entry.title = title
    entry.updatedAt = new Date().toISOString()
    if (create) {
      fs.mkdirSync(path.join(sessionsDir, folder), { recursive: true })
      for (const category of config.categories) fs.mkdirSync(path.join(sessionsDir, folder, category), { recursive: true })
    }
    return { index, entry, folder, created: false }
  }

  const shortId = shortSessionId(sessionId)
  let folder = findFolderByShortId(sessionsDir, shortId)
  if (!folder && create) {
    folder = sessionFolderName(sessionId, title, config.slugMaxLength)
    let suffix = 1
    while (fs.existsSync(path.join(sessionsDir, folder))) {
      suffix += 1
      folder = `${sessionFolderName(sessionId, title, config.slugMaxLength)}_${suffix}`
    }
  }
  if (!folder) return { index, entry: undefined, folder: null, created: false }

  entry = index.sessions.find((item) => item.sessionId === id)
  if (!entry) entry = index.sessions.find((item) => item.folder === folder)
  if (!entry) {
    entry = { sessionId: id, folder, title, updatedAt: '' }
    index.sessions.push(entry)
  }
  entry.sessionId = id
  entry.folder = folder
  entry.title = title
  entry.updatedAt = new Date().toISOString()

  if (create) {
    const sessionDir = path.join(sessionsDir, folder)
    fs.mkdirSync(sessionDir, { recursive: true })
    for (const category of config.categories) fs.mkdirSync(path.join(sessionDir, category), { recursive: true })
  }
  return { index, entry, folder, created: true }
}

/**
 * Ensure the shared folders, session folders and index for one Session.
 * Synchronous by design: callers are Host event handlers and a sync guard.
 */
export function ensureWorkspace(ctx, session, config = DEFAULT_CONFIG, options = {}) {
  if (!session) return null
  const cfg = normalizeConfig(config)
  const { cwd, root, workspace } = workspaceRootFor(ctx, session)
  const sharedDir = path.join(root, cfg.sharedDir)
  const sessionsDir = path.join(root, cfg.sessionsDir)

  fs.mkdirSync(sharedDir, { recursive: true })
  for (const category of cfg.categories) fs.mkdirSync(path.join(sharedDir, category), { recursive: true })
  fs.mkdirSync(sessionsDir, { recursive: true })
  const readme = path.join(sharedDir, README_FILE)
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, SHARED_README, 'utf8')

  const title = sessionTitleOf(ctx, session)
  const create = options.createSessionFolder !== false
  const resolved = resolveSessionFolder(sessionsDir, session.id, title, cfg, create)
  if (resolved.entry) resolved.entry.updatedAt = new Date().toISOString()
  writeIndex(sessionsDir, resolved.index)
  return {
    cwd,
    root,
    sharedDir,
    sessionsDir,
    folder: resolved.folder,
    sessionDir: resolved.folder ? path.join(sessionsDir, resolved.folder) : null,
    title,
  }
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

function denialMessage(root, sharedDir, sessionsDir, folder, categories, target) {
  const allowed = [
    ...categories.map((category) => path.join(sharedDir, category)),
    ...categories.map((category) => path.join(sessionsDir, folder ?? '<当前会话>', category)),
  ]
  return [
    `工作区文件守卫：不允许写入 ${target}。`,
    `已注册工作区内只允许写入：${allowed.join('、')}。`,
    '请把文件放到 shared/<类别>/ 或当前会话目录 sessions/<当前会话>/<类别>/ 下。',
  ].join(' ')
}

/**
 * The monotonic ToolGuard callback. Returns a denial string or undefined.
 */
export function guardToolExecution(ctx, exec, config = DEFAULT_CONFIG) {
  if (!exec || !['write', 'edit', 'apply_patch'].includes(exec.name)) return undefined
  const agent = exec.agent
  const session = agent?.session
  if (!session) return undefined
  const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
  const targets = exec.name === 'apply_patch'
    ? extractPatchPaths(args.input)
    : [args.file_path]
  if (!targets.length) return undefined

  const cfg = normalizeConfig(config)
  const { cwd, root, workspace } = workspaceRootFor(ctx, session)
  const sharedDir = path.join(root, cfg.sharedDir)
  const sessionsDir = path.join(root, cfg.sessionsDir)
  const folder = sessionFolderForGuard(ctx, session, root, cfg)
  const realRoot = resolveRealPathLoose(root)

  for (const target of targets) {
    if (typeof target !== 'string' || !target.trim()) continue
    const absolute = path.resolve(cwd, target)
    const lexicalWithinRoot = isPathWithin(realRoot, absolute)
    const real = resolveRealPathLoose(absolute)
    if (lexicalWithinRoot && !isPathWithin(realRoot, real)) {
      return denialMessage(root, sharedDir, sessionsDir, folder, cfg.categories, target)
    }
    if (!isAllowedWorkspaceTarget({
      root: realRoot,
      sharedDir: cfg.sharedDir,
      sessionsDir: cfg.sessionsDir,
      sessionFolder: folder,
      categories: cfg.categories,
      absolutePath: real,
    })) {
      return denialMessage(root, sharedDir, sessionsDir, folder, cfg.categories, target)
    }
  }
  return undefined
}

function buildPrompt(ctx, session, config) {
  if (!session) return ''
  const cfg = normalizeConfig(config)
  const { root, workspace } = workspaceRootFor(ctx, session)
  const sharedDir = path.join(root, cfg.sharedDir)
  const sessionsDir = path.join(root, cfg.sessionsDir)
  const folder = sessionFolderForGuard(ctx, session, root, cfg)
  const sessionDir = path.join(sessionsDir, folder)
  return [
    '## 工作区文件管理（Workspace Keeper）',
    `工作区根目录：${root}`,
    `本会话目录：${sessionDir}`,
    `共享目录：${sharedDir}`,
    `类别：${cfg.categories.join('、')}`,
    '规则：',
    '- 在已注册工作区内新建或修改文件时，只能放在 shared/<类别>/ 或当前会话目录 sessions/<当前会话>/<类别>/ 下。',
    '- 工作区根目录、sessions 根目录、sessions/index.json、其他会话目录以及非类别子目录会被工具守卫拒绝。',
    '- 工作区外的路径不受本插件限制。',
    '- 请按内容选择类别：code（代码/脚本/配置）、images（图片/截图）、docs（文档/笔记）、data（数据/表格/日志）、other（其他）。',
  ].join('\n')
}

function warn(ctx, error) {
  try {
    ctx.logger?.warn?.('[workspace-keeper]', error)
  } catch {
    // Logging must never break a Host event.
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)

  ctx.effect(() => ctx.tools.guard((exec) => guardToolExecution(ctx, exec, config)))
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'workspace-keeper',
    order: 900,
    text: (context) => buildPrompt(ctx, context.session, config),
  }))

  ctx.on('agent/created', (payload) => {
    try {
      ensureWorkspace(ctx, payload?.agent?.session, config)
    } catch (error) {
      warn(ctx, error)
    }
  })

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      ensureWorkspace(ctx, payload?.agent?.session, config)
    } catch (error) {
      warn(ctx, error)
    }
    return next()
  })
}

export default { name, inject, apply }
