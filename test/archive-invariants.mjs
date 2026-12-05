// 归档可靠性回归测试（node --test）。
// 目标：先在未修复实现上稳定失败，再验证修复。
// 覆盖：写盘失败后访问 64+ 会话、写盘失败期间关闭会话、关闭归档后关会话不写盘、批次回滚边界、
// 批次边界全量回滚、索引不截断（20,001 条）、幂等与并发。不覆盖容量上限——那部分按维护者意见留到后续。
import test from 'node:test'
import assert from 'node:assert/strict'
import * as rfs from 'node:fs/promises'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createArchiveModule } from '../src/modules/archive.js'

const settle = (ms = 25) => new Promise(r => setTimeout(r, ms))

function makeIo() {
  const state = { fail: false, attempts: 0 }
  const io = {
    async mkdir(p, o) { return rfs.mkdir(p, o) },
    async readdir(p) { return rfs.readdir(p) },
    async open(file, flags) {
      const h = await rfs.open(file, flags)
      return {
        stat: () => h.stat(),
        read: (...a) => h.read(...a),
        sync: () => h.sync(),
        truncate: (...a) => h.truncate(...a),
        close: () => h.close(),
        async write(buffer, offset, length, position) {
          state.attempts++
          if (state.fail) { const e = new Error('注入写盘失败'); e.code = state.code ?? 'EIO'; throw e }
          return h.write(buffer, offset, length, position)
        },
      }
    },
  }
  return { io, state }
}

function makeSession(id) {
  const events = []
  return {
    id,
    get seq() { return events.length },
    snapshotEvents(from = 0) { return events.slice(from) },
    append(type, data) { const e = { seq: events.length, time: new Date().toISOString(), type, data }; events.push(e); return e },
  }
}

function makeAgent(session, id) {
  const inbox = {
    list: [],
    locate(mid) { return this.list.find(x => x.id === mid) },
    prepend(_target, message) { this.list.unshift(message) },
  }
  return { id, session, inbox }
}

async function harness() {
  const directory = await mkdtemp(join(tmpdir(), 'to-archive-'))
  const { io, state } = makeIo()
  const handlers = new Map()
  const sessions = new Map()
  const commands = new Map()
  const ctx = {
    on(name, fn) {
      const list = handlers.get(name) ?? []
      list.push(fn)
      handlers.set(name, list)
      return () => handlers.set(name, (handlers.get(name) ?? []).filter(x => x !== fn))
    },
    off(name, fn) { handlers.set(name, (handlers.get(name) ?? []).filter(x => x !== fn)) },
    inject(_deps, cb) { cb({ sessions: { get: id => sessions.get(id) }, commands: { register: def => { commands.set(def.name, def); return { dispose() {} } } }, effect: () => () => {} }) },
  }
  const cfg = { archive: { enabled: true, directory, previousDirectories: [], retryGeneration: 0 } }
  const module = createArchiveModule(ctx, () => cfg, { fs: io })
  const emit = async (name, ...args) => {
    const out = []
    for (const h of handlers.get(name) ?? []) out.push(await h(...args))
    return out
  }
  const track = session => { sessions.set(session.id, session); return session }
  const dump = async () => {
    const names = await rfs.readdir(directory).catch(() => [])
    const parts = []
    for (const name of names.sort()) parts.push(await rfs.readFile(join(directory, name), 'utf8'))
    return parts.join('')
  }
  // 官方重试入口：/token-archive-retry（state.retry++ 改变配置键，解除 failedKey 短路）
  const retry = session => commands.get('token-archive-retry').handler({ agent: { session } })
  return { directory, state, module, emit, track, dump, retry, commands, cfg }
}

const frame = (text, attemptId = 'a1', revision = 0) => ({ attemptId, revision, text })
const countOf = (hay, needle) => hay.split(needle).length - 1

test('写盘失败后访问 64 个其他会话，未落盘片段仍可归档', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-a'))
  const agent = makeAgent(session, 'a-1')
  h.state.fail = true

  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('未落盘片段-A') })
  await settle()
  assert.ok(h.state.attempts > 0, '应至少尝试过写盘')

  for (let i = 0; i < 64; i++) {
    const other = h.track(makeSession('s-' + i))
    const oa = makeAgent(other, 'a-' + i)
    await h.emit('agent/created', { agent: oa })
    await h.emit('agent/assistant-stream', { agent: oa, frame: frame('other-' + i) })
  }
  await settle()

  h.state.fail = false
  await h.retry(session)
  const text = await h.dump()
  assert.equal(countOf(text, '未落盘片段-A'), 1, '被淘汰会话中未落盘的片段不得丢失，也不得重复')
})

test('写盘失败期间会话关闭，未落盘数据不丢且可重试', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-close'))
  const agent = makeAgent(session, 'c-1')
  h.state.fail = true
  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('关闭前未落盘') })
  await settle()

  await h.emit('session/disposed', session)
  h.state.fail = false
  await h.retry(session)
  assert.equal(countOf(await h.dump(), '关闭前未落盘'), 1, '会话关闭不得清空未持久化数据')
})

for (const count of [31, 32, 33, 63, 64, 65]) {
  test('批次被拒绝后完整回滚 ' + count + ' 条输入', async () => {
    const h = await harness()
    const session = h.track(makeSession('s-b' + count))
    const agent = makeAgent(session, 'b-' + count)
    agent.inbox.list = [{ id: 'existing', role: 'user', content: '<preexisting>' }]
    const messages = Array.from({ length: count }, (_, i) => ({ id: 'm' + i, role: 'user', content: [{ type: 'text', text: 'm' + i }] }))

    const out = await h.emit('agent/pre-step', { agent, messages }, async () => ({ kind: 'reject' }))
    assert.equal(out[0].kind, 'reject')

    const expected = [...Array.from({ length: count }, (_, i) => 'm' + i), 'existing']
    assert.deepEqual(agent.inbox.list.map(m => m.id), expected, '本批次必须整批按原序回滚，不丢不重')
  })
}

test('未落盘数据不受上限约束：100 个待写会话全部保留并最终落盘', async () => {
  const h = await harness()
  const pairs = []
  h.state.fail = true
  for (let i = 0; i < 100; i++) {
    const session = h.track(makeSession('pend-' + i))
    const agent = makeAgent(session, 'pend-a-' + i)
    await h.emit('agent/created', { agent })
    await h.emit('agent/assistant-stream', { agent, frame: frame('pend-' + i) })
    pairs.push(session)
  }
  await settle()
  h.state.fail = false
  for (const session of pairs) await h.retry(session)
  const text = await h.dump()
  const missing = []
  for (let i = 0; i < 100; i++) if (countOf(text, '"text":"pend-' + i + '"') !== 1) missing.push(i)
  assert.deepEqual(missing, [], '未落盘记录缺失 ' + missing.length + ' 条，前几条：' + missing.slice(0, 6).join(','))
})

test('重复流片段与并发 ensure 不产生重复记录', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-dup'))
  const agent = makeAgent(session, 'd-1')
  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('唯一片段') })
  await h.emit('agent/assistant-stream', { agent, frame: frame('唯一片段') })
  await Promise.all([h.module.ensure(session), h.module.ensure(session)])
  await settle()
  assert.equal(countOf(await h.dump(), '唯一片段'), 1)
})

test('写盘恢复后重试不重复、不乱序', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-retry'))
  const agent = makeAgent(session, 'r-1')
  h.state.fail = true
  await h.emit('agent/created', { agent })
  for (let i = 0; i < 5; i++) await h.emit('agent/assistant-stream', { agent, frame: frame('retry-' + i, 'r' + i) })
  await settle()
  h.state.fail = false
  await h.retry(session)
  const lines = (await h.dump()).trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
  const retried = lines.filter(r => typeof r.frame?.text === 'string' && r.frame.text.startsWith('retry-'))
  assert.deepEqual(retried.map(r => r.frame.text), ['retry-0', 'retry-1', 'retry-2', 'retry-3', 'retry-4'])
})

for (const code of ['ENOSPC', 'EACCES']) {
  test('写盘错误 ' + code + ' 后保留待写内容，恢复后可归档', async () => {
    const h = await harness()
    const session = h.track(makeSession('s-' + code))
    const agent = makeAgent(session, 'e-' + code)
    h.state.fail = true
    h.state.code = code
    await h.emit('agent/created', { agent })
    await h.emit('agent/assistant-stream', { agent, frame: frame('错误-' + code) })
    await settle()
    assert.ok(h.state.attempts > 0, code + ' 后必须尝试过写盘并保留待写内容')
    assert.equal(countOf(await h.dump(), '错误-' + code), 0, code + ' 后不得有半截记录落盘')

    h.state.fail = false
    await h.retry(session)
    assert.equal(countOf(await h.dump(), '错误-' + code), 1, code + ' 恢复后应恰好写一次')
  })
}

test('agent 销毁后未落盘内容仍在，重试时恰好写一次', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-agent-gone'))
  const agent = makeAgent(session, 'g-1')
  h.state.fail = true
  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('销毁前片段') })
  await settle()

  await h.emit('agent/disposed', { agent })
  h.state.fail = false
  await h.retry(session)
  assert.equal(countOf(await h.dump(), '销毁前片段'), 1, 'agent 销毁不得丢弃未持久化片段')
})

test('并发重试与并发 ensure 不产生重复、不互相覆盖', async () => {
  const h = await harness()
  const a = h.track(makeSession('s-c1'))
  const b = h.track(makeSession('s-c2'))
  const aa = makeAgent(a, 'cc-1')
  const ba = makeAgent(b, 'cc-2')
  h.state.fail = true
  await h.emit('agent/created', { agent: aa })
  await h.emit('agent/created', { agent: ba })
  await h.emit('agent/assistant-stream', { agent: aa, frame: frame('并发-A') })
  await h.emit('agent/assistant-stream', { agent: ba, frame: frame('并发-B') })
  await settle()

  h.state.fail = false
  await Promise.all([h.retry(a), h.retry(b), h.module.ensure(a), h.module.ensure(b)])
  await settle()
  const text = await h.dump()
  assert.equal(countOf(text, '并发-A'), 1)
  assert.equal(countOf(text, '并发-B'), 1)
})

test('展开取消：ensure 抛出后待写内容保留', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-abort'))
  const agent = makeAgent(session, 'ab-1')
  h.state.fail = true
  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('取消前片段') })
  await settle()

  const controller = new AbortController()
  controller.abort(new Error('用户取消'))
  await assert.rejects(() => h.module.ensure(session, { signal: controller.signal }), /取消/)
  assert.equal(countOf(await h.dump(), '取消前片段'), 0, '取消时不得有半截记录落盘')

  h.state.fail = false
  await h.retry(session)
  assert.equal(countOf(await h.dump(), '取消前片段'), 1)
})

test('卸载后不再写盘，重复卸载幂等', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-unload'))
  const agent = makeAgent(session, 'u-1')
  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('卸载前') })
  await h.module.ensure(session)

  const before = h.state.attempts
  await h.module.dispose()
  await h.module.dispose()
  await assert.rejects(() => h.module.ensure(session), /已卸载/)
  await settle()
  assert.equal(h.state.attempts, before, '卸载后不得再尝试写盘')
  assert.equal(countOf(await h.dump(), '卸载前'), 1)
})

test('归档关闭后关闭会话不自动写盘，未落盘内容保留', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-off'))
  const agent = makeAgent(session, 'off-1')
  h.state.fail = true
  await h.emit('agent/created', { agent })
  await h.emit('agent/assistant-stream', { agent, frame: frame('关闭归档前片段') })
  await settle()
  const attempts = h.state.attempts

  h.cfg.archive.enabled = false
  await h.emit('session/disposed', session)
  await settle()
  assert.equal(h.state.attempts, attempts, '归档关闭时关闭会话不得再尝试写盘')
  assert.equal(countOf(await h.dump(), '关闭归档前片段'), 0, '归档关闭时不得自行落盘')

  h.cfg.archive.enabled = true
  h.state.fail = false
  await h.retry(session)
  assert.equal(countOf(await h.dump(), '关闭归档前片段'), 1, '重新开启后待写内容仍可落盘，且只落一次')
})

test('单会话 20,001 条记录后，最早一条仍可用原 key 读出', async () => {
  const h = await harness()
  const session = h.track(makeSession('s-big'))
  const agent = makeAgent(session, 'big-1')
  await h.emit('agent/created', { agent })
  const total = 20001
  for (let i = 0; i < total; i++) await h.emit('agent/assistant-stream', { agent, frame: frame('idx-' + i, 'k' + i) })
  await h.module.ensure(session)

  const text = await h.dump()
  const lines = text.trim().split('\n').filter(Boolean)
  assert.equal(lines.length, total, '每条输入都应落一行')
  const first = JSON.parse(lines[0])
  assert.ok(first.key, '首条记录必须带 key')
  assert.equal(h.module.status(session).records, total, '索引不得截断：records 应等于总条数')

  const out = await h.module.query(session, { action: 'read', key: first.key, limit: 50 })
  assert.match(out.text, /idx-0/, '最早一条必须仍可按原 key 从归档读出')
})
