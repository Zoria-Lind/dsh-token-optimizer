// 工具裁剪生命周期回归测试（node --test）。
// 在未修复实现上失败，修复后通过：已销毁 agent 不再触发工具刷新、fiber 销毁即释放 gate、
// 工具注册后仍不可见时刷新涟漪有界（不得自激成死循环）。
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

// 注册成功、但 view.visible 里始终没有该工具 → 每次刷新都会「撤销再注册」。
// 这条路径上的 tools/change 必须靠 refresh 自身的重入保护收敛：
// 一次外部变更最多再带出一轮注册。若把刷新挪到微任务（已否决的 A3 写法），
// 微任务在重入保护释放之后才跑，涟漪就会无限自激——本用例会因微任务饥饿而挂死。
test('工具注册后仍不可见时，一次外部变更只多一轮注册，不自激', async () => {
  const ctx = makeCtx()
  const module = createToolTrimModule(ctx, baseConfig(), createStats(), { defineTool: d => d })
  const view = {
    restrictableNames: new Set(['read', 'mcp__x']),
    visible: new Map([['mcp__x', { name: 'mcp__x', description: 'x' }]]),
    knownNames: new Set(['mcp__x']),
  }
  let registers = 0
  // 真实 core 的 register/restrict 与撤销都在同步栈里发 tools/change，这里必须照做，
  // 否则测不到「刷新自身发 change」这条自激链。
  const tools = {
    view() { return view },
    register() { registers++; ctx.emit('tools/change'); return () => ctx.emit('tools/change') },
    restrict() { ctx.emit('tools/change'); return () => ctx.emit('tools/change') },
  }
  const agent = { id: 'blind-1', ctx: { tools, effect: () => () => {} } }

  ctx.emit('agent/created', { agent })
  await settle()
  const baseline = registers
  assert.ok(baseline >= 1, '首次刷新应尝试注册，实际 ' + baseline)

  ctx.emit('tools/change')
  await settle()
  assert.ok(registers - baseline <= 2, '一次外部变更最多再触发一轮注册，实际 +' + (registers - baseline))
  assert.equal(module.sizes().gates, 1, '不可见不等于失效，gate 应保留')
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
