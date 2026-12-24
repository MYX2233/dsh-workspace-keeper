import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_CONFIG,
  apply,
  ensureWorkspace,
  extractPatchPaths,
  guardToolExecution,
  isAllowedWorkspaceTarget,
  isPathWithin,
  parseIndexText,
  pickWorkspaceForCwd,
  resolveRealPathLoose,
  sessionFolderName,
  shortSessionId,
  slugifyTitle,
} from '../index.js'

const SESSION_ID = 'session-cab53244-dfac-4a5e-930c-6fd18c450fb5'
const SESSION = { id: SESSION_ID }

function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wk-test-'))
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

function guard(ctx, session, name, args) {
  return guardToolExecution(ctx, { name, arguments: args, agent: { session } }, DEFAULT_CONFIG)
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
  assert.equal(sessionFolderName(SESSION_ID, '工作区 整理'), 's-cab53244_工作区_整理')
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

test('pickWorkspaceForCwd chooses the longest registered ancestor', () => {
  const base = path.resolve(makeRoot())
  const nested = path.join(base, 'space')
  const workspaces = [
    { id: 'a', path: base },
    { id: 'b', path: nested },
  ]
  assert.equal(pickWorkspaceForCwd(workspaces, path.join(nested, 'sub')).id, 'b')
  assert.equal(pickWorkspaceForCwd(workspaces, path.join(base, 'other')).id, 'a')
  assert.equal(pickWorkspaceForCwd(workspaces, path.join(path.dirname(base), 'elsewhere')), undefined)
})

test('isAllowedWorkspaceTarget requires a category directory under shared or the current session', () => {
  const root = path.resolve('C:\\work\\space')
  const shared = path.join(root, 'shared')
  const sessions = path.join(root, 'sessions')
  const folder = 's-cab53244_工作区_整理'
  const allowed = (absolutePath) => isAllowedWorkspaceTarget({
    root,
    sharedDir: 'shared',
    sessionsDir: 'sessions',
    sessionFolder: folder,
    categories: DEFAULT_CONFIG.categories,
    absolutePath,
  })

  assert.equal(allowed(path.join(shared, 'docs', 'a.md')), true)
  assert.equal(allowed(path.join(sessions, folder, 'code', 'x.js')), true)
  assert.equal(allowed(path.join(shared, 'README.md')), false)
  assert.equal(allowed(path.join(shared, 'a.md')), false)
  assert.equal(allowed(path.join(sessions, folder, 'a.md')), false)
  assert.equal(allowed(path.join(sessions, 'index.json')), false)
  assert.equal(allowed(path.join(sessions, 's-other', 'code', 'x.js')), false)
  assert.equal(allowed(path.join(root, 'a.md')), false)
  assert.equal(allowed(path.join('C:\\', 'elsewhere', 'a.md')), true)
  assert.equal(allowed(path.join(shared, 'docs', '..', 'evil.md')), false)
  assert.equal(allowed(path.join(sessions, folder, 'code', '..', '..', 'evil.md')), false)
})

test('extractPatchPaths reads Add, Update, Delete and Move targets', () => {
  const input = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+hello',
    '*** Update File: sessions/s-cab53244/code/x.js',
    '@@',
    '-a',
    '+b',
    '*** Delete File: shared/data/old.csv',
    '*** Move to: shared/docs/new.md',
    '*** End Patch',
  ].join('\n')
  assert.deepEqual(extractPatchPaths(input), [
    'shared/docs/a.md',
    'sessions/s-cab53244/code/x.js',
    'shared/data/old.csv',
    'shared/docs/new.md',
  ])
})

test('parseIndexText validates and normalizes entries', () => {
  assert.deepEqual(parseIndexText('{"version":1,"sessions":[{"sessionId":"s","folder":"f","title":"t","updatedAt":"u"}]}'), {
    version: 1,
    sessions: [{ sessionId: 's', folder: 'f', title: 't', updatedAt: 'u' }],
  })
  assert.equal(parseIndexText('not json'), null)
  assert.equal(parseIndexText('{"version":2,"sessions":[]}'), null)
  assert.equal(parseIndexText('{"version":1,"sessions":[{"folder":""}]}').sessions.length, 0)
})

test('ensureWorkspace creates the layout, index, and reuses the folder after title changes', () => {
  const root = makeRoot()
  const { ctx, setTitle } = fakeCtx(root)
  const result = ensureWorkspace(ctx, SESSION)
  const folder = 's-cab53244_工作区_整理'

  assert.equal(result.folder, folder)
  for (const category of DEFAULT_CONFIG.categories) {
    assert.equal(fs.existsSync(path.join(root, 'shared', category)), true)
    assert.equal(fs.existsSync(path.join(root, 'sessions', folder, category)), true)
  }
  assert.equal(fs.existsSync(path.join(root, 'shared', 'README.md')), true)

  const index = JSON.parse(fs.readFileSync(path.join(root, 'sessions', 'index.json'), 'utf8'))
  assert.equal(index.version, 1)
  assert.equal(index.sessions[0].sessionId, SESSION_ID)
  assert.equal(index.sessions[0].folder, folder)

  setTitle('新的标题')
  const again = ensureWorkspace(ctx, SESSION)
  assert.equal(again.folder, folder)
  const updated = JSON.parse(fs.readFileSync(path.join(root, 'sessions', 'index.json'), 'utf8'))
  assert.equal(updated.sessions[0].title, '新的标题')
})

test('ensureWorkspace rebuilds a missing index from existing session folders', () => {
  const root = makeRoot()
  const { ctx } = fakeCtx(root)
  ensureWorkspace(ctx, SESSION)
  fs.rmSync(path.join(root, 'sessions', 'index.json'))
  const result = ensureWorkspace(ctx, SESSION)
  assert.equal(result.folder, 's-cab53244_工作区_整理')
  const index = JSON.parse(fs.readFileSync(path.join(root, 'sessions', 'index.json'), 'utf8'))
  assert.equal(index.sessions.length, 1)
  assert.equal(index.sessions[0].sessionId, SESSION_ID)
})

test('ensureWorkspace falls back to cwd when no workspace is registered', () => {
  const root = makeRoot()
  const { ctx } = fakeCtx(root, { workspaces: [] })
  const result = ensureWorkspace(ctx, SESSION)
  assert.equal(result.root, root)
  assert.equal(fs.existsSync(path.join(root, 'shared', 'code')), true)
})

test('guard allows category targets and rejects workspace-internal escapes', () => {
  const root = makeRoot()
  const outside = makeRoot()
  const { ctx } = fakeCtx(root)
  ensureWorkspace(ctx, SESSION)

  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'shared/docs/a.md', content: 'ok' }), undefined)
  assert.equal(guard(ctx, SESSION, 'edit', { file_path: path.join(root, 'sessions', 's-cab53244_工作区_整理', 'code', 'x.js'), old_string: 'a', new_string: 'b' }), undefined)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'evil.md', content: 'no' }) !== undefined, true)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'shared/evil.md', content: 'no' }) !== undefined, true)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'sessions/index.json', content: '{}' }) !== undefined, true)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'sessions/s-other/code/x.js', content: 'no' }) !== undefined, true)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'shared/docs/../evil.md', content: 'no' }) !== undefined, true)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: path.join(outside, 'x.txt'), content: 'ok' }), undefined)
  assert.equal(guard(ctx, SESSION, 'write', { file_path: 'evil.md', content: 'no' }).includes('不允许'), true)
})

test('apply_patch is rejected if any involved path is outside the allowed category folders', () => {
  const root = makeRoot()
  const { ctx } = fakeCtx(root)
  ensureWorkspace(ctx, SESSION)

  const allowedPatch = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+a',
    '*** Update File: sessions/s-cab53244_工作区_整理/code/x.js',
    '*** Move to: sessions/s-cab53244_工作区_整理/docs/x.js',
    '*** End Patch',
  ].join('\n')
  assert.equal(guard(ctx, SESSION, 'apply_patch', { input: allowedPatch }), undefined)

  const mixedPatch = [
    '*** Begin Patch',
    '*** Add File: shared/docs/a.md',
    '+a',
    '*** Add File: root-evil.md',
    '+no',
    '*** End Patch',
  ].join('\n')
  assert.notEqual(guard(ctx, SESSION, 'apply_patch', { input: mixedPatch }), undefined)
})

test('a symlink inside an allowed folder cannot escape the workspace', (t) => {
  const root = makeRoot()
  const outside = makeRoot()
  const { ctx } = fakeCtx(root)
  ensureWorkspace(ctx, SESSION)
  const link = path.join(root, 'shared', 'docs', 'escape')
  try {
    fs.symlinkSync(outside, link, 'dir')
  } catch {
    t.skip('symlink creation is not permitted in this environment')
    return
  }
  const target = path.join(link, 'x.txt')
  assert.notEqual(guard(ctx, SESSION, 'write', { file_path: target, content: 'no' }), undefined)
})

test('resolveRealPathLoose resolves the nearest existing ancestor for new files', () => {
  const root = makeRoot()
  const target = path.join(root, 'missing', 'deep', 'a.txt')
  const resolved = resolveRealPathLoose(target)
  assert.equal(isPathWithin(root, resolved), true)
  assert.equal(resolved.endsWith(path.join('missing', 'deep', 'a.txt')), true)
})

test('apply registers a guard, prompt section, and lifecycle handlers', async () => {
  const root = makeRoot()
  const base = fakeCtx(root).ctx
  let guardFn
  let section
  const handlers = {}
  const ctx = {
    ...base,
    effect: (fn) => fn(),
    tools: { guard: (fn) => { guardFn = fn; return () => {} } },
    systemPrompt: { section: (value) => { section = value; return () => {} } },
    on: (event, fn) => { handlers[event] = fn },
  }

  apply(ctx, {})
  assert.equal(typeof guardFn, 'function')
  assert.equal(section.name, 'workspace-keeper')
  assert.equal(typeof handlers['agent/created'], 'function')
  assert.equal(typeof handlers['agent/pre-step'], 'function')

  handlers['agent/created']({ agent: { session: SESSION } })
  assert.equal(fs.existsSync(path.join(root, 'shared', 'code')), true)

  const text = section.text({ session: SESSION })
  assert.equal(text.includes('sessions'), true)
  assert.equal(text.includes('shared'), true)

  const result = await handlers['agent/pre-step']({ agent: { session: SESSION } }, () => 'next-ok')
  assert.equal(result, 'next-ok')
  assert.notEqual(guardFn({ name: 'write', arguments: { file_path: 'root.md', content: 'x' }, agent: { session: SESSION } }), undefined)
  assert.equal(guardFn({ name: 'write', arguments: { file_path: 'shared/docs/a.md', content: 'x' }, agent: { session: SESSION } }), undefined)
})
