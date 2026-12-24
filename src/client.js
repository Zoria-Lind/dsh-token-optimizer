// 宿主 React + 通用设置 slot；无需构建或新增前端依赖。
window.__ModuleLoader__.load({
  id: '@zoria-lind/dsh-token-optimizer',
  factory: (require) => {
    let React
    try { React = require('react') } catch { /* 仍可使用 /token-status */ }

    // 设置面板文案字典（English / 中文）。面板跟随 DSH 的界面语言：
    // 宿主提供 locale 服务时注册命名空间字典，并通过 slot 注入的 t 取词；
    // 旧宿主没有该服务时退回中文文案，保持原有行为。
    const LOCALE_NS = 'token-optimizer.panel'
    const messages = {
      en: {
        title: 'Token Optimization & Compaction',
        activeController: 'Active controller: {mode}',
        modeLegacy: 'Legacy driver',
        modeLayered: 'Layered',
        modeOff: 'Plugin auto-compaction off',
        noLiveConfig: 'No live config yet; values below are defaults for reference and are not editable.',
        policyLabel: 'Automatic compaction policy',
        optionLegacy: 'Legacy (keep existing policy)',
        optionLayered: 'Layered (clean tool history first, then digest)',
        optionOff: 'Disable plugin auto-compaction',
        midLabel: 'Tool-history cleanup threshold',
        highLabel: 'Model digest threshold',
        advanced: 'Advanced thresholds',
        lowLabel: 'Watcher line (observe only, no compaction)',
        legacyLabel: 'Legacy driver threshold',
        layeredHint: 'Layered thresholds apply only under the layered policy; the legacy driver is also gated by minimum turns and token volume.',
        keepDefaultsHint: 'Keeps current defaults; does not auto-enable layered mode. Even with plugin auto-compaction off, the host keeps its own safety compaction.',
        lossyHint: 'Tool-history cleanup hides some past results; a model digest may lose detail — being able to look up the original does not make it lossless.',
        statusHint: 'For this session’s trigger reasons, attempts/successes, before/after estimates and failure causes, use /token-status.',
        saving: 'Saving…',
        saveSettings: 'Save compaction settings',
        footerWritable: 'The whole group is saved together; takes effect at the next check.',
        footerReadonly: 'Current config is read-only; cannot save.',
        footerNotReady: 'Settings service not ready; use /token-status for runtime state.',
        archiveTitle: 'Runtime raw archive',
        enableArchive: 'Enable raw archive',
        enableArchiveText: 'Save raw user input and model output (off by default)',
        saveDirectory: 'Save directory',
        archiveDirectoryLabel: 'Raw archive directory',
        archiveDirectoryPlaceholder: 'Enter an absolute directory path',
        archiveWriteHint: 'Raw user input is written to disk before it is released; model output is saved after generation and confirmed before later sends and digests. A write failure blocks the relevant requests — retry, change the directory, or explicitly turn archiving off to continue.',
        archiveSwitchHint: 'Switching directories does not move old files; the old directory stays as a lookup source. Inside a session use conversation_archive to search and page on demand; stream fragments lost before enabling cannot be backfilled.',
        archivePrevious: 'Previous archive directories: {directories}',
        archiveNone: 'none',
        archiveSeparator: '; ',
        saveArchive: 'Save archive settings',
        retryArchive: 'Retry archive',
        sliderAria: '{label} slider',
        notSavedThresholds: 'Not saved: requires 0 < watcher line ≤ cleanup line < digest line < 100%; the legacy-driver threshold must also be between 0% and 100%.',
        saved: 'Saved; the next compaction check uses the new config, while in-flight work keeps the old one.',
        saveRejected: 'Save failed: the host rejected it or did not finish writing.',
        saveUnconfirmed: 'Save result unconfirmed; check the active values and try again.',
        saveFailedWith: 'Save failed: {message}',
        archiveNotSaved: 'Not saved: archiving requires an absolute directory path.',
        archiveSaved: 'Archive settings saved; later inputs are checked against this config — see /token-status for write status.',
        archiveRetrySubmitted: 'Retry submitted; check /token-status for whether the write succeeded.',
        archiveUnconfirmed: 'Save result unconfirmed; check and try again.',
      },
      zh: {
        title: 'Token 优化与压缩',
        activeController: '当前控制器：{mode}',
        modeLegacy: '旧驱动',
        modeLayered: '分层',
        modeOff: '插件自动压缩关闭',
        noLiveConfig: '尚未取得当前配置；以下为默认参考值，不可编辑。',
        policyLabel: '自动压缩策略',
        optionLegacy: '旧驱动（保留现有策略）',
        optionLayered: '分层（先清理工具历史，再尝试摘要）',
        optionOff: '关闭插件自动压缩',
        midLabel: '工具历史清理阈值',
        highLabel: '模型摘要阈值',
        advanced: '高级阈值',
        lowLabel: '观测线（仅观测，不压缩）',
        legacyLabel: '旧驱动阈值',
        layeredHint: '分层阈值仅在分层策略下生效；旧驱动还受最少轮数与 token 量限制。',
        keepDefaultsHint: '保留当前默认值，不自动启用分层。关闭此处的自动压缩后，宿主仍保留自身的安全压缩。',
        lossyHint: '工具历史清理会遮蔽部分历史结果；模型摘要可能丢失细节，能够回查原文也不等于无损。',
        statusHint: '当前会话的触发原因、尝试/成功、前后估算量与异常原因：使用 /token-status。',
        saving: '保存中…',
        saveSettings: '保存压缩设置',
        footerWritable: '修改后整组保存；下一次检查生效。',
        footerReadonly: '当前配置只读，无法保存。',
        footerNotReady: '设置服务未就绪；可用 /token-status 查看运行状态。',
        archiveTitle: 'runtime 原文归档',
        enableArchive: '启用原文归档',
        enableArchiveText: '保存用户原文与模型输出（默认关闭）',
        saveDirectory: '保存目录',
        archiveDirectoryLabel: '原文归档目录',
        archiveDirectoryPlaceholder: '填写绝对目录路径',
        archiveWriteHint: '用户原文先写盘成功再放行；模型输出生成后保存，后续送模和摘要前确认。写盘失败会阻止相关请求，可重试、改目录，或明确关闭归档后继续。',
        archiveSwitchHint: '切换目录不搬迁旧文件；旧目录保留为回查来源。会话内使用 conversation_archive 按需搜索和分页读取；开启前丢失的流片段无法补录。',
        archivePrevious: '历史归档目录：{directories}',
        archiveNone: '无',
        archiveSeparator: '；',
        saveArchive: '保存归档设置',
        retryArchive: '重试归档',
        sliderAria: '{label}滑块',
        notSavedThresholds: '未保存：须满足 0 < 观测线 ≤ 清理线 < 摘要线 < 100%；旧驱动阈值也须在 0% 与 100% 之间。',
        saved: '已保存；下一次压缩检查采用新配置，正在执行的操作沿用原配置。',
        saveRejected: '保存失败：宿主拒绝或未完成写入。',
        saveUnconfirmed: '保存结果未确认，请核对生效值后重试。',
        saveFailedWith: '保存失败：{message}',
        archiveNotSaved: '未保存：启用归档必须填写绝对目录路径。',
        archiveSaved: '已保存归档设置；后续输入按此配置检查，写盘状态请查看 /token-status。',
        archiveRetrySubmitted: '已提交重试；写盘是否成功请查看 /token-status。',
        archiveUnconfirmed: '保存结果未确认，请核对后重试。',
      },
    }

    // 用与 DSH locale 服务相同的 {name} 占位符规则渲染模板。
    function interpolate(template, params) {
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    function dictionaryFor(localeId) {
      return String(localeId ?? '').toLowerCase().split('-')[0] === 'zh' ? messages.zh : messages.en
    }

    function activeLocaleId(locale) {
      // 没有语言服务（旧宿主）时保持原来的中文界面。
      if (!locale) return 'zh'
      try {
        const snapshot = typeof locale.getSnapshot === 'function' ? locale.getSnapshot()
          : typeof locale.getLocale === 'function' ? locale.getLocale() : null
        return snapshot && typeof snapshot.active === 'string' ? snapshot.active : 'en'
      } catch { return 'en' }
    }

    // 宿主未注入 t（没有 locale 服务的旧宿主）时的本地回退翻译。
    function localTranslate(locale) {
      const dictionary = dictionaryFor(activeLocaleId(locale))
      return (key, params) => interpolate(
        Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : (messages.en[key] ?? key),
        params,
      )
    }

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
      // DSH 的语言服务是可选的：存在时注册字典并声明 slot 的 locale 命名空间，
      // 由渲染器把跟随界面语言的 t 注入面板；缺失时面板保持中文。
      let locale = null
      try { locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined } catch { locale = null }
      const disposers = []
      let localeSeat = false
      if (locale && typeof locale.register === 'function') {
        try {
          const dispose = locale.register(LOCALE_NS, { zh: messages.zh, en: messages.en })
          if (typeof dispose === 'function') disposers.push(dispose)
          localeSeat = typeof locale.bind === 'function'
        } catch { localeSeat = false }
      }
      const el = React.createElement
      function Settings(props) {
        const t = typeof props?.t === 'function' ? props.t : localTranslate(locale)
        const snapshot = React.useSyncExternalStore(
          (listener) => form?.subscribe(listener) ?? (() => {}),
          () => form?.getSnapshot() ?? null,
          () => form?.getSnapshot() ?? null,
        )
        const live = snapshot?.value ? values(snapshot.value) : defaults
        const archiveLive = snapshot?.value?.archive ?? { enabled: false, directory: '', previousDirectories: [], retryGeneration: 0 }
        const archiveKey = JSON.stringify(archiveLive)
        const [archiveDraft, setArchiveDraft] = React.useState(archiveLive)
        const [archiveMessage, setArchiveMessage] = React.useState(null)
        React.useEffect(() => { setArchiveDraft(archiveLive) }, [archiveKey])
        const key = JSON.stringify(live)
        const [draft, setDraft] = React.useState(live)
        const [message, setMessage] = React.useState(null)
        const [saving, setSaving] = React.useState(false)
        React.useEffect(() => { setDraft(live) }, [key])
        const ready = snapshot?.status === 'ready' && !!snapshot.value
        const writable = ready && snapshot.writable === true && !saving
        const change = (field, value) => { setDraft((d) => ({ ...d, [field]: value })); setMessage(null) }
        const save = async () => {
          if (!writable || !form?.mutate) return
          const fields = ['low', 'mid', 'high', 'legacy']
          const raw = fields.map((field) => String(draft[field]).trim())
          const [low, mid, high, legacy] = raw.map(Number)
          if (raw.some((v) => v === '') || ![low, mid, high, legacy].every(Number.isFinite)
            || !(0 < low && low <= mid && mid < high && high < 100)
            || !(0 < legacy && legacy < 100)) {
            setMessage({ key: 'notSavedThresholds' })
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
            setMessage({ key: result === true ? 'saved'
              : result === false ? 'saveRejected' : 'saveUnconfirmed' })
          } catch (err) { setMessage({ key: 'saveFailedWith', params: { message: String(err?.message ?? err) } }) }
          finally { setSaving(false) }
        }
        const saveArchive = async (retry = false) => {
          if (!writable || !form?.mutate) return
          const directory = archiveDraft.directory.trim()
          if (!retry && archiveDraft.enabled && !(/^[A-Za-z]:[\\/]/.test(directory) || directory.startsWith('\\\\') || directory.startsWith('/'))) {
            setArchiveMessage({ key: 'archiveNotSaved' }); return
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
            setArchiveMessage({ key: result === true
              ? (retry ? 'archiveRetrySubmitted' : 'archiveSaved')
              : result === false ? 'saveRejected' : 'archiveUnconfirmed' })
          } catch (err) { setArchiveMessage({ key: 'saveFailedWith', params: { message: String(err?.message ?? err) } }) }
          finally { setSaving(false) }
        }
        function threshold(field, label) {
          return el('label', { style: style.row },
            el('span', null, label),
            el('input', { type: 'range', min: 0.1, max: 99.9, step: 0.1, value: draft[field], disabled: !writable, 'aria-label': t('sliderAria', { label }), onChange: (e) => change(field, e.target.value) }),
            el('input', { type: 'number', min: 0.1, max: 99.9, step: 0.1, value: draft[field], disabled: !writable, style: style.input, 'aria-label': label, onChange: (e) => change(field, e.target.value) }),
            el('span', null, '%'))
        }
        const translateMessage = (m) => (m ? t(m.key, m.params) : '')
        return el('section', { style: style.wrap },
          el('div', { style: { fontWeight: 600 } }, t('title')),
          el('div', { style: style.hint }, ready
            ? t('activeController', { mode: t(({ legacy: 'modeLegacy', layered: 'modeLayered', off: 'modeOff' })[live.mode]) })
            : t('noLiveConfig')),
          el('label', { style: style.row }, t('policyLabel'),
            el('select', { value: draft.mode, disabled: !writable, 'aria-label': t('policyLabel'), onChange: (e) => change('mode', e.target.value) },
              el('option', { value: 'legacy' }, t('optionLegacy')),
              el('option', { value: 'layered' }, t('optionLayered')),
              el('option', { value: 'off' }, t('optionOff')))),
          threshold('mid', t('midLabel')),
          threshold('high', t('highLabel')),
          el('details', null, el('summary', null, t('advanced')),
            threshold('low', t('lowLabel')),
            threshold('legacy', t('legacyLabel'))),
          el('div', { style: style.hint }, t('layeredHint')),
          el('div', { style: style.hint }, t('keepDefaultsHint')),
          el('div', { style: style.hint }, t('lossyHint')),
          el('div', { style: style.hint }, t('statusHint')),
          el('button', { disabled: !writable, onClick: save }, saving ? t('saving') : t('saveSettings')),
          el('div', { role: 'status', style: style.hint }, message ? translateMessage(message) : (ready ? snapshot.writable ? t('footerWritable') : t('footerReadonly') : t('footerNotReady'))),
          el('div', { style: { fontWeight: 600, marginTop: '18px' } }, t('archiveTitle')),
          el('label', { style: style.row },
            el('input', { type: 'checkbox', checked: !!archiveDraft.enabled, disabled: !writable, 'aria-label': t('enableArchive'), onChange: e => setArchiveDraft(d => ({ ...d, enabled: e.target.checked })) }), t('enableArchiveText')),
          el('label', { style: style.row }, t('saveDirectory'),
            el('input', { type: 'text', value: archiveDraft.directory, disabled: !writable, style: { ...style.input, width: 'min(100%, 460px)' }, 'aria-label': t('archiveDirectoryLabel'), placeholder: t('archiveDirectoryPlaceholder'), onChange: e => setArchiveDraft(d => ({ ...d, directory: e.target.value })) })),
          el('div', { style: style.hint }, t('archiveWriteHint')),
          el('div', { style: style.hint }, t('archiveSwitchHint')),
          el('div', { style: style.hint }, t('archivePrevious', { directories: (archiveLive.previousDirectories ?? []).join(t('archiveSeparator')) || t('archiveNone') })),
          el('button', { disabled: !writable, onClick: () => saveArchive(false) }, t('saveArchive')),
          el('button', { disabled: !writable || !archiveLive.enabled, onClick: () => saveArchive(true) }, t('retryArchive')),
          el('div', { role: 'status', style: style.hint }, translateMessage(archiveMessage)))
      }
      // 先挂载可读行，再订阅命名空间；未 served 时也能显示明确的不可编辑状态。
      const register = () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'token-optimizer.compression',
        order: 710,
        ...(localeSeat ? { locale: LOCALE_NS } : {}),
      }, Settings)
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
