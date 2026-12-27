import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import * as workspaceKeeper from '../index.js'
import {
  DEFAULT_CONFIG,
  apply,
  extractPatchOperations,
  guardToolExecution,
  isPathWithin,
  normalizeConfig,
  parseIndexText,
  resolveRealPathLoose,
  sessionFolderName,
  shortSessionId,
  slugifyTitle,
  suggestCategory,
  suggestTargetPath,
} from '../index.js'

const SESSION_ID = 'session-cab53244-dfac-4a5e-930c-6fd18c450fb5'
const FOLDER = 's-cab53244_工作区_整理'

test('default export carries Config for the Cordis loader', () => {
  assert.equal(workspaceKeeper.default.Config, workspaceKeeper.Config)
  assert.equal(workspaceKeeper.default.apply, apply)
})

function makeRoot(t, prefix = 'wk-test-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

function createDirLink(t, target, link) {
  try {
    fs.symlinkSync(target, link, 'junction')
    return true
  } catch {
    try {
      fs.symlinkSync(target, link, 'dir')
      return true
    } catch {
      t.skip('directory links are not permitted in this environment')
      return false
    }
  }
}

function setup(t, { dirs, workspaceId = 'w1', title = '工作区 整理', cwd } = {}) {
  if (!dirs) dirs = [makeRoot(t)]
  if (!cwd) cwd = dirs[0]
  let currentCwd = cwd
  let currentTitle = title
  const workspace = { id: workspaceId, title: '测试工作区', defaultEnvironmentId: 'env1' }
  const environment = {
    id: 'env1',
    resources: dirs.map((dir) => ({ kind: 'dir', path: dir })),
  }
  const ctx = {
    workingDirectory: { get: () => currentCwd },
    workspaceRegistry: {
      resolveBySession: (sessionId) => (sessionId === SESSION_ID ? workspace : undefined),
      environments: { require: (id) => (id === 'env1' ? environment : undefined) },
    },
    sessionTitle: { get: () => (currentTitle === undefined ? undefined : { title: currentTitle }) },
  }
  return {
    ctx,
    workspace,
    session: { id: SESSION_ID },
    setCwd(value) { currentCwd = value },
    setTitle(value) { currentTitle = value },
  }
}

function guard(ctx, session, name, args, config = DEFAULT_CONFIG) {
  return guardToolExecution(ctx, { name, arguments: args, agent: { session } }, config)
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

test('slugifyTitle keeps CJK and ASCII words, collapses punctuation, and truncates', () => {
  assert.equal(slugifyTitle('  工作区 整理: v2!!  '), '工作区_整理_v2')
  assert.equal(slugifyTitle('a/b\\c?d*e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i')
  assert.equal(slugifyTitle('  ...  '), '')
  assert.equal(slugifyTitle(null), '')
  assert.equal(slugifyTitle('abcdefghij', 4), 'abcd')
})

test('shortSessionId uses the first UUID group and folder names stay stable', () => {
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

test('normalizeConfig fills defaults, reads volatile refs, and rejects bad values', () => {
  const whitelistRoot = path.join(os.tmpdir(), 'wk-config-whitelist-root')
  assert.deepEqual(normalizeConfig(), DEFAULT_CONFIG)
  assert.deepEqual(normalizeConfig({
    sharedDir: ' assets ',
    categories: ['Media', 'docs'],
    slugMaxLength: 12,
    whitelistWorkspaces: { get: () => ['w1'] },
    whitelistRoots: { get: () => [whitelistRoot] },
  }), {
    sharedDir: 'assets',
    sessionsDir: 'sessions',
    categories: ['Media', 'docs'],
    slugMaxLength: 12,
    whitelistWorkspaces: ['w1'],
    whitelistRoots: [path.resolve(whitelistRoot)],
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
    { whitelistRoots: ['relative/path'] },
    { whitelistWorkspaces: [''] },
    { unknownKey: true },
  ]
  for (const config of invalid) {
    assert.throws(() => normalizeConfig(config), /配置错误/)
  }
})

test('extractPatchOperations reads Add, Update, Delete and Move targets', () => {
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
})

test('guard is lazy: denied and read-only sessions create nothing; shared writes create no session dir', (t) => {
  const { ctx, session } = setup(t)
  const root = ctx.workingDirectory.get()

  assert.match(guard(ctx, session, 'write', { file_path: 'README.md' }), /建议改为/)
  assert.match(guard(ctx, session, 'write', { file_path: 'README.md' }), /sessions\/s-cab53244_工作区_整理\/docs\/README\.md/)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  assert.equal(guard(ctx, session, 'write', { file_path: `sessions/${FOLDER}/code/app.js` }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'code')), true)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  let index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].folder, FOLDER)

  assert.equal(guard(ctx, session, 'write', { file_path: 'shared/docs/guide.md' }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'docs')), true)
  index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.sessions.length, 1)

  const readOnly = { id: 'session-11112222-3333-4444-5555-666677778888' }
  assert.equal(guard(ctx, readOnly, 'write', { file_path: 'README.md' }), undefined)
  assert.equal(fs.readdirSync(path.join(root, 'sessions')).filter((name) => name.startsWith('s-')).length, 1)
})

test('multi-root workspaces manage each directory independently', (t) => {
  const rootA = makeRoot(t, 'wk-a-')
  const rootB = makeRoot(t, 'wk-b-')
  const { ctx, session, setCwd } = setup(t, { dirs: [rootA, rootB], cwd: rootA })

  assert.equal(guard(ctx, session, 'write', { file_path: `sessions/${FOLDER}/code/a.js` }), undefined)
  assert.equal(fs.existsSync(path.join(rootA, 'sessions', FOLDER, 'code')), true)
  assert.equal(fs.existsSync(path.join(rootB, 'sessions')), false)

  setCwd(rootB)
  assert.equal(guard(ctx, session, 'write', { file_path: `sessions/${FOLDER}/code/b.js` }), undefined)
  assert.equal(fs.existsSync(path.join(rootB, 'sessions', FOLDER, 'code')), true)
  assert.equal(fs.existsSync(path.join(rootA, 'sessions', FOLDER, 'code', 'b.js')), false)

  setCwd(rootA)
  const absoluteB = path.join(rootB, 'shared', 'images', 'shot.png')
  assert.equal(guard(ctx, session, 'write', { file_path: absoluteB }), undefined)
  assert.equal(fs.existsSync(path.join(rootB, 'shared', 'images')), true)
  assert.equal(fs.existsSync(path.join(rootA, 'shared')), false)
})

test('whitelisted workspace and root are skipped completely', (t) => {
  const root = makeRoot(t, 'wk-white-w-')
  const workspace = setup(t, { dirs: [root], workspaceId: 'skip-me' })
  assert.equal(guard(workspace.ctx, workspace.session, 'write', { file_path: 'anything.md' }, {
    ...DEFAULT_CONFIG,
    whitelistWorkspaces: ['skip-me'],
  }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  const rootA = makeRoot(t, 'wk-white-a-')
  const rootB = makeRoot(t, 'wk-white-b-')
  const multi = setup(t, { dirs: [rootA, rootB], cwd: rootA })
  const config = { ...DEFAULT_CONFIG, whitelistRoots: [rootB] }
  assert.equal(guard(multi.ctx, multi.session, 'write', { file_path: path.join(rootB, 'anything.md') }, config), undefined)
  assert.equal(fs.existsSync(path.join(rootB, 'shared')), false)
  assert.match(guard(multi.ctx, multi.session, 'write', { file_path: 'README.md' }, config), /不允许写入/)
})

test('project folders are created on demand and only inside a category', (t) => {
  const { ctx, session } = setup(t)
  const root = ctx.workingDirectory.get()
  assert.equal(guard(ctx, session, 'write', {
    file_path: `sessions/${FOLDER}/projects/alpha/code/x.py`,
  }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'projects', 'alpha', 'code')), true)
  assert.equal(guard(ctx, session, 'write', {
    file_path: `sessions/${FOLDER}/projects/beta/images/y.png`,
  }), undefined)
  assert.match(guard(ctx, session, 'write', {
    file_path: `sessions/${FOLDER}/projects/alpha/README.md`,
  }), /不在允许的类别目录/)
  assert.match(guard(ctx, session, 'write', {
    file_path: `sessions/${FOLDER}/projects/alpha`,
  }), /不在允许的类别目录/)
  assert.equal(suggestTargetPath({
    root,
    cwd: root,
    sharedDir: 'shared',
    sessionsDir: 'sessions',
    folder: FOLDER,
    target: `sessions/${FOLDER}/projects/alpha/README.md`,
    categories: DEFAULT_CONFIG.categories,
  }), `sessions/${FOLDER}/projects/alpha/docs/README.md`)
})

test('apply_patch validates every path before creating anything', (t) => {
  const { ctx, session } = setup(t)
  const root = ctx.workingDirectory.get()
  const bad = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+hello',
    '*** Add File: sessions/index.json',
    '+{}',
    '*** End Patch',
  ].join('\n')
  assert.match(guard(ctx, session, 'apply_patch', { input: bad }), /不允许写入 sessions\/index\.json/)
  assert.equal(fs.existsSync(path.join(root, 'shared')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  const good = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+hello',
    `*** Add File: sessions/${FOLDER}/code/b.js`,
    '+x',
    '*** End Patch',
  ].join('\n')
  assert.equal(guard(ctx, session, 'apply_patch', { input: good }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'docs', 'a.md')), false)
  assert.equal(fs.existsSync(path.join(root, 'sessions', FOLDER, 'code')), true)

  const fresh = setup(t)
  const freshRoot = fresh.ctx.workingDirectory.get()
  const updateOnly = '*** Begin Patch\n*** Update File: shared/docs/ghost.md\n@@\n-a\n+b\n*** End Patch'
  assert.equal(guard(fresh.ctx, fresh.session, 'apply_patch', { input: updateOnly }), undefined)
  assert.equal(fs.existsSync(path.join(freshRoot, 'shared')), false)
})

test('edit does not create folders; corrupt index rebuilds from existing folders', (t) => {
  const { ctx, session } = setup(t)
  const root = ctx.workingDirectory.get()
  assert.equal(guard(ctx, session, 'edit', { file_path: `sessions/${FOLDER}/docs/note.md` }), undefined)
  assert.equal(fs.existsSync(path.join(root, 'sessions')), false)

  assert.equal(guard(ctx, session, 'write', { file_path: `sessions/${FOLDER}/docs/note.md` }), undefined)
  fs.writeFileSync(path.join(root, 'sessions', 'index.json'), '{ broken')
  assert.equal(guard(ctx, session, 'write', { file_path: `sessions/${FOLDER}/code/app.js` }), undefined)
  const index = readJson(path.join(root, 'sessions', 'index.json'))
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].sessionId, SESSION_ID)
  assert.equal(index.sessions[0].folder, FOLDER)
})

test('dangling and escaping symlinks are denied; in-category links are allowed', (t) => {
  const { ctx, session } = setup(t)
  const root = ctx.workingDirectory.get()
  const outside = makeRoot(t, 'wk-out-')
  const docs = path.join(root, 'shared', 'docs')
  fs.mkdirSync(docs, { recursive: true })

  const dangling = path.join(docs, 'dangling')
  if (createDirLink(t, path.join(outside, 'missing'), dangling)) {
    assert.match(guard(ctx, session, 'write', { file_path: 'shared/docs/dangling/x.md' }), /无法解析|符号链接/)
    assert.equal(fs.existsSync(path.join(outside, 'missing')), false)
  }

  const escape = path.join(docs, 'escape')
  if (createDirLink(t, outside, escape)) {
    assert.match(guard(ctx, session, 'write', { file_path: 'shared/docs/escape/x.md' }), /符号链接解析后位于工作区外/)
    assert.equal(fs.existsSync(path.join(outside, 'x.md')), false)
  }

  const real = path.join(docs, 'real')
  fs.mkdirSync(real)
  const alias = path.join(docs, 'alias')
  if (createDirLink(t, real, alias)) {
    assert.equal(guard(ctx, session, 'write', { file_path: 'shared/docs/alias/ok.md' }), undefined)
  }
})

test('resolveRealPathLoose throws on a dangling link', (t) => {
  const root = makeRoot(t)
  const link = path.join(root, 'dangling')
  if (!createDirLink(t, path.join(root, 'missing-target'), link)) return
  assert.throws(() => resolveRealPathLoose(link))
})

test('index sanitizes unsafe folders and suggestion maps extensions', () => {
  const parsed = parseIndexText(JSON.stringify({
    version: 1,
    sessions: [
      { sessionId: 'a', folder: '../escape', title: 'x', updatedAt: '' },
      { sessionId: 'b', folder: 's-safe_name', title: 'ok', updatedAt: '' },
    ],
  }))
  assert.equal(parsed.sessions.length, 1)
  assert.equal(parsed.sessions[0].folder, 's-safe_name')
  assert.equal(suggestCategory('a.png'), 'images')
  assert.equal(suggestCategory('a.py'), 'code')
  assert.equal(suggestCategory('a.md'), 'docs')
  assert.equal(suggestCategory('a.csv'), 'data')
  assert.equal(suggestCategory('a.unknown'), 'other')
})

test('apply registers settings, guard and prompt only; whitelist yields no prompt', (t) => {
  const { ctx, workspace } = setup(t)
  const state = { guard: undefined, section: undefined, configured: 0, handlers: {} }
  const full = {
    ...ctx,
    effect: (fn) => fn(),
    settings: { configure: (options) => { state.configured += 1; assert.equal(options.auto, false); return () => {} } },
    tools: { guard: (fn) => { state.guard = fn; return () => {} } },
    systemPrompt: { section: (section) => { state.section = section; return () => {} } },
    on: (event, fn) => { state.handlers[event] = fn },
  }
  apply(full, { whitelistWorkspaces: [workspace.id] })
  assert.equal(state.configured, 1)
  assert.equal(typeof state.guard, 'function')
  assert.equal(state.section.name, 'workspace-keeper')
  assert.equal(state.section.order, 900)
  assert.equal(state.section.text({ session: { id: SESSION_ID } }), '')
  assert.deepEqual(state.handlers, {})

  const other = setup(t, { dirs: [makeRoot(t, 'wk-prompt-')] })
  const state2 = { guard: undefined, section: undefined }
  const full2 = {
    ...other.ctx,
    effect: (fn) => fn(),
    settings: { configure: () => () => {} },
    tools: { guard: (fn) => { state2.guard = fn; return () => {} } },
    systemPrompt: { section: (section) => { state2.section = section; return () => {} } },
  }
  apply(full2, {})
  const prompt = state2.section.text({ session: other.session })
  assert.match(prompt, /每个根目录独立管理/)
  assert.match(prompt, /projects\/<项目>/)
})

test('web settings page reads, subscribes to, and mutates its configForms form', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /inject: \['slots', 'workspaces', 'configForms'\]/)
  assert.match(source, /ctx\.configForms\.get\(PKG\)/)
  assert.match(source, /useFormSnapshot\(form\)/)
  assert.match(source, /form\.getSnapshot\(\)/)
  assert.match(source, /form\.subscribe\(listener\)/)
  assert.match(source, /form\.mutate\(/)
  assert.doesNotMatch(source, /var form = props && props\.form\n/)
})
