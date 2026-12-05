// test/repro-load-tool.mjs — 最小复现：mcp_load_tools 门控在"同名被掩"时静默关闭懒加载
// 运行：node test/repro-load-tool.mjs
// 说明：只模拟 @deepseek-ai/dsh-tools 的 view() 语义（lib/index.js:477-508）：
//   1) 全局层注册对所有 agent 可见，但受作用域链 restrictions 相交过滤；
//   2) 本作用域自己的注册在 view 里豁免限制，恒可见；
//   3) knownNames 同时包含"被掩掉的已知名"与"自己的注册"。
import { resolveConfig } from '../src/config.js'
import { createStats } from '../src/stats.js'
import { createToolTrimModule } from '../src/modules/toolTrim.js'

const settle = (ms = 15) => new Promise(r => setTimeout(r, ms))

function makeCore() {
  const handlers = new Map()
  const counters = { registers: 0, disposes: 0, changes: 0 }
  const globalLayer = { tools: new Map([['mcp__a', { def: { name: 'mcp__a' } }], ['mcp__b', { def: { name: 'mcp__b' } }]]), restrictions: [] }
  const scopeLayers = new Map()
  const layerOf = key => {
    let layer = scopeLayers.get(key)
    if (!layer) { layer = { tools: new Map(), restrictions: [] }; scopeLayers.set(key, layer) }
    return layer
  }
  const admits = (layer, name) => {
    for (const f of layer.restrictions) {
      if (f.allow && !f.allow.has(name)) return false
      if (f.deny && f.deny.has(name)) return false
    }
    return true
  }
  const emit = (name, ...args) => {
    if (name === 'tools/change') counters.changes += 1
    for (const fn of handlers.get(name) ?? []) fn(...args)
  }
  const view = scope => {
    const own = scope === undefined ? undefined : layerOf(scope)
    const inherited = new Map(globalLayer.tools)
    if (own) for (const name of own.tools.keys()) inherited.delete(name)
    const visible = new Map(), knownNames = new Set(), restrictableNames = new Set()
    for (const [name, entry] of inherited) {
      knownNames.add(name); restrictableNames.add(name)
      if ([globalLayer, ...(own ? [own] : [])].every(layer => admits(layer, name))) visible.set(name, entry.def)
    }
    if (own) for (const [name, entry] of own.tools) { knownNames.add(name); visible.set(name, entry.def) }
    return { visible, knownNames, restrictableNames }
  }
  const facade = scope => {
    const layer = () => scope === undefined ? globalLayer : layerOf(scope)
    return {
      view: () => view(scope),
      register(definition) {
        counters.registers += 1
        if (layer().tools.has(definition.name)) throw new Error('duplicate tool "' + definition.name + '" in this scope')
        const entry = { def: definition }
        layer().tools.set(definition.name, entry)
        emit('tools/change')
        let live = true
        return () => {
          if (!live) return
          live = false
          counters.disposes += 1
          if (layer().tools.get(definition.name) === entry) layer().tools.delete(definition.name)
          emit('tools/change')
        }
      },
      restrict(filter) {
        const compiled = { allow: filter.allow ? new Set(filter.allow) : undefined, deny: filter.deny ? new Set(filter.deny) : undefined }
        layer().restrictions.push(compiled)
        emit('tools/change')
        let live = true
        return () => {
          if (!live) return
          live = false
          const at = layer().restrictions.indexOf(compiled)
          if (at >= 0) layer().restrictions.splice(at, 1)
          emit('tools/change')
        }
      },
    }
  }
  return { ctx: { on: (n, f) => { const l = handlers.get(n) ?? []; l.push(f); handlers.set(n, l) }, off() {}, emit }, counters, view, facade, layerOf, globalLayer }
}

const config = () => ({
  ...resolveConfig({}).toolTrim,
  enabled: true, allow: null, deny: [], mcpLazy: true, mcpPrefix: 'mcp__', mcpLoadToolName: 'mcp_load_tools',
})

async function scenario(label, prepare) {
  const core = makeCore()
  prepare?.(core)
  const module = createToolTrimModule(core.ctx, config(), createStats(), { defineTool: d => d })
  const agent = { id: 'A1', ctx: { tools: core.facade('A1'), effect: () => () => {} } }
  const logs = []
  const original = console.warn
  console.warn = (...args) => logs.push(args.join(' '))
  try {
    core.ctx.emit('agent/created', { agent })
    await settle()
    const first = { loader: !!core.view('A1').visible.get('mcp_load_tools'), mcp: ['mcp__a', 'mcp__b'].filter(n => core.view('A1').visible.has(n)), warns: logs.length }
    const mark = { ...core.counters }
    for (let i = 0; i < 10; i++) { core.ctx.emit('tools/change'); await settle(2) }
    const after = {
      registers: core.counters.registers - mark.registers,
      disposes: core.counters.disposes - mark.disposes,
      changes: core.counters.changes - mark.changes,
      warns: logs.length,
    }
    return { label, core, agent, module, first, after, logs }
  } finally { console.warn = original }
}

const results = []
results.push(await scenario('A 别人的同名工具存在且被本作用域限制掩掉', core => {
  core.globalLayer.tools.set('mcp_load_tools', { def: { name: 'mcp_load_tools', description: 'another plugin' } })
  core.layerOf('A1').restrictions.push({ deny: new Set(['mcp_load_tools']) })
}))
results.push(await scenario('B 无同名、无干扰（对照组）', null))

for (const r of results) {
  console.log('--- ' + r.label)
  console.log('首刷：mcp_load_tools 可见=' + r.first.loader + '，MCP 工具直接可见=[' + r.first.mcp.join(',') + ']，告警=' + r.first.warns)
  console.log('10 次外部 tools/change：register+' + r.after.registers + ' dispose+' + r.after.disposes + ' change+' + r.after.changes + ' warn总计=' + r.after.warns)
  if (r.logs.length) console.log('告警样例：' + r.logs[0].slice(0, 90))
}

const A = results[0]

// 恢复：在场景 A 的基础上逐步解除障碍，每步接一次 tools/change
const rec = { registers: 0 }
const originalRegister = A.agent.ctx.tools.register
A.agent.ctx.tools.register = definition => { rec.registers += 1; return originalRegister(definition) }

A.core.layerOf('A1').restrictions.splice(0, 1)
A.core.ctx.emit('tools/change')
await settle()
console.log('--- C 撤销那条 deny 限制后：可见=' + !!A.core.view('A1').visible.get('mcp_load_tools') + '，我们的 register 调用=' + rec.registers + '（看到的是别人注册的那份）')

A.core.globalLayer.tools.delete('mcp_load_tools')
A.core.ctx.emit('tools/change')
await settle()
const restored = A.core.view('A1').visible.get('mcp_load_tools')
const execOut = restored ? String(restored.execute({ names: ['mcp__a'] }, { agent: A.agent })) : 'n/a'
console.log('--- D 再删同名全局定义后：可见=' + !!restored + '，我们的 register 调用=' + rec.registers + '，execute=' + execOut.split('\n')[0].slice(0, 40))
console.log('--- D 之后 MCP 直接可见=[' + ['mcp__a', 'mcp__b'].filter(n => A.core.view('A1').visible.has(n)).join(',') + ']（mcp__a 是刚 execute 加载的，mcp__b 仍隐藏 = 懒加载已恢复）')

A.module()
results[1].module()
