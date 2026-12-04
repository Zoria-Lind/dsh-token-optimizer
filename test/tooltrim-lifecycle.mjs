// 工具裁剪生命周期回归测试（node --test）。
// 在未修复实现上失败，修复后通过：已销毁 agent 不再触发工具刷新、fiber 销毁即释放 gate、同 tick 变更合并刷新。
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../src/config.js'
import { createStats } from '../src/stats.js'
import { createToolTrimModule } from '../src/modules/toolTrim.js'

const settle = (ms = 20) => new Promise(r => setTimeout(r, ms))

function makeCtx() {
  const handlers = new Map()
  return {
    on(name, fn) { const list = handlers.get(name) ?? []; list.push(fn); handlers.set(name, list) },
    off(name, fn) { handlers.set(name, (handlers.get(name) ?? []).filter(x => x !== fn)) },
    // 同步派发：真实 core 的 tools/change 是同步涟漪，合并逻辑只在这种形态下生效。
    emit(name, ...args) { for (const fn of handlers.get(name) ?? []) fn(...args) },
  }
}

function makeAgent(id, { dead = false, counters } = {}) {
  const view = {
    restrictableNames: new Set(['read', 'write', 'mcp__x']),
    visible: new Map([['mcp__x', { name: 'mcp__x', description: 'x' }]]),
    knownNames: new Set(['mcp__x']),
  }
  const fibers = []
  const tools = {
    view() { counters.views++; return view },
    register() {
      counters.registers++
      if (dead) { const e = new Error('cannot create effect on inactive context'); e.code = 'INACTIVE_EFFECT'; throw e }
      return () => { counters.registered-- }
    },
    restrict() { counters.restricts++; return () => { counters.released++ } },
  }
  const agent = { id, ctx: { tools, effect: fn => { const inner = fn(); fibers.push(inner); return () => inner?.() } } }
  return { agent, fiberDisposed: () => { for (const fn of fibers.splice(0)) fn?.() } }
}

const baseConfig = overrides => ({ ...resolveConfig({}).toolTrim, enabled: true, allow: ['read'], deny: [], mcpLazy: true, mcpPrefix: 'mcp__', mcpLoadToolName: 'mcp_load_tools', ...overrides })
const newCounters = () => ({ views: 0, registers: 0, registered: 0, restricts: 0, released: 0 })

test('已销毁 agent 的注册失败只收敛一次，不再重复刷新', async () => {
  const counters = newCounters()
  const ctx = makeCtx()
  const module = createToolTrimModule(ctx, baseConfig(), createStats(), { defineTool: d => d })
  const { agent } = makeAgent('dead-1', { dead: true, counters })

  ctx.emit('agent/created', { agent })
  assert.equal(counters.registers, 1, '首次刷新应尝试注册一次')
  assert.equal(module.sizes().gates, 0, 'INACTIVE_EFFECT 后应销毁 gate')

  for (let i = 0; i < 5; i++) ctx.emit('tools/change')
  await settle()
  assert.equal(counters.registers, 1, '销毁后的 tools/change 不得再触发注册')
  assert.equal(module.sizes().gates, 0)
})

test('agent fiber 销毁即释放 gate，不依赖 agent/disposed 事件', async () => {
  const counters = newCounters()
  const ctx = makeCtx()
  const module = createToolTrimModule(ctx, baseConfig(), createStats(), { defineTool: d => d })
  const { agent, fiberDisposed } = makeAgent('fiber-1', { counters })

  ctx.emit('agent/created', { agent })
  await settle()
  assert.equal(module.sizes().gates, 1)
  assert.ok(counters.restricts >= 1, 'gate 建立时应已应用限制')

  fiberDisposed()
  assert.equal(module.sizes().gates, 0, 'fiber 销毁后 gate 必须消失')
  assert.ok(counters.released >= 1, '销毁时必须撤销已应用的过滤')
})

test('同一 tick 的多次 tools/change 合并为每 gate 一次刷新', async () => {
  const counters = newCounters()
  const ctx = makeCtx()
  const module = createToolTrimModule(ctx, baseConfig(), createStats(), { defineTool: d => d })
  for (let i = 0; i < 5; i++) ctx.emit('agent/created', { agent: makeAgent('multi-' + i, { counters }).agent })
  await settle()

  const before = counters.views
  ctx.emit('tools/change')
  await settle()
  const single = counters.views - before
  assert.ok(single > 0, '单次变更应触发至少一轮刷新')

  const burstBase = counters.views
  for (let i = 0; i < 10; i++) ctx.emit('tools/change')
  await settle()
  const burst = counters.views - burstBase
  assert.ok(burst <= single * 2, '同一 tick 的 10 次变更应合并为一轮，实际 ' + burst + ' vs 单轮 ' + single)
  assert.equal(module.sizes().gates, 5)
})

test('重复 agent/disposed 与重复卸载保持幂等', async () => {
  const counters = newCounters()
  const ctx = makeCtx()
  const module = createToolTrimModule(ctx, baseConfig(), createStats(), { defineTool: d => d })
  const { agent } = makeAgent('dup-1', { counters })
  ctx.emit('agent/created', { agent })
  await settle()
  ctx.emit('agent/disposed', { agent })
  ctx.emit('agent/disposed', { agent })
  assert.equal(module.sizes().gates, 0)
  assert.doesNotThrow(() => module())
  assert.doesNotThrow(() => module())
  assert.deepEqual(Object.keys(module.sizes()).sort(), ['gates', 'released'])
})
