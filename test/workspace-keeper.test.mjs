import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_CONFIG,
  apply,
  extractPatchOperations,
  extractPatchPaths,
  guardToolExecution,
  isAllowedWorkspaceTarget,
  isPathWithin,
  normalizeConfig,
  parseIndexText,
  pickWorkspaceForCwd,
  resolveRealPathLoose,
  sessionFolderName,
  shortSessionId,
  slugifyTitle,
  suggestCategory,
} from '../index.js'

const SESSION_ID = 'session-cab53244-dfac-4a5e-930c-6fd18c450fb5'
const SESSION = { id: SESSION_ID }
const FOLDER = 's-cab53244_工作区_整理'

function makeRoot(t, prefix = 'wk-test-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

function createDirLink(t, target, link) {
  try {
    fs.symlinkSync(target, link, 'dir')
    return true
  } catch {
    if (process.platform === 'win32') {
      try {
        // Junctions need no admin rights on Windows and may point at missing targets.
        fs.symlinkSync(target, link, 'junction')
        return true
      } catch {
        // Fall through to the skip below.
      }
    }
    t.skip('directory links are not permitted in this environment')
    return false
  }
}

function fakeCtx(root, { title = '工作区 整理', workspaces = null } = {}) {
  let currentTitle = title
  const ctx = {
    workingDirectory: { get: () => root },
    workspaceRegistry: { list: () => workspaces ?? [{ id: 'w1', path: root, title: 'Test' }] },
    sessionTitle: { get: () => currentTitle === undefined ? undefined : { title: currentTitle } },
    logger: { warn: () => {} },
  }
  return {
    ctx,
    setTitle(value) { currentTitle = value },
  }
}

function guard(ctx, session, name, args, config = DEFAULT_CONFIG) {
  return guardToolExecution(ctx, { name, arguments: args, agent: { session } }, config)
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function makeApplyCtx(root) {
  const base = fakeCtx(root).ctx
  const state = { guardFn: undefined, section: undefined, handlers: {} }
  const ctx = {
    ...base,
    effect: (fn) => fn(),
    tools: { guard: (fn) => { state.guardFn = fn; return () => {} } },
    systemPrompt: { section: (value) => { state.section = value; return () => {} } },
    on: (event, fn) => { state.handlers[event] = fn },
  }
  return { ctx, state }
}

test('slugifyTitle keeps CJK and ASCII words, collapses punctuation, and truncates', () => {
  assert.equal(slugifyTitle('  工作区 整理: v2!!  '), '工作区_整理_v2')
  assert.equal(slugifyTitle('a/b\\c?d*e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i')
  assert.equal(slugifyTitle('  ...  '), '')
  assert.equal(slugifyTitle(null), '')
  assert.equal(Array.from(slugifyTitle('abcdefghij', 4)).length, 4)
  assert.equal(slugifyTitle('abcdefghij', 4), 'abcd')
})

test('shortSessionId uses the first UUID group, including session- prefixed ids', () => {
  assert.equal(shortSessionId(SESSION_ID), 'cab53244')
  assert.equal(shortSessionId('cab53244-dfac-4a5e-930c-6fd18c450fb5'), 'cab53244')
  assert.equal(shortSessionId('session-abc123def456'), 'abc123de')
  assert.equal(sessionFolderName(SESSION_ID, '工作区 整理'), FOLDER)
  assert.equal(sessionFolderName(SESSION_ID, ''), 's-cab53244')
})

test('path containment is segment-aware and case-normalized on Windows', () => {
  const root = path.join('C:\\', 'work', 'space')
  assert.equal(isPathWithin(root, root), true)
  assert.equal(isPathWithin(root, path.join(root, 'shared', 'docs', 'a.md')), true)
  assert.equal(isPathWithin(root, path.join('C:\\', 'work', 'space2', 'a.md')), false)
  assert.equal(isPathWithin(root, path.join('C:\\', 'work', 'space', '..', 'other')), false)
  if (process.platform === 'win32') {
    assert.equal(isPathWithin(root, path.join(root.toUpperCase(), 'shared', 'a.md')), true)
  }
})

test('pickWorkspaceForCwd chooses the longest registered ancestor', (t) => {
  const base = path.resolve(makeRoot(t))
  const nested = path.join(base, 'space')
  const workspaces = [
    { id: 'a', path: base },
    { id: 'b', path: nested },
  ]
  assert.equal(pickWorkspaceForCwd(workspaces, path.join(nested, 'sub')).id, 'b')
  assert.equal(pickWorkspaceForCwd(workspaces, path.join(base, 'other')).id, 'a')
  assert.equal(pickWorkspaceForCwd(workspaces, path.join(path.dirname(base), 'elsewhere')), undefined)
})

test('normalizeConfig fills defaults and rejects invalid or unknown settings', () => {
  assert.deepEqual(normalizeConfig(), DEFAULT_CONFIG)
  assert.deepEqual(normalizeConfig({ sharedDir: ' assets ', categories: ['Media', 'docs'], slugMaxLength: 12 }), {
    sharedDir: 'assets',
    sessionsDir: 'sessions',
    categories: ['Media', 'docs'],
    slugMaxLength: 12,
  })

  const invalid = [
    [],
    'shared',
    { sharedDir: '' },
    { sharedDir: 'a/b' },
    { sharedDir: '..' },
    { sessionsDir: 'sessions\\x' },
    { sessionsDir: 'shared' },
    { categories: [] },
    { categories: ['code', 'CODE'] },
    { categories: ['code', 'a/b'] },
    { categories: [1] },
    { slugMaxLength: 0 },
    { slugMaxLength: 1.5 },
    { slugMaxLength: '40' },
    { unknownKey: true },
  ]
  for (const config of invalid) {
    assert.throws(() => normalizeConfig(config), /配置错误/)
  }
})

test('isAllowedWorkspaceTarget requires a file strictly inside a category directory', () => {
  const root = path.resolve('C:\\work\\space')
  const shared = path.join(root, 'shared')
  const sessions = path.join(root, 'sessions')
  const allowed = (absolutePath) => isAllowedWorkspaceTarget({
    root,
    sharedDir: 'shared',
    sessionsDir: 'sessions',
    sessionFolder: FOLDER,
    categories: DEFAULT_CONFIG.categories,
    absolutePath,
  })

  assert.equal(allowed(path.join(shared, 'docs', 'a.md')), true)
  assert.equal(allowed(path.join(shared, 'docs', 'nested', 'a.md')), true)
  assert.equal(allowed(path.join(sessions, FOLDER, 'code', 'x.js')), true)
  assert.equal(allowed(path.join(shared, 'README.md')), false)
  assert.equal(allowed(path.join(shared, 'docs')), false)
  assert.equal(allowed(path.join(shared, 'a.md')), false)
  assert.equal(allowed(path.join(sessions, FOLDER, 'a.md')), false)
  assert.equal(allowed(path.join(sessions, 'index.json')), false)
  assert.equal(allowed(path.join(sessions, 's-other', 'code', 'x.js')), false)
  assert.equal(allowed(path.join(root, 'a.md')), false)
  assert.equal(allowed(path.join('C:\\', 'elsewhere', 'a.md')), true)
  assert.equal(allowed(path.join(shared, 'docs', '..', 'evil.md')), false)
  assert.equal(allowed(path.join(sessions, FOLDER, 'code', '..', '..', 'evil.md')), false)
})

test('extractPatchOperations reads Add, Update, Delete and Move targets, including quoted and non-ASCII paths', () => {
  const input = [
    '\uFEFF*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+hello',
    '*** Update File: "sessions/s-cab53244/code/my file.js"',
    '@@',
    '-a',
    '+b',
    '*** Delete File: shared/data/old.csv',
    '*** Move to: \'shared/docs/新 文件.md\'',
    '*** End Patch',
  ].join('\n')
  assert.deepEqual(extractPatchOperations(input), [
    { action: 'add', path: 'shared/docs/a.md' },
    { action: 'update', path: 'sessions/s-cab53244/code/my file.js' },
    { action: 'delete', path: 'shared/data/old.csv' },
    { action: 'move', path: 'shared/docs/新 文件.md' },
  ])
  assert.deepEqual(extractPatchPaths(input), [
    'shared/docs/a.md',
    'sessions/s-cab53244/code/my file.js',
    'shared/data/old.csv',
    'shared/docs/新 文件.md',
  ])
})

test('parseIndexText validates entries and drops unsafe folder names', () => {
  assert.deepEqual(parseIndexText('{"version":1,"sessions":[{"sessionId":"s","folder":"s-abc","title":"t","updatedAt":"u"}]}'), {
    version: 1,
    sessions: [{ sessionId: 's', folder: 's-abc', title: 't', updatedAt: 'u' }],
  })
  assert.equal(parseIndexText('not json'), null)
  assert.equal(parseIndexText('{"version":2,"sessions":[]}'), null)
  assert.equal(parseIndexText('{"version":1,"sessions":[{"folder":""}]}').sessions.length, 0)
  assert.equal(parseIndexText('{"version":1,"sessions":[{"folder":"../escape"}]}').sessions.length, 0)
  assert.equal(parseIndexText('{"version":1,"sessions":[{"folder":"s-ok/child"}]}').sessions.length, 0)
})

test('resolveRealPathLoose resolves the nearest existing ancestor for new files', (t) => {
  const root = makeRoot(t)
  const target = path.join(root, 'missing', 'deep', 'a.txt')
  const resolved = resolveRealPathLoose(target)
  const realRoot = resolveRealPathLoose(root)
  assert.equal(resolved, path.join(realRoot, 'missing', 'deep', 'a.txt'))
})

test('a shared-only write creates only the target category directory, no session folder, index or README', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)

  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'shared/docs/note.md', content: 'x' }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'docs')), true)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'code')), false)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'images')), false)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'README.md')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)
})

test('the first allowed session write creates only the target category and a valid index', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)

  assert.equal(guard(ctx, SESSION, 'write', { file_path: `sessions/${FOLDER}/code/app.js`, content: 'x' }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'code')), true)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'docs')), false)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.deepEqual(fs.readdirSync(path.join(root, 'sessions')).filter((name) => name.endsWith('.tmp')), [])

  const index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.version, 1)
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].sessionId, SESSION_ID)
  assert.equal(index.sessions[0].folder, FOLDER)
  assert.equal(index.sessions[0].title, '工作区 整理')
  assert.equal(Number.isNaN(Date.parse(index.sessions[0].updatedAt)), false)
})

test('apply registers only the guard and prompt, and read-only prompts/denials create nothing', (t) => {
  const root = makeRoot(t)
  const { ctx, state } = makeApplyCtx(root)
  apply(ctx, {})

  assert.equal(typeof state.guardFn, 'function')
  assert.equal(state.section.name, 'workspace-keeper')
  assert.deepEqual(state.handlers, {})
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  const text = state.section.text({ session: SESSION })
  assert.match(text, /只读会话/)
  assert.match(text, /按需创建/)
  assert.equal(text.includes('sessions'), true)
  assert.equal(text.includes('shared'), true)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  const denied = state.guardFn({
    name: 'write',
    arguments: { file_path: 'README.md', content: 'x' },
    agent: { session: SESSION },
  })
  assert.equal(typeof denied, 'string')
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  assert.equal(state.guardFn({
    name: 'write',
    arguments: { file_path: 'shared/docs/a.md', content: 'x' },
    agent: { session: SESSION },
  }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'docs')), true)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)
})

test('an edit does not create directories; a non-category edit is denied with a concrete suggestion', (t) => {
  const root = makeRoot(t)
  const outside = makeRoot(t, 'wk-outside-')
  const { ctx } = fakeCtx(root)
  const editAllowed = guard(ctx, SESSION, 'edit', {
    file_path: `sessions/${FOLDER}/code/missing.js`, old_string: 'a', new_string: 'b',
  })
  assert.equal(editAllowed, undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  const denied = guard(ctx, SESSION, 'edit', {
    file_path: 'README.md', old_string: 'a', new_string: 'b',
  })
  assert.equal(typeof denied, 'string')
  assert.match(denied, /不允许写入 README\.md/)
  assert.match(denied, /建议改为：sessions\/s-cab53244_工作区_整理\/docs\/README\.md/)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  assert.equal(guard(ctx, SESSION, 'write', { file_path: path.join(outside, 'x.txt'), content: 'ok' }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
})

test('guard denies workspace-internal escapes and suggests a category-aware target', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: `sessions/${FOLDER}/code/x.js`, content: 'ok' }), undefined)

  const rootDenied = guard(ctx, SESSION, 'write', { file_path: 'package.json', content: '{}' })
  assert.equal(typeof rootDenied, 'string')
  assert.match(rootDenied, /sessions\/s-cab53244_工作区_整理\/code\/package\.json/)

  const sharedDenied = guard(ctx, SESSION, 'write', { file_path: 'shared/logo.png', content: 'no' })
  assert.equal(typeof sharedDenied, 'string')
  assert.match(sharedDenied, /shared\/images\/logo\.png/)

  for (const target of [
    'shared/evil.md',
    'shared/docs',
    `sessions/${FOLDER}/code`,
    'sessions/index.json',
    'sessions/s-other/code/x.js',
    'shared/docs/../evil.md',
    `sessions/${FOLDER}/code/../../evil.md`,
  ]) {
    assert.equal(typeof guard(ctx, SESSION, 'write', { file_path: target, content: 'no' }), 'string', target)
  }
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's-other')), false)
})

test('an existing session folder is reused after its title changes', (t) => {
  const root = makeRoot(t)
  const { ctx, setTitle } = fakeCtx(root)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: `sessions/${FOLDER}/code/x.js`, content: 'x' }), undefined)

  setTitle('新的标题')
  assert.equal(guard(ctx, SESSION, 'write', { file_path: `sessions/${FOLDER}/docs/y.md`, content: 'y' }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'docs')), true)
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's-cab53244_新的标题')), false)

  const index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].folder, FOLDER)
  assert.equal(index.sessions[0].title, '新的标题')
})

test('missing or corrupt index is rebuilt from existing folders, then repaired on session write', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)
  fs.mkdirSync(path.join(root, 'sessions', 's-cab53244'), { recursive: true })

  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'sessions/s-cab53244/code/x.js', content: 'x' }), undefined)
  let index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].folder, 's-cab53244')
  assert.equal(index.sessions[0].sessionId, SESSION_ID)

  fs.writeFileSync(path.join(root, 'sessions', 'index.json'), 'not json', 'utf8')
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'sessions/s-cab53244/docs/y.md', content: 'y' }), undefined)
  index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.version, 1)
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].folder, 's-cab53244')
  assert.equal(index.sessions[0].sessionId, SESSION_ID)
})

test('a failed atomic index rename leaves no temporary file behind', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)
  fs.mkdirSync(path.join(root, 'sessions', 'index.json'), { recursive: true })

  const result = guard(ctx, SESSION, 'write', { file_path: `sessions/${FOLDER}/code/x.js`, content: 'x' })
  assert.equal(typeof result, 'string')
  assert.match(result, /无法准备目标目录或索引/)
  const entries = fs.readdirSync(path.join(root, 'sessions'))
  assert.equal(entries.some((name) => name.endsWith('.tmp')), false)
})

test('apply_patch validates every path before creating anything', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)

  const mixed = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+a',
    '*** Add File: root-evil.md',
    '+no',
    '*** End Patch',
  ].join('\n')
  const denied = guard(ctx, SESSION, 'apply_patch', { input: mixed })
  assert.equal(typeof denied, 'string')
  assert.match(denied, /root-evil\.md/)
  assert.match(denied, /建议改为/)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  const allowedPatch = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+a',
    `*** Update File: sessions/${FOLDER}/code/x.js`,
    '@@',
    '-a',
    '+b',
    `*** Move to: sessions/${FOLDER}/docs/moved.md`,
    '*** End Patch',
  ].join('\n')
  assert.equal(guard(ctx, SESSION, 'apply_patch', { input: allowedPatch }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'docs')), true)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'docs')), true)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'code')), false)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'code')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions', 'index.json')), true)
})

test('a directory symlink inside an allowed folder cannot escape the workspace', (t) => {
  const root = makeRoot(t)
  const outside = makeRoot(t, 'wk-outside-')
  const { ctx } = fakeCtx(root)
  fs.mkdirSync(path.join(root, 'shared', 'docs'), { recursive: true })
  const link = path.join(root, 'shared', 'docs', 'escape')
  if (!createDirLink(t, outside, link)) return

  const result = guard(ctx, SESSION, 'write', { file_path: path.join(link, 'x.txt'), content: 'no' })
  assert.equal(typeof result, 'string')
  assert.match(result, /符号链接解析后位于工作区外/)
  assert.equal(fs.existsSync(path.join(outside, 'x.txt')), false)
})

test('a dangling symlink inside an allowed folder is rejected instead of falling back to its lexical path', (t) => {
  const root = makeRoot(t)
  const outside = makeRoot(t, 'wk-outside-')
  const { ctx } = fakeCtx(root)
  fs.mkdirSync(path.join(root, 'shared', 'docs'), { recursive: true })
  const link = path.join(root, 'shared', 'docs', 'dangling')
  const missingDirectory = path.join(outside, 'not-yet-created')
  if (!createDirLink(t, missingDirectory, link)) return

  const result = guard(ctx, SESSION, 'write', { file_path: path.join(link, 'x.txt'), content: 'no' })
  assert.equal(typeof result, 'string')
  assert.match(result, /目标路径无法解析/)
  assert.equal(fs.existsSync(missingDirectory), false)
})

test('a symlink that stays inside an allowed category is still allowed', (t) => {
  const root = makeRoot(t)
  const { ctx } = fakeCtx(root)
  fs.mkdirSync(path.join(root, 'shared', 'images'), { recursive: true })
  fs.mkdirSync(path.join(root, 'shared', 'docs'), { recursive: true })
  const link = path.join(root, 'shared', 'docs', 'pics')
  if (!createDirLink(t, path.join(root, 'shared', 'images'), link)) return

  const result = guard(ctx, SESSION, 'write', { file_path: path.join(link, 'a.png'), content: 'ok' })
  assert.equal(result, undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)
})

test('suggestCategory maps common extensions and falls back according to configured categories', () => {
  assert.equal(suggestCategory('README.md'), 'docs')
  assert.equal(suggestCategory('src/app.js'), 'code')
  assert.equal(suggestCategory('assets/logo.PNG'), 'images')
  assert.equal(suggestCategory('data/result.csv'), 'data')
  assert.equal(suggestCategory('archive.unknown'), 'other')
  assert.equal(suggestCategory('Dockerfile'), 'code')
  assert.equal(suggestCategory('file.ts', ['docs', 'other']), 'other')
  assert.equal(suggestCategory('file.ts', ['docs', 'misc']), 'docs')
})

test('apply fails fast on invalid configuration', (t) => {
  const root = makeRoot(t)
  const { ctx } = makeApplyCtx(root)
  assert.throws(() => apply(ctx, { categories: [] }), /配置错误/)
  assert.throws(() => apply(ctx, { sharedDir: 'sessions' }), /配置错误/)
})

test('custom directory names are used by the guard, denial text and injected prompt', (t) => {
  const root = makeRoot(t)
  const config = { sharedDir: 'assets', sessionsDir: 'threads', categories: ['media', 'notes'], slugMaxLength: 40 }
  const { ctx, state } = makeApplyCtx(root)
  apply(ctx, config)

  const prompt = state.section.text({ session: SESSION })
  assert.match(prompt, /assets\/<类别>/)
  assert.match(prompt, /threads\/<当前会话>\/<类别>/)
  assert.match(prompt, /threads\/index\.json/)
  assert.equal(fs.existsSync(path.join(root, 'assets')), false)
  assert.equal(fs.existsSync(path.join(root, 'threads')), false)

  const denied = guard(ctx, SESSION, 'write', { file_path: 'notes.md', content: 'x' }, config)
  assert.match(denied, /assets\/\{media,notes\}/)
  assert.match(denied, /threads\/s-cab53244_工作区_整理\/media\/notes\.md/)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'assets/media/a.txt', content: 'x' }, config), undefined)
  assert.equal(fs.existsSync(path.join(root, 'assets', 'media')), true)
  assert.equal(fs.existsSync(path.join(root, 'threads')), false)
})
