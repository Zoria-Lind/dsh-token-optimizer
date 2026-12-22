// 原文归档只使用公开 runtime 接口；不替换 Session.append 或宿主持久化。
import * as fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { createHash, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { resolveArchiveConfig } from '../config.js'
import { resolveDefineTool } from './toolTrim.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const copy = value => JSON.parse(JSON.stringify(value))
const textOf = record => {
  const message = record.message ?? record.data?.message ?? record.data
  if (typeof message?.content === 'string') return message.content
  if (Array.isArray(message?.content)) return message.content.filter(b => b.type === 'text').map(b => b.text).join('\n')
  return JSON.stringify(record.frame ?? record.data ?? message ?? '')
}
const roleOf = r => r.kind === 'input' ? 'user-original' : r.eventType ?? r.kind
const abort = signal => { if (signal?.aborted) throw signal.reason ?? new Error('Archive wait cancelled') }
const waitTick = signal => new Promise((done, reject) => {
  const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); done() }
  const stop = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(signal.reason ?? new Error('Archive wait cancelled')) }
  const timer = setTimeout(finish, 100)
  signal?.addEventListener('abort', stop, { once: true })
  if (signal?.aborted) stop()
})

export function createArchiveModule(ctx, config, deps = {}) {
  const io = deps.fs ?? fs
  const boot = randomUUID()
  const states = new Map(), agents = new Map(), listeners = [], disposers = []
  // [audit-fix A4] 不设容量上限：index/seen 只是磁盘 JSONL 的内存镜像，截断它们会让
  // 「文件里还在的记录用原 key 查不到」。生命周期收口改由 session/disposed 释放引用（s.session = null），
  // 不用丢索引换内存。只有等待表累积过快时的一次性告警位保留。
  const MAX_WAITING_WARN = 512
  let waitingWarned = false
  const defineTool = deps.defineTool ?? resolveDefineTool()
  let closed = false
  let sessionStore = null
  const read = () => resolveArchiveConfig(typeof config === 'function' ? config() : config)
  function state(session) {
    let s = states.get(session.id)
    if (!s) {
      s = { sid: session.id, session, orphan: false, scan: 0, pending: new Map(), seen: new Set(), index: [], roots: new Set(),
        initialized: new Set(), serial: Promise.resolve(), error: null, failedKey: null, retry: 0,
        durable: -1, file: null, bytes: 0, tools: new Set(), coverage: 'Stream fragments from before enabling cannot be backfilled; history is only backfilled from events the host still keeps.' }
      states.set(session.id, s)
    }
    s.session = session
    return s
  }
  const keyOf = (s, cfg) => JSON.stringify([resolve(cfg.directory), cfg.retryGeneration, s.retry])
  function add(s, record) {
    if (!s.seen.has(record.key) && !s.pending.has(record.key)) {
      s.pending.set(record.key, { v: 1, sessionId: s.session.id, time: new Date().toISOString(), ...copy(record) })
    }
  }
  function input(s, message, origin, seq) {
    if (message?.source?.kind === 'runtime-context') return
    add(s, { kind: 'input', key: 'input:' + hash(JSON.stringify(message)), message, origin, ...(seq === undefined ? {} : { seq }) })
  }
  function collect(s) {
    if (typeof s.session.snapshotEvents !== 'function') throw new Error('Host lacks snapshotEvents; archiving cannot release the request')
    for (const e of s.session.snapshotEvents(s.scan)) {
      if (e.type === 'agent/inbox/spliced') for (const m of e.data.inserted ?? []) input(s, m, 'inbox', e.seq)
      if (e.type === 'user/message' || e.type === 'assistant/message' || e.type === 'assistant/attempt') {
        add(s, { kind: 'event', key: 'event:' + e.seq, eventType: e.type, seq: e.seq, time: e.time, data: e.data })
      }
      s.scan = Math.max(s.scan, e.seq + 1)
    }
  }
  function metadata(record, file, offset, bytes) {
    return { key: record.key, file, offset, bytes, seq: record.seq, role: roleOf(record), time: record.time,
      excerpt: textOf(record).slice(0, 180) }
  }
  const prefix = s => hash(String(s.sid ?? s.session.id)).slice(0, 32) + '-'
  // [audit-fix A10] 已关闭会话保留 sid，孤儿状态仍能算出段文件名。
  async function loadRoot(s, root) {
    if (s.initialized.has(root)) return
    let names
    try { names = await io.readdir(root) } catch (e) { if (e.code === 'ENOENT') { s.initialized.add(root); return } throw e }
    const loaded = []
    for (const name of names.filter(n => n.startsWith(prefix(s)) && n.endsWith('.jsonl')).sort()) {
      const file = join(root, name)
      // 仅修复崩溃留下的未结束尾行；完整但损坏的 JSON 报错，不覆盖历史。
      const handle = await io.open(file, 'r+')
      try {
        const size = (await handle.stat()).size
        if (size) {
          const tail = Buffer.alloc(1); await handle.read(tail, 0, 1, size - 1)
          if (tail[0] !== 10) {
            const owner = Number(name.slice(prefix(s).length).split('-')[0])
            let active = true
            if (Number.isSafeInteger(owner) && owner > 0 && owner !== process.pid) {
              try { process.kill(owner, 0) } catch (e) { if (e.code === 'ESRCH') active = false }
            } else if (file === s.file) active = false
            if (active) throw Object.assign(new Error('Archive tail line is incomplete; refusing to rewrite a segment that may still be in use'), { code: 'EBUSY' })
            let position = size, end = 0
            while (position > 0) {
              const count = Math.min(65536, position); position -= count
              const part = Buffer.alloc(count); await handle.read(part, 0, count, position)
              const newline = part.lastIndexOf(10)
              if (newline >= 0) { end = position + newline + 1; break }
            }
            await handle.truncate(end)
          }
        }
        await handle.sync()
      } finally { await handle.close() }
      const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
      let offset = 0
      try {
        for await (const line of lines) {
          const bytes = Buffer.byteLength(line) + 1, record = JSON.parse(line)
          if (record.v !== 1 || record.sessionId !== (s.sid ?? s.session.id) || typeof record.key !== 'string') throw new Error('Archive record format or session mismatch')
          loaded.push(metadata(record, file, offset, bytes)); offset += bytes
        }
      } finally { lines.close() }
    }
    for (const m of loaded) if (!s.seen.has(m.key)) { s.seen.add(m.key); s.index.push(m); s.pending.delete(m.key) }
    s.initialized.add(root)
  }
  async function commit(s, cfg) {
    const root = resolve(cfg.directory)
    s.roots.add(root)
    for (const old of cfg.previousDirectories) s.roots.add(resolve(old))
    for (const dir of s.roots) await loadRoot(s, dir)
    await io.mkdir(root, { recursive: true })
    const file = join(root, prefix(s) + process.pid + '-' + boot + '.jsonl')
    if (file !== s.file) { s.file = file; s.bytes = 0 }
    for (const key of s.seen) s.pending.delete(key)
    const batch = [...s.pending.values()]
    if (!batch.length) { s.error = null; s.failedKey = null; s.durable = s.scan - 1; return }
    const lines = batch.map(r => JSON.stringify(r) + '\n')
    // 每个进程/插件生命周期独占自己的段；不与另一桌面进程争写同一个文件。
    let handle
    try { handle = await io.open(file, 'r+') }
    catch (error) { if (error.code !== 'ENOENT') throw error; handle = await io.open(file, 'wx+') }
    let start
    try {
      start = (await handle.stat()).size
      let position = start
      for (const line of lines) {
        const buffer = Buffer.from(line)
        let written = 0
        while (written < buffer.length) {
          const result = await handle.write(buffer, written, buffer.length - written, position + written)
          if (result.bytesWritten <= 0) throw new Error('Archive write made no progress')
          written += result.bytesWritten
        }
        position += buffer.length
      }
      await handle.sync()
    } catch (error) {
      try { if (start !== undefined) { await handle.truncate(start); await handle.sync() } }
      catch (rollbackError) { s.initialized.delete(root); throw new AggregateError([error, rollbackError], 'Archive write and rollback both failed; staying paused') }
      throw error
    } finally {
      try { await handle.close() } catch (error) { s.initialized.delete(root); throw error }
    }
    let offset = start
    for (let i = 0; i < batch.length; i++) {
      const record = batch[i], bytes = Buffer.byteLength(lines[i])
      s.seen.add(record.key); s.pending.delete(record.key)
      s.index.push(metadata(record, file, offset, bytes)); offset += bytes
    }
    s.bytes = offset; s.durable = s.scan - 1; s.error = null; s.failedKey = null
  }
  async function once(s, cfg) {
    const key = keyOf(s, cfg)
    if (s.failedKey === key) throw s.error
    const run = s.serial.then(async () => {
      if (s.failedKey === key) throw s.error
      // 孤儿状态（会话已关闭但仍有未落盘数据）不再回填会话事件，只提交已有的 pending。
      try { if (s.session) collect(s); await commit(s, cfg) }
      catch (err) {
        s.error = err; s.failedKey = key
        console.warn('[dsh-token-optimizer] Raw archive failed; see /token-status, retry, change the directory, or explicitly disable archiving. Error code: ' + (err.code ?? err.name))
        throw err
      }
    })
    s.serial = run.catch(() => {})
    return run
  }
  async function ensure(session, { signal, wait = false } = {}) {
    const s = state(session)
    while (true) {
      abort(signal)
      if (closed) throw new Error('Archive plugin has been unloaded; resubmit the pending request')
      const cfg = read()
      if (!cfg.enabled) return
      try {
        await once(s, cfg)
        abort(signal)
        // 路径或开关在等待期间改变时，in新设置再确认一次。
        if (!read().enabled || (!s.pending.size && keyOf(s, cfg) === keyOf(s, read()))) return
      } catch (err) {
        if (!wait || signal?.aborted || closed) throw err
        // 不连续重试写坏目录；只有重试计数、路径或开关变化才再写。
        await waitTick(signal)
      }
    }
  }
  function background(session) {
    if (closed || !read().enabled) return
    const s = state(session)
    // 每轮只安排一个后台任务；后续请求仍必须显式等待。
    if (s.scheduled) return
    s.scheduled = true
    queueMicrotask(() => {
      s.scheduled = false
      if (!closed) ensure(session).catch(() => {})
    })
  }
  function restore(entry) {
    const { agent, waiting } = entry
    const messages = [...waiting.values()]
    for (const m of messages.reverse()) {
      if (!agent.inbox.locate(m.id)) agent.inbox.prepend('next-step', m)
      waiting.delete(m.id)
    }
  }
  async function preStep(payload, next) {
    const { agent, messages = [], signal } = payload
    if (!agent?.session) return next()
    mount(agent)
    const entry = agents.get(agent.id)
    if (!read().enabled) return next()
    const s = state(agent.session)
    for (const message of messages) {
      input(s, message, 'pre-step')
      // [audit-fix A4] 等待表in message.id 对齐清理；对齐失败时必须仍有硬上限，否则深拷贝消息无界堆积
      // [audit-fix A11] 回滚集合跟随本批次生命周期，不做固定条数截断：
      // 旧实现 MAX_WAITING=32 时第 33 条会把第 1 条挤出等待表，restore() 只能放回 32 条。
      if (entry.waiting.size >= MAX_WAITING_WARN && !waitingWarned) {
        waitingWarned = true
        console.warn('[dsh-token-optimizer] messages awaiting rollback in the archive exceeded ' + MAX_WAITING_WARN + '; all are kept so raw text is not lost. If this keeps growing, see /token-status')
      }
      entry.waiting.set(message.id, copy(message))
    }
    try {
      await ensure(agent.session, { signal, wait: true })
      abort(signal)
      const result = await next()
      if (result?.kind === 'reject') restore(entry)
      return result
    } catch (error) { restore(entry); throw error }
  }
  function onEvent(session, event) {
    const entry = [...agents.values()].find(e => e.agent.session === session)
    if (event.type === 'user/message') entry?.waiting.delete(event.data?.id)
    if (event.type === 'turn/end' && entry?.waiting.size) restore(entry)
    background(session)
  }
  function stream(payload) {
    if (!read().enabled || !payload.agent?.session) return
    mount(payload.agent)
    const s = state(payload.agent.session), entry = agents.get(payload.agent.id)
    const frame = payload.frame
    add(s, { kind: 'assistant-stream', key: 'stream:' + entry.life + ':' + frame.attemptId + ':' + frame.revision,
      lifecycle: entry.life, frame })
    background(payload.agent.session)
  }
  function request(options, next) {
    // 关闭归档时不访问宿主会话服务，也不干扰正常请求。
    if (!read().enabled || options.sessionId === undefined) return next()
    if (!sessionStore?.get) throw new Error('Archive session service is not ready; model request not released')
    const session = sessionStore.get(options.sessionId)
    if (!session) return next()
    return (async function* () {
      if (read().enabled && options.purpose === 'compaction') add(state(session), {
        kind: 'checkpoint', key: 'checkpoint:' + randomUUID(), phase: 'before-summary-request',
        observedEventSeq: session.seq - 1, coverage: state(session).coverage,
      })
      await ensure(session, { signal: options.signal, wait: true })
      yield* next()
    })()
  }
  async function readRecord(meta) {
    const handle = await io.open(meta.file, 'r')
    try {
      const buffer = Buffer.alloc(meta.bytes)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, meta.offset + offset)
        if (!bytesRead) throw new Error('Archive record is incomplete; truncated original text not returned')
        offset += bytesRead
      }
      return JSON.parse(buffer.toString('utf8'))
    } finally { await handle.close() }
  }
  async function query(session, args = {}) {
    const s = state(session), cfg = read()
    if (cfg.directory) s.roots.add(resolve(cfg.directory))
    for (const dir of cfg.previousDirectories) s.roots.add(resolve(dir))
    await s.serial
    for (const dir of s.roots) await loadRoot(s, dir)
    if (args.action === 'status') return status(session)
    if (args.action === 'read') {
      const meta = s.index.find(m => m.key === args.key)
      if (!meta) throw new Error('Key not found in this session; search first to get a key')
      if (meta.bytes > 16 * 1024 * 1024) throw new Error('Record exceeds 16MiB; read it from the local archive JSONL ' + meta.file)
      const record = await readRecord(meta)
      const value = textOf(record), chars = Array.from(value)
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0)), limit = Math.min(4000, Math.max(1, Math.floor(Number(args.limit) || 2000)))
      return { key: meta.key, role: meta.role, time: meta.time, seq: meta.seq, text: chars.slice(offset, offset + limit).join(''),
        nextOffset: offset + limit < chars.length ? offset + limit : null, totalCharacters: chars.length }
    }
    const needle = String(args.query ?? '').slice(0, 200).toLocaleLowerCase()
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0)), limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 10)))
    const records = [], omitted = []
    let cursor = offset, scanned = 0
    // 有界全文扫描：每页最多读2MiB（单条最大16MiB），可用 nextOffset 继续；不把原文整池送模。
    for (; cursor < s.index.length && cursor - offset < 2000 && records.length < limit && scanned < 2 * 1024 * 1024; cursor++) {
      const meta = s.index[cursor]
      if (args.role ? meta.role !== args.role : ['assistant-stream', 'checkpoint'].includes(meta.role)) continue
      let text = meta.excerpt
      if (needle && meta.bytes <= 16 * 1024 * 1024) {
        scanned += meta.bytes; text = textOf(await readRecord(meta))
      } else if (needle) omitted.push(meta.key)
      const found = needle ? text.toLocaleLowerCase().indexOf(needle) : 0
      if (found >= 0) records.push({ key: meta.key, seq: meta.seq, role: meta.role, time: meta.time,
        excerpt: text.slice(Math.max(0, found - 40), Math.max(0, found - 40) + 180) })
    }
    return { scope: 'Current session; by default searches raw input / accepted input / final model output; role=assistant-stream searches stream fragments', records,
      nextOffset: cursor < s.index.length ? cursor : null, oversizedRecordsNotSearched: omitted, coverage: s.coverage }

  }
  function status(session) {
    const cfg = read(), s = session ? states.get(session.id) : null
    return { enabled: cfg.enabled, directory: cfg.directory, previousDirectories: cfg.previousDirectories,
      state: !cfg.enabled ? 'Off (previously unwritten content is still held in this process memory)' : s?.error ? 'Write failed, related requests paused; recover by retrying / changing the path / disabling' : s?.pending.size ? 'Waiting for disk confirmation' : s?.durable >= 0 ? 'Confirmed on disk' : 'Waiting for session check',
      durableEventSeq: s?.durable ?? -1, pending: s?.pending.size ?? 0, records: s?.index.length ?? 0,
      error: s?.error ? { code: s.error.code ?? s.error.name, message: 'Archive incomplete; will not be released as saved' } : null,
      lookupAvailable: !!s?.tools.size, coverage: s?.coverage ?? 'Events the host still keeps are backfilled when enabled; stream fragments from while it was off cannot be backfilled.' }
  }
  function mount(agent) {
    if (!agent?.session || closed) return
    // [audit-fix A5] 归档关闭时不再把 agent 存进 agents（旧实现先建条目再判断开关，
    // 关闭状态下每个 agent 仍被钉住，直到 agent/disposed 恰好到达）
    if (!read().enabled && !agents.has(agent.id)) return
    let entry = agents.get(agent.id)
    if (!entry) { entry = { agent, waiting: new Map(), life: randomUUID(), dispose: null }; agents.set(agent.id, entry) }
    if (!read().enabled || entry.dispose || !defineTool || !agent.ctx?.tools?.register) return
    try {
      const tool = defineTool({
        name: 'conversation_archive',
        description: 'Look up raw user input and model output from before compaction in this conversation. search does a bounded full-text search (lists when query is omitted); if nextOffset is returned, continue to the next page; read pages through a record by key, offset/limit in Unicode characters; status shows the archive. Search first, then read on demand; do not inject the whole pool.',
        parameters: { action: { type: 'string', enum: ['search', 'read', 'status'] }, query: { type: 'string' },
          key: { type: 'string' }, role: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        isConcurrencySafe: () => true,
        execute: async args => JSON.stringify(await query(agent.session, args)),
      })
      entry.dispose = agent.ctx.tools.register(tool)
      state(agent.session).tools.add(agent.id)
    } catch (err) { console.warn('[dsh-token-optimizer] Failed to register the archive lookup tool: ' + (err.code ?? err.name)) }
  }
  function on(name, fn, options) { ctx.on(name, fn, options); listeners.push([name, fn]) }
  on('agent/pre-step', preStep, { prepend: true })
  on('llm/stream', request, { prepend: true })
  // [audit-fix A13] 归档失败必须传回宿主：宿主据此提示用户改目录或明确关闭归档，
  // 不能在这里 catch 掉——静默吞掉后调用方以为已落盘，原文只留在内存里。
  on('session/flush', session => ensure(session))
  on('session/event', onEvent)
  on('agent/assistant-stream', stream)
  on('agent/created', p => mount(p.agent))
  // [audit-fix A10] 会话结束不等于数据已持久化：pending 非空时保留状态并改为孤儿重试，
  // 只有 pending 为空才真正释放（index/seen 可从磁盘重建）。
  on('session/disposed', session => {
    const id = session?.id
    if (id === undefined) return
    const st = states.get(id)
    if (!st) return
    st.sid = id
    st.session = null
    st.tools.clear()
    if (st.pending.size) {
      // [audit-fix A13] 归档关闭时关会话不自动写盘：已关闭的归档不产生新文件，
      // 未落盘内容原样保留在 pending 里，等用户重新开启归档或显式重试。
      if (!read().enabled) return
      st.orphan = true
      flushOrphan(st)
      return
    }
    st.seen.clear(); st.index.length = 0; st.roots.clear()
    states.delete(id)
  })
  // 孤儿提交走同一条 serial 链，in key 去重；失败保留 pending 等下一次归档活动重试。
  function flushOrphan(s) {
    const run = s.serial.then(async () => {
      if (!s.pending.size) return
      try { await commit(s, read()) }
      catch (err) {
        s.error = err; s.failedKey = keyOf(s, read())
        console.warn('[dsh-token-optimizer] raw archive still not on disk after the session closed; pending content kept: ' + (err.code ?? err.name))
      }
    })
    s.serial = run.catch(() => {})
    return run
  }
  on('agent/disposed', p => {
    const e = agents.get(p.agent?.id)
    if (e) { restore(e); e.dispose?.(); state(e.agent.session).tools.delete(e.agent.id); agents.delete(e.agent.id) }
  })
  const sessionRegistration = ctx.inject?.(['sessions'], svc => {
    if (closed) return
    const store = svc.sessions
    sessionStore = store
    svc.effect?.(() => () => { if (sessionStore === store) sessionStore = null })
  })
  if (typeof sessionRegistration === 'function') disposers.push(sessionRegistration)
  else if (sessionRegistration?.dispose) disposers.push(() => sessionRegistration.dispose())
  const registration = ctx.inject?.(['commands'], svc => {
    disposers.push(svc.commands.register({ name: 'token-archive-retry', description: 'Retry raw archiving for this session (does not resend the input)',
      async handler(invocation) {
        const session = invocation?.agent?.session
        if (!session) return { kind: 'error', text: 'Run this inside a session' }
        state(session).retry++
        try { await ensure(session); return { kind: 'success', text: read().enabled ? 'Archive check passed; waiting inputs can continue.' : 'Archiving is off.' } }
        catch (e) { return { kind: 'error', text: 'Archive still failing: ' + (e.code ?? e.name) + '; change the directory or explicitly disable archiving.' } }
      },
    }))
  })
  if (typeof registration === 'function') disposers.push(registration)
  return { ensure, query, status,
    async dispose() {
      if (closed) return
      closed = true
      sessionStore = null
      for (const [name, fn] of listeners) ctx.off?.(name, fn)
      for (const e of agents.values()) { restore(e); e.dispose?.() }
      // [audit-fix A12] register/effect 的返回值有两种形状（函数或 { dispose } 句柄），
      // 旧实现统一当函数调，拿到句柄时 dispose() 直接抛 "d is not a function"，
      // 卸载中途中断——后面的 disposer 不再执行，states 的 serial 也不再等待。
      for (const d of disposers.splice(0)) {
        try {
          if (typeof d === 'function') await d()
          else if (typeof d?.dispose === 'function') await d.dispose()
        } catch (err) { console.warn('[dsh-token-optimizer] archive disposal failed: ' + (err?.message ?? err)) }
      }
      await Promise.all([...states.values()].map(s => s.serial))
    },
  }
}
