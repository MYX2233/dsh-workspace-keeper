/**
 * dsh-workspace-keeper — Host-only DSH bundle.
 *
 * Manages every directory of a Workspace's default environment independently:
 * shared category folders and per-Session category / project folders. Nothing
 * is created until an allowed file-tool write targets a managed directory. A
 * monotonic tool guard denies workspace-internal writes outside the allowed
 * folders. Workspaces and root directories on the whitelist are skipped
 * entirely: no prompt, no directories, no interception.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

export const name = 'dsh-workspace-keeper'
export const inject = [
  'tools',
  'systemPrompt',
  'workingDirectory',
  'workspaceRegistry',
  'sessionTitle',
  'settings',
]

export const DEFAULT_CONFIG = Object.freeze({
  sharedDir: 'shared',
  sessionsDir: 'sessions',
  categories: ['code', 'images', 'docs', 'data', 'other'],
  slugMaxLength: 40,
  whitelistWorkspaces: [],
  whitelistRoots: [],
})

const INDEX_VERSION = 1
const INDEX_FILE = 'index.json'
const PROJECTS_DIR = 'projects'
const CONFIG_KEYS = new Set([
  'sharedDir',
  'sessionsDir',
  'categories',
  'slugMaxLength',
  'whitelistWorkspaces',
  'whitelistRoots',
])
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

function schemasteryAnchors() {
  const anchors = []
  if (process.env.DSH_INSTALL_DIR) {
    anchors.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  }
  const resources = process.resourcesPath
    || path.join(path.dirname(process.execPath || ''), 'resources')
  for (const appDir of ['app.asar', 'app']) {
    anchors.push(path.join(resources, appDir, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  }
  try {
    anchors.push(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'))
  } catch {
    // A linked workspace checkout is outside the host's node_modules tree.
  }
  return anchors
}

function loadSchemastery() {
  for (const anchor of schemasteryAnchors()) {
    try {
      return createRequire(anchor)('@deepseek-ai/schemastery')
    } catch {
      // Try the next host installation anchor.
    }
  }
  return null
}

const z = loadSchemastery()

/** DSH settings schema. Only the whitelist fields are live-editable. */
export const Config = z
  ? z.object({
    sharedDir: z.string().default(DEFAULT_CONFIG.sharedDir),
    sessionsDir: z.string().default(DEFAULT_CONFIG.sessionsDir),
    categories: z.array(z.string()).default([...DEFAULT_CONFIG.categories]),
    slugMaxLength: z.number().min(1).max(200).default(DEFAULT_CONFIG.slugMaxLength),
    whitelistWorkspaces: z.array(z.string()).default([]).volatile(),
    whitelistRoots: z.array(z.string()).default([]).volatile(),
  })
  : undefined

function configError(message) {
  throw new TypeError(`[workspace-keeper] 配置错误：${message}`)
}

function readLiveValue(value) {
  if (value && typeof value === 'object' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return value
    }
  }
  return value
}

function isUnsafeSegment(value) {
  if (typeof value !== 'string') return true
  const text = value.trim()
  if (!text || text === '.' || text === '..') return true
  if (UNSAFE_SEGMENT.test(text)) return true
  if (/[. ]$/.test(text)) return true
  if (process.platform === 'win32' && WINDOWS_RESERVED_NAME.test(text)) return true
  return false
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

function normalizeStringList(value, label) {
  if (value === undefined) return []
  if (!Array.isArray(value)) configError(`${label} 必须是字符串数组`)
  const seen = new Set()
  const result = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) configError(`${label} 不能包含空字符串`)
    const text = item.trim()
    if (seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function normalizeRootList(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) configError('whitelistRoots 必须是字符串数组')
  const seen = new Set()
  const result = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) configError('whitelistRoots 不能包含空字符串')
    const text = item.trim()
    if (!path.isAbsolute(text)) configError(`whitelistRoots 必须是绝对路径：${text}`)
    const resolved = path.resolve(text)
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (seen.has(key)) continue
    seen.add(key)
    result.push(resolved)
  }
  return result
}

export function normalizeConfig(config = {}) {
  const raw = config === undefined || config === null ? {} : config
  if (typeof raw !== 'object' || Array.isArray(raw)) configError('配置必须是对象')
  for (const key of Object.keys(raw)) {
    if (!CONFIG_KEYS.has(key)) configError(`未知配置项：${key}`)
  }

  const sharedDir = raw.sharedDir === undefined
    ? DEFAULT_CONFIG.sharedDir
    : assertSafeSegment(readLiveValue(raw.sharedDir), 'sharedDir')
  const sessionsDir = raw.sessionsDir === undefined
    ? DEFAULT_CONFIG.sessionsDir
    : assertSafeSegment(readLiveValue(raw.sessionsDir), 'sessionsDir')
  if (sharedDir.toLowerCase() === sessionsDir.toLowerCase()) {
    configError('sharedDir 与 sessionsDir 不能相同')
  }

  let categories
  const rawCategories = readLiveValue(raw.categories)
  if (rawCategories === undefined) {
    categories = [...DEFAULT_CONFIG.categories]
  } else {
    if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
      configError('categories 必须是非空字符串数组')
    }
    categories = rawCategories.map((item, index) => assertSafeSegment(item, `categories[${index}]`))
  }
  const seen = new Set()
  for (const category of categories) {
    const key = category.toLowerCase()
    if (seen.has(key)) configError(`categories 不能包含重复项：${category}`)
    seen.add(key)
  }

  let slugMaxLength = DEFAULT_CONFIG.slugMaxLength
  const rawSlugMaxLength = readLiveValue(raw.slugMaxLength)
  if (rawSlugMaxLength !== undefined) {
    if (!Number.isInteger(rawSlugMaxLength) || rawSlugMaxLength < 1 || rawSlugMaxLength > 200) {
      configError('slugMaxLength 必须是 1 到 200 之间的整数')
    }
    slugMaxLength = rawSlugMaxLength
  }

  return {
    sharedDir,
    sessionsDir,
    categories,
    slugMaxLength,
    whitelistWorkspaces: normalizeStringList(readLiveValue(raw.whitelistWorkspaces), 'whitelistWorkspaces'),
    whitelistRoots: normalizeRootList(readLiveValue(raw.whitelistRoots)),
  }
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

function sameSegment(a, b) {
  return process.platform === 'win32'
    ? String(a).toLowerCase() === String(b).toLowerCase()
    : String(a) === String(b)
}

function configuredName(value, candidates) {
  return (candidates ?? []).find((candidate) => sameSegment(candidate, value))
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

function workspaceForSession(ctx, session) {
  try {
    return ctx.workspaceRegistry?.resolveBySession?.(session.id)
  } catch {
    return undefined
  }
}

function workspaceRoots(ctx, workspace) {
  if (!workspace) return []
  let environment
  try {
    const environments = ctx.workspaceRegistry?.environments
    environment = typeof environments?.require === 'function'
      ? environments.require(workspace.defaultEnvironmentId)
      : environments?.get?.(workspace.defaultEnvironmentId)
  } catch {
    environment = undefined
  }
  const resources = Array.isArray(environment?.resources) ? environment.resources : []
  const roots = []
  for (const resource of resources) {
    if (resource?.kind === 'dir' && typeof resource.path === 'string' && resource.path) {
      roots.push(path.resolve(resource.path))
    }
  }
  if (!roots.length && typeof workspace.path === 'string' && workspace.path) {
    roots.push(path.resolve(workspace.path))
  }
  const seen = new Set()
  return roots.filter((root) => {
    const key = toKey(root)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function workspaceIsWhitelisted(workspace, config) {
  return Boolean(workspace) && config.whitelistWorkspaces.includes(String(workspace.id))
}

function rootIsWhitelisted(root, config) {
  return config.whitelistRoots.some((white) => isPathWithin(white, root))
}

function targetIsWhitelisted(target, config) {
  return config.whitelistRoots.some((white) => isPathWithin(white, target))
}

function managedRootStates(ctx, workspace, config) {
  if (!workspace || workspaceIsWhitelisted(workspace, config)) return []
  const states = []
  for (const root of workspaceRoots(ctx, workspace)) {
    if (rootIsWhitelisted(root, config)) continue
    let realRoot
    try {
      realRoot = resolveRealPathLoose(root)
    } catch {
      realRoot = undefined
    }
    states.push({ root, realRoot })
  }
  return states
}

function selectRoot(states, absolute, real) {
  const realMatches = states
    .filter((state) => state.realRoot && isPathWithin(state.realRoot, real))
    .sort((a, b) => b.realRoot.length - a.realRoot.length)
  if (realMatches.length) return realMatches[0]
  const lexicalMatches = states
    .filter((state) => isPathWithin(state.root, absolute))
    .sort((a, b) => b.root.length - a.root.length)
  return lexicalMatches[0]
}

function lexicalRoot(states, absolute) {
  return states
    .filter((state) => isPathWithin(state.root, absolute))
    .sort((a, b) => b.root.length - a.root.length)[0]
}

function relativeSegments(root, target) {
  const relative = path.relative(root, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return relative.split(path.sep)
}

function matchAllowedTarget({ state, folder, config, target }) {
  if (!state?.realRoot) return null
  const parts = relativeSegments(state.realRoot, target)
  if (!parts || parts.length < 2) return null

  const sharedName = configuredName(parts[0], [config.sharedDir])
  if (sharedName) {
    if (parts.length < 3) return null
    const category = configuredName(parts[1], config.categories)
    if (!category) return null
    return {
      kind: 'shared',
      category,
      dir: path.join(state.realRoot, config.sharedDir, category),
    }
  }

  const sessionsName = configuredName(parts[0], [config.sessionsDir])
  if (!sessionsName || !sameSegment(parts[1], folder)) return null

  const rest = parts.slice(2)
  if (rest.length < 2) return null
  if (sameSegment(rest[0], PROJECTS_DIR)) {
    if (rest.length < 4) return null
    const project = rest[1]
    if (isUnsafeSegment(project)) return null
    const category = configuredName(rest[2], config.categories)
    if (!category) return null
    return {
      kind: 'project',
      project,
      category,
      dir: path.join(state.realRoot, config.sessionsDir, folder, PROJECTS_DIR, project, category),
    }
  }

  const category = configuredName(rest[0], config.categories)
  if (!category) return null
  return {
    kind: 'session',
    category,
    dir: path.join(state.realRoot, config.sessionsDir, folder, category),
  }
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

function projectFromTarget(root, cwd, sessionsDir, folder, target) {
  const absolute = path.resolve(cwd, target)
  if (!isPathWithin(root, absolute)) return ''
  const parts = relativeSegments(root, absolute)
  if (!parts || parts.length < 4) return ''
  if (!sameSegment(parts[0], sessionsDir) || !sameSegment(parts[1], folder)) return ''
  if (!sameSegment(parts[2], PROJECTS_DIR)) return ''
  return isUnsafeSegment(parts[3]) ? '' : parts[3]
}

export function suggestTargetPath({
  root,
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
  const parts = isPathWithin(root, absolute) ? relativeSegments(root, absolute) : null
  const inShared = Boolean(parts && sameSegment(parts[0], sharedDir))
  const project = projectFromTarget(root, cwd, sessionsDir, folder, target)
  let suggestion
  if (inShared) suggestion = path.join(root, sharedDir, category, basename)
  else if (project) suggestion = path.join(root, sessionsDir, folder, PROJECTS_DIR, project, category, basename)
  else suggestion = path.join(root, sessionsDir, folder, category, basename)
  const relative = path.relative(cwd, suggestion)
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative)
    ? relative.split(path.sep).join('/')
    : suggestion
}

function denialMessage({ root, cwd, sharedDir, sessionsDir, folder, categories, target, reason }) {
  const shownTarget = String(target).replace(/[\r\n]+/g, ' ')
  const suggestion = suggestTargetPath({
    root, cwd, sharedDir, sessionsDir, folder, categories, target,
  })
  return [
    `工作区文件守卫：不允许写入 ${shownTarget}。`,
    `原因：${reason}。`,
    `允许写入：${root} 下的 ${sharedDir}/{${categories.join(',')}}/…、${sessionsDir}/${folder}/{${categories.join(',')}}/…，或 ${sessionsDir}/${folder}/${PROJECTS_DIR}/<项目>/{${categories.join(',')}}/…。`,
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
 * Directories, session folders and the per-root index are materialized lazily,
 * after every target in the call has passed validation and only for allowed
 * targets. A whitelisted Workspace or root is skipped completely.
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
  const workspace = workspaceForSession(ctx, session)
  if (!workspace || workspaceIsWhitelisted(workspace, cfg)) return undefined
  const states = managedRootStates(ctx, workspace, cfg)
  if (!states.length) return undefined

  const cwd = sessionCwd(ctx, session)
  const plans = []
  for (const operation of operations) {
    const target = operation.path
    const absolute = path.resolve(cwd, target)
    if (targetIsWhitelisted(absolute, cfg)) continue

    let real
    try {
      real = resolveRealPathLoose(absolute)
    } catch {
      const lexical = lexicalRoot(states, absolute)
      if (!lexical) continue
      return denialMessage({
        root: lexical.root,
        cwd,
        sharedDir: cfg.sharedDir,
        sessionsDir: cfg.sessionsDir,
        folder: sessionFolderForGuard(ctx, session, lexical.realRoot ?? lexical.root, cfg),
        categories: cfg.categories,
        target,
        reason: '目标路径无法解析，可能包含悬空或无效的符号链接',
      })
    }
    if (targetIsWhitelisted(real, cfg)) continue

    const state = selectRoot(states, absolute, real)
    if (!state) continue
    if (!state.realRoot) {
      return denialMessage({
        root: state.root,
        cwd,
        sharedDir: cfg.sharedDir,
        sessionsDir: cfg.sessionsDir,
        folder: sessionFolderForGuard(ctx, session, state.root, cfg),
        categories: cfg.categories,
        target,
        reason: '无法解析工作区根目录，可能包含悬空或无效的符号链接',
      })
    }
    if (!isPathWithin(state.realRoot, real)) {
      return denialMessage({
        root: state.root,
        cwd,
        sharedDir: cfg.sharedDir,
        sessionsDir: cfg.sessionsDir,
        folder: sessionFolderForGuard(ctx, session, state.realRoot, cfg),
        categories: cfg.categories,
        target,
        reason: '目标经符号链接解析后位于工作区外',
      })
    }

    const folder = sessionFolderForGuard(ctx, session, state.realRoot, cfg)
    const match = matchAllowedTarget({ state, folder, config: cfg, target: real })
    if (!match) {
      return denialMessage({
        root: state.root,
        cwd,
        sharedDir: cfg.sharedDir,
        sessionsDir: cfg.sessionsDir,
        folder,
        categories: cfg.categories,
        target,
        reason: '目标不在允许的类别目录中',
      })
    }
    if (operation.materialize) {
      plans.push({ state, folder, dir: path.dirname(real), kind: match.kind })
    }
  }

  if (!plans.length) return undefined

  try {
    for (const plan of plans) fs.mkdirSync(plan.dir, { recursive: true })
    const recorded = new Set()
    for (const plan of plans) {
      if (plan.kind === 'shared') continue
      const key = toKey(plan.state.realRoot)
      if (recorded.has(key)) continue
      recorded.add(key)
      recordSessionWrite(
        path.join(plan.state.realRoot, cfg.sessionsDir),
        session.id,
        plan.folder,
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
  const workspace = workspaceForSession(ctx, session)
  if (!workspace || workspaceIsWhitelisted(workspace, cfg)) return ''
  const states = managedRootStates(ctx, workspace, cfg)
  if (!states.length) return ''

  const lines = [
    '## 工作区文件管理（Workspace Keeper）',
    `工作区：${workspace.title ?? workspace.id}`,
    '以下每个根目录独立管理，各自有自己的 shared、sessions 和 index.json：',
  ]
  for (const state of states) {
    const folder = sessionFolderForGuard(ctx, session, state.realRoot ?? state.root, cfg)
    const root = state.root
    lines.push(
      `### 根目录：${root}`,
      `- 共享：${root}/${cfg.sharedDir}/<类别>/`,
      `- 本会话：${root}/${cfg.sessionsDir}/${folder}/<类别>/`,
      `- 子项目：${root}/${cfg.sessionsDir}/${folder}/${PROJECTS_DIR}/<项目>/<类别>/`,
    )
  }
  lines.push(
    `类别：${cfg.categories.join('、')}`,
    '规则：',
    '- 在已注册工作区内新建或修改文件时，只能放在当前根目录的 shared/<类别>/、本会话 <类别>/，或本会话 projects/<项目>/<类别>/ 下。',
    '- 每个根目录独立：不能把一个根目录的 shared/sessions 路径套用到另一个根目录。',
    '- 目录、会话文件夹、项目文件夹和索引只在首次获准写入时按需创建；只读会话和仅调用读取工具不会产生任何目录或文件。',
    '- 写入 shared 不会创建会话目录或 sessions/index.json；写入会话或项目目录才会在对应根目录创建目录并记录索引。',
    `- 根目录本身、${cfg.sessionsDir} 根目录、${cfg.sessionsDir}/index.json、其他会话目录、类别目录本身和 projects 根目录都会被工具守卫拒绝。`,
    '- 项目名使用简短、稳定的名称；同一项目的文件都放进该项目的类别目录，非项目文件直接放会话的类别目录。',
    '- 工作区外的路径不受本插件限制；白名单中的工作区或根目录完全跳过，不显示也不拦截。',
    '- 类别目录下可以按需再建子目录；不要提前创建空的类别目录、项目目录或占位文件。',
    '- 守卫拒绝时会给出一个建议目标路径，但不会自动改写工具参数。',
    '- 请按内容选择类别：code（代码/脚本/配置）、images（图片/截图）、docs（文档/笔记）、data（数据/表格/日志）、other（其他）。',
  )
  return lines.join('\n')
}

export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  if (ctx.settings && typeof ctx.settings.configure === 'function') {
    ctx.effect(() => ctx.settings.configure({ auto: false }))
  }
  ctx.effect(() => ctx.tools.guard((exec) => guardToolExecution(ctx, exec, config)))
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'workspace-keeper',
    order: 900,
    text: (context) => buildPrompt(ctx, context.session, config),
  }))
}

export default { name, inject, Config, apply }
