import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

test('settings page renders editable controls once the config form is ready', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let registered
  let formSubscribed = 0
  const form = {
    getSnapshot: () => ({
      status: 'ready',
      value: { whitelistWorkspaces: [], whitelistRoots: [] },
      revision: 1,
      writable: true,
    }),
    subscribe: () => { formSubscribed += 1; return () => {} },
    mutate: async () => true,
  }
  const ctx = {
    workspaces: {
      list: { getSnapshot: () => ({ items: [{ workspaceId: 'w1', title: '测试工作区', defaultEnvironmentId: 'env1' }] }), subscribe: () => () => {} },
      environments: { getSnapshot: () => [{ environmentId: 'env1', resources: [{ kind: 'dir', path: 'C:/work' }] }], subscribe: () => () => {} },
    },
    configForms: { get: (id) => { assert.equal(id, 'dsh-workspace-keeper'); return form } },
    effect: (fn) => fn(),
    slots: {
      inject: (_slot, fn) => fn(),
      register: (_meta, component) => { registered = component; return () => {} },
    },
  }

  let states = []
  let cursor = 0
  let effects = []
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat() } },
    useState(initial) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
    },
    useEffect(fn) { effects.push(fn) },
    useCallback(fn) { return fn },
    useSyncExternalStore(subscribe, getSnapshot) { subscribe(() => {}); return getSnapshot() },
  }

  let entry
  const loader = { load(value) { entry = value.factory((name) => { assert.equal(name, 'react'); return React }) } }
  new Function('window', source)({ __ModuleLoader__: loader })
  assert.ok(entry.inject.includes('configForms'))
  entry.apply(ctx)
  assert.equal(typeof registered, 'function')

  function render() {
    cursor = 0
    effects = []
    const tree = registered({ view: 'page' })
    for (const fn of effects) fn()
    return tree
  }
  render()
  const tree = render()

  const texts = []
  const buttons = []
  const checkboxes = []
  const textareas = []
  function walk(node) {
    if (node == null) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node !== 'object') { texts.push(String(node)); return }
    if (node.type === 'button') buttons.push(node)
    if (node.type === 'input' && node.props.type === 'checkbox') checkboxes.push(node)
    if (node.type === 'textarea') textareas.push(node)
    if (node.children) node.children.forEach(walk)
    if (node.props && node.props.children) walk(node.props.children)
  }
  walk(tree)

  const text = texts.join('')
  assert.match(text, /白名单/)
  assert.doesNotMatch(text, /正在等待设置加载/)
  assert.equal(checkboxes.length, 1)
  assert.equal(checkboxes[0].props.disabled, false)
  assert.equal(textareas.length, 1)
  assert.equal(textareas[0].props.disabled, false)
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].props.disabled, false)
  assert.ok(formSubscribed >= 1)
})
