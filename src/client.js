// 宿主 React + 通用设置 slot；无需构建或新增前端依赖。
window.__ModuleLoader__.load({
  id: '@zoria-lind/dsh-token-optimizer',
  factory: (require) => {
    let React
    try { React = require('react') } catch { /* 仍可使用 /token-status */ }
    const defaults = { mode: 'legacy', low: '40', mid: '50', high: '65', legacy: '45' }
    const style = {
      wrap: { padding: '12px 0', lineHeight: 1.65 },
      row: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '8px' },
      hint: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' },
      input: { width: '76px', padding: '3px 6px', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '5px' },
    }
    function values(value) {
      const c = value?.compactionDriver ?? {}
      const l = value?.layeredCompact ?? {}
      return {
        mode: l.enabled === true ? 'layered' : c.enabled === false ? 'off' : 'legacy',
        low: String((l.lowRatio ?? 0.4) * 100),
        mid: String((l.midRatio ?? 0.5) * 100),
        high: String((l.highRatio ?? 0.65) * 100),
        legacy: String((c.pressureRatio ?? 0.45) * 100),
      }
    }
    function apply(ctx) {
      if (!React || !ctx?.slots?.register) return
      let form
      try { form = ctx.configForms?.get?.('token-optimizer') } catch { /* 显示不可编辑提示 */ }
      const el = React.createElement
      function Settings() {
        const snapshot = React.useSyncExternalStore(
          (listener) => form?.subscribe(listener) ?? (() => {}),
          () => form?.getSnapshot() ?? null,
          () => form?.getSnapshot() ?? null,
        )
        const live = snapshot?.value ? values(snapshot.value) : defaults
        const archiveLive = snapshot?.value?.archive ?? { enabled: false, directory: '', previousDirectories: [], retryGeneration: 0 }
        const archiveKey = JSON.stringify(archiveLive)
        const [archiveDraft, setArchiveDraft] = React.useState(archiveLive)
        const [archiveMessage, setArchiveMessage] = React.useState('')
        React.useEffect(() => { setArchiveDraft(archiveLive) }, [archiveKey])
        const key = JSON.stringify(live)
        const [draft, setDraft] = React.useState(live)
        const [message, setMessage] = React.useState('')
        const [saving, setSaving] = React.useState(false)
        React.useEffect(() => { setDraft(live) }, [key])
        const ready = snapshot?.status === 'ready' && !!snapshot.value
        const writable = ready && snapshot.writable === true && !saving
        const change = (field, value) => { setDraft((d) => ({ ...d, [field]: value })); setMessage('') }
        const save = async () => {
          if (!writable || !form?.mutate) return
          const fields = ['low', 'mid', 'high', 'legacy']
          const raw = fields.map((field) => String(draft[field]).trim())
          const [low, mid, high, legacy] = raw.map(Number)
          if (raw.some((v) => v === '') || ![low, mid, high, legacy].every(Number.isFinite)
            || !(0 < low && low <= mid && mid < high && high < 100)
            || !(0 < legacy && legacy < 100)) {
            setMessage('Not saved: requires 0 < watcher line ≤ cleanup line < digest line < 100%; the legacy-driver threshold must also be between 0% and 100%.')
            return
          }
          setSaving(true)
          try {
            const result = await form.mutate([
              { op: 'set', path: ['layeredCompact', 'enabled'], value: draft.mode === 'layered' },
              { op: 'set', path: ['compactionDriver', 'enabled'], value: draft.mode === 'legacy' },
              { op: 'set', path: ['layeredCompact', 'lowRatio'], value: low / 100 },
              { op: 'set', path: ['layeredCompact', 'midRatio'], value: mid / 100 },
              { op: 'set', path: ['layeredCompact', 'highRatio'], value: high / 100 },
              { op: 'set', path: ['compactionDriver', 'pressureRatio'], value: legacy / 100 },
            ])
            setMessage(result === true ? 'Saved; the next compaction check uses the new config, while in-flight work keeps the old one.'
              : result === false ? 'Save failed: the host rejected it or did not finish writing.' : 'Save result unconfirmed; check the active values and try again.')
          } catch (err) { setMessage('Save failed: ' + (err?.message ?? err)) }
          finally { setSaving(false) }
        }
        const saveArchive = async (retry = false) => {
          if (!writable || !form?.mutate) return
          const directory = archiveDraft.directory.trim()
          if (!retry && archiveDraft.enabled && !(/^[A-Za-z]:[\\/]/.test(directory) || directory.startsWith('\\\\') || directory.startsWith('/'))) {
            setArchiveMessage('Not saved: archiving requires an absolute directory path.'); return
          }
          setSaving(true)
          try {
            const old = archiveLive.directory
            const history = [...new Set([...(archiveLive.previousDirectories ?? []), ...(old && old !== directory ? [old] : [])])]
            const ops = retry
              ? [{ op: 'set', path: ['archive', 'retryGeneration'], value: (archiveLive.retryGeneration ?? 0) + 1 }]
              : [
                { op: 'set', path: ['archive', 'enabled'], value: !!archiveDraft.enabled },
                { op: 'set', path: ['archive', 'directory'], value: directory },
                { op: 'set', path: ['archive', 'previousDirectories'], value: history },
                { op: 'set', path: ['archive', 'retryGeneration'], value: archiveLive.retryGeneration ?? 0 },
              ]
            const result = await form.mutate(ops)
            setArchiveMessage(result === true
              ? retry ? 'Retry submitted; check /token-status for whether the write succeeded.' : 'Archive settings saved; later inputs are checked against this config — see /token-status for write status.'
              : result === false ? 'Save failed: the host rejected it or did not finish writing.' : 'Save result unconfirmed; check and try again.')
          } catch (err) { setArchiveMessage('Save failed: ' + (err?.message ?? err)) }
          finally { setSaving(false) }
        }
        function threshold(field, label) {
          return el('label', { style: style.row },
            el('span', null, label),
            el('input', { type: 'range', min: 0.1, max: 99.9, step: 0.1, value: draft[field], disabled: !writable, 'aria-label': label + ' slider', onChange: (e) => change(field, e.target.value) }),
            el('input', { type: 'number', min: 0.1, max: 99.9, step: 0.1, value: draft[field], disabled: !writable, style: style.input, 'aria-label': label, onChange: (e) => change(field, e.target.value) }),
            el('span', null, '%'))
        }
        return el('section', { style: style.wrap },
          el('div', { style: { fontWeight: 600 } }, 'Token Optimization & Compaction'),
          el('div', { style: style.hint }, ready
            ? 'Active controller: ' + ({ legacy: 'Legacy driver', layered: 'Layered', off: 'Plugin auto-compaction off' }[live.mode])
            : 'No live config yet; values below are defaults for reference and are not editable.'),
          el('label', { style: style.row }, 'Automatic compaction policy',
            el('select', { value: draft.mode, disabled: !writable, 'aria-label': 'Automatic compaction policy', onChange: (e) => change('mode', e.target.value) },
              el('option', { value: 'legacy' }, 'Legacy (keep existing policy)'),
              el('option', { value: 'layered' }, 'Layered (clean tool history first, then digest)'),
              el('option', { value: 'off' }, 'Disable plugin auto-compaction'))),
          threshold('mid', 'Tool-history cleanup threshold'),
          threshold('high', 'Model digest threshold'),
          el('details', null, el('summary', null, 'Advanced thresholds'),
            threshold('low', 'Watcher line (observe only, no compaction)'),
            threshold('legacy', 'Legacy driver threshold')),
          el('div', { style: style.hint }, 'Layered thresholds apply only under the layered policy; the legacy driver is also gated by minimum turns and token volume.'),
          el('div', { style: style.hint }, 'Keeps current defaults; does not auto-enable layered mode. Even with plugin auto-compaction off, the host keeps its own safety compaction.'),
          el('div', { style: style.hint }, 'Tool-history cleanup hides some past results; a model digest may lose detail — being able to look up the original does not make it lossless.'),
          el('div', { style: style.hint }, 'For this session’s trigger reasons, attempts/successes, before/after estimates and failure causes, use /token-status.'),
          el('button', { disabled: !writable, onClick: save }, saving ? 'Saving…' : 'Save compaction settings'),
          el('div', { role: 'status', style: style.hint }, message || (ready ? snapshot.writable ? 'The whole group is saved together; takes effect at the next check.' : 'Current config is read-only; cannot save.' : 'Settings service not ready; use /token-status for runtime state.')),
          el('div', { style: { fontWeight: 600, marginTop: '18px' } }, 'Runtime raw archive'),
          el('label', { style: style.row },
            el('input', { type: 'checkbox', checked: !!archiveDraft.enabled, disabled: !writable, 'aria-label': 'Enable raw archive', onChange: e => setArchiveDraft(d => ({ ...d, enabled: e.target.checked })) }), 'Save raw user input and model output (off by default)'),
          el('label', { style: style.row }, 'Save directory',
            el('input', { type: 'text', value: archiveDraft.directory, disabled: !writable, style: { ...style.input, width: 'min(100%, 460px)' }, 'aria-label': 'Raw archive directory', placeholder: 'Enter an absolute directory path', onChange: e => setArchiveDraft(d => ({ ...d, directory: e.target.value })) })),
          el('div', { style: style.hint }, 'Raw user input is written to disk before it is released; model output is saved after generation and confirmed before later sends and digests. A write failure blocks the relevant requests — retry, change the directory, or explicitly turn archiving off to continue.'),
          el('div', { style: style.hint }, 'Switching directories does not move old files; the old directory stays as a lookup source. Inside a session use conversation_archive to search and page on demand; stream fragments lost before enabling cannot be backfilled.'),
          el('div', { style: style.hint }, 'Previous archive directories: ' + ((archiveLive.previousDirectories ?? []).join('; ') || 'none')),
          el('button', { disabled: !writable, onClick: () => saveArchive(false) }, 'Save archive settings'),
          el('button', { disabled: !writable || !archiveLive.enabled, onClick: () => saveArchive(true) }, 'Retry archive'),
          el('div', { role: 'status', style: style.hint }, archiveMessage))
      }
      const disposers = []
      // 先挂载可读行，再订阅命名空间；未 served 时也能显示明确的不可编辑状态。
      const register = () => ctx.slots.register({ name: 'settings.general.item', id: 'token-optimizer.compression', order: 710 }, Settings)
      if (typeof ctx.slots.inject === 'function') disposers.push(ctx.slots.inject('settings.general.item', register))
      else disposers.push(register())
      try {
        if (ctx.configForms?.whileServed) disposers.push(ctx.configForms.whileServed(['token-optimizer'], () => () => {}))
      } catch { /* 行仍可读，保存按钮保持禁用 */ }
      let disposed = false
      const cleanup = () => {
        if (disposed) return
        disposed = true
        for (const dispose of disposers) if (typeof dispose === 'function') dispose()
      }
      if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
      return cleanup
    }
    return { inject: ['slots', 'configForms'], apply }
  },
})
