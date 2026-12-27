(function () {
  var loader = window.__ModuleLoader__
  if (!loader || typeof loader.load !== 'function') return

  loader.load({
    id: 'dsh-workspace-keeper',
    factory: function (require) {
      var module = { exports: {} }
      var React = require('react')
      var h = React.createElement
      var PKG = 'dsh-workspace-keeper'
      var SLOT = 'plugins.bundle.config'
      var workspaceService = null
      var configForm = null

      function asArray(value) {
        return Array.isArray(value) ? value : []
      }

      function rootsOf(workspace, environments) {
        var env = asArray(environments).find(function (item) {
          return item && item.environmentId === workspace.defaultEnvironmentId
        })
        if (env) {
          var dirs = asArray(env.resources).filter(function (resource) {
            return resource && resource.kind === 'dir' && typeof resource.path === 'string'
          }).map(function (resource) { return resource.path })
          if (dirs.length) return dirs
        }
        return typeof workspace.path === 'string' && workspace.path ? [workspace.path] : []
      }

      function useStoreSnapshot(service, kind) {
        var read = React.useCallback(function () {
          try {
            return service && service[kind] && typeof service[kind].getSnapshot === 'function'
              ? service[kind].getSnapshot()
              : undefined
          } catch (_) {
            return undefined
          }
        }, [service, kind])
        var subscribe = React.useCallback(function (listener) {
          try {
            if (service && service[kind] && typeof service[kind].subscribe === 'function') {
              return service[kind].subscribe(listener)
            }
          } catch (_) {
            // The plugin manager still renders a readable empty state.
          }
          return function () {}
        }, [service, kind])
        return React.useSyncExternalStore(subscribe, read, read)
      }

      function useFormSnapshot(form) {
        var read = React.useCallback(function () {
          if (!form) return null
          if (typeof form.getSnapshot === 'function') return form.getSnapshot()
          return form.state || null
        }, [form])
        var subscribe = React.useCallback(function (listener) {
          if (form && typeof form.subscribe === 'function') return form.subscribe(listener)
          return function () {}
        }, [form])
        return React.useSyncExternalStore(subscribe, read, read)
      }

      function SettingsPage(props) {
        var form = (props && props.form) || configForm
        var view = props && props.view
        var formState = useFormSnapshot(form)
        var value = formState ? formState.value : null
        var revision = formState ? formState.revision : undefined
        var status = formState ? formState.status : 'loading'
        var ready = Boolean(status === 'ready' && value && typeof value === 'object')
        var listSnapshot = useStoreSnapshot(workspaceService, 'list')
        var environmentSnapshot = useStoreSnapshot(workspaceService, 'environments')
        var items = asArray(listSnapshot && listSnapshot.items)
        var environments = asArray(environmentSnapshot)

        var selectedState = React.useState([])
        var selected = selectedState[0]
        var setSelected = selectedState[1]
        var rootsState = React.useState('')
        var rootsText = rootsState[0]
        var setRootsText = rootsState[1]
        var messageState = React.useState('')
        var message = messageState[0]
        var setMessage = messageState[1]
        var busyState = React.useState(false)
        var busy = busyState[0]
        var setBusy = busyState[1]

        React.useEffect(function () {
          if (!ready) return
          setSelected(asArray(value.whitelistWorkspaces).map(String))
          setRootsText(asArray(value.whitelistRoots).join('\n'))
          setMessage('')
        }, [ready, revision])

        function toggleWorkspace(id) {
          setSelected(function (current) {
            if (current.indexOf(id) >= 0) return current.filter(function (item) { return item !== id })
            return current.concat([id])
          })
          setMessage('')
        }

        function save() {
          if (!form || typeof form.mutate !== 'function' || busy) return
          var roots = rootsText.split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean)
          var relative = roots.filter(function (root) {
            return !/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(root)
          })
          if (relative.length) {
            setMessage('根目录必须是绝对路径：' + relative[0])
            return
          }
          setBusy(true)
          setMessage('')
          Promise.resolve(form.mutate([
            { op: 'set', path: ['whitelistWorkspaces'], value: selected },
            { op: 'set', path: ['whitelistRoots'], value: roots },
          ], formState ? formState.revision : undefined)).then(function (accepted) {
            setMessage(accepted === false ? '保存失败：宿主拒绝了修改。' : '已保存。白名单立即生效。')
          }).catch(function (error) {
            setMessage('保存失败：' + (error && error.message ? error.message : String(error)))
          }).finally(function () {
            setBusy(false)
          })
        }

        var rootsList = rootsText.split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean)

        if (view === 'summary') {
          return h('span', { style: { fontSize: '12px', opacity: 0.75 } },
            '白名单：' + selected.length + ' 个工作区，' + rootsList.length + ' 个根目录')
        }

        var card = {
          display: 'grid',
          gap: '10px',
          padding: '4px 0 8px',
          fontSize: '13px',
          lineHeight: 1.5,
        }
        var heading = { margin: 0, fontSize: '14px', fontWeight: 600 }
        var hint = { margin: 0, fontSize: '12px', opacity: 0.75 }
        var list = { display: 'grid', gap: '6px' }
        var row = {
          display: 'flex',
          alignItems: 'flex-start',
          gap: '8px',
          padding: '8px 10px',
          border: '1px solid rgba(127, 127, 127, 0.28)',
          borderRadius: '8px',
        }
        var dirStyle = { fontSize: '11px', opacity: 0.7, wordBreak: 'break-all' }
        var textarea = {
          width: '100%',
          boxSizing: 'border-box',
          minHeight: '76px',
          resize: 'vertical',
          padding: '8px 10px',
          border: '1px solid rgba(127, 127, 127, 0.35)',
          borderRadius: '8px',
          background: 'transparent',
          color: 'inherit',
          font: 'inherit',
          fontSize: '12px',
        }
        var button = {
          justifySelf: 'start',
          padding: '6px 16px',
          border: 'none',
          borderRadius: '8px',
          background: '#4f7cff',
          color: '#fff',
          font: 'inherit',
          cursor: busy || !ready || !formState || !formState.writable ? 'default' : 'pointer',
          opacity: busy || !ready || !formState || !formState.writable ? 0.55 : 1,
        }

        var workspaceRows = items.length
          ? items.map(function (workspace) {
            var id = String(workspace.workspaceId)
            var dirs = rootsOf(workspace, environments)
            var checked = selected.indexOf(id) >= 0
            return h('label', { key: id, style: row },
              h('input', {
                type: 'checkbox',
                checked: checked,
                disabled: !ready || busy,
                onChange: function () { toggleWorkspace(id) },
                style: { marginTop: '2px' },
              }),
              h('span', { style: { display: 'grid', gap: '2px', minWidth: 0 } },
                h('span', { style: { fontWeight: 600 } }, workspace.title || id),
                h('span', { style: dirStyle }, dirs.length ? dirs.join('  ·  ') : '（没有目录资源）'),
                h('span', { style: dirStyle }, 'ID: ' + id)))
          })
          : h('span', { style: hint }, '还没有已注册的工作区。')

        return h('div', { style: card },
          h('div', { style: { display: 'grid', gap: '2px' } },
            h('h3', { style: heading }, '白名单'),
            h('p', { style: hint }, '白名单中的工作区或根目录会被完全跳过：不显示提示词、不创建目录、不拦截写入。其他已注册工作区的每个根目录独立管理。')),
          h('div', { style: list }, workspaceRows),
          h('div', { style: { display: 'grid', gap: '4px' } },
            h('span', { style: { fontWeight: 600 } }, '按根目录路径跳过'),
            h('textarea', {
              style: textarea,
              spellCheck: false,
              value: rootsText,
              disabled: !ready || busy,
              placeholder: '每行一个绝对路径，例如 C:\\work\\scratch',
              onChange: function (event) { setRootsText(event.target.value); setMessage('') },
            }),
            h('span', { style: hint }, '填写根目录的绝对路径。该根目录下的全部文件都不受限制。')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            h('button', {
              type: 'button',
              style: button,
              disabled: !ready || busy || !formState || !formState.writable || !form || typeof form.mutate !== 'function',
              onClick: save,
            }, busy ? '保存中…' : '保存'),
            message ? h('span', { style: { fontSize: '12px' } }, message) : null),
          !ready ? h('span', { style: hint },
            !form ? '设置服务未就绪，请重启 DSH 后再试。'
              : status === 'unavailable' ? '当前设置不可用，请确认插件已启用并重启 DSH。'
                : '正在等待设置加载…') : null,
          ready && formState && !formState.writable ? h('span', { style: hint }, '当前设置是只读的，无法保存。') : null)
      }

      function apply(ctx) {
        workspaceService = ctx.workspaces || null
        configForm = ctx.configForms ? ctx.configForms.get(PKG) : null
        ctx.effect(function () {
          return ctx.slots.inject(SLOT, function () {
            return ctx.slots.register({ name: SLOT, key: PKG }, SettingsPage)
          })
        })
      }

      module.exports = {
        name: PKG,
        inject: ['slots', 'workspaces', 'configForms'],
        apply: apply,
      }
      return module.exports
    },
  })
})()
