import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/index.js'

// [A18] 装载期抛错必须留下一行可定位的诊断，再原样抛出。
// 用 Proxy 让 applyPlugin 的第一次 ctx 访问就抛出，避免依赖宿主真实 API。
test('apply 抛错时打印一行诊断并原样 rethrow', () => {
  const errors = []
  const orig = console.error
  console.error = (...args) => errors.push(args.join(' '))
  const host = new Proxy({}, { get() { throw new Error('boom-ctx') } })
  try {
    assert.throws(() => apply(host, {}), /boom-ctx/)
  } finally {
    console.error = orig
  }
  assert.equal(errors.length, 1, '应只打印一行诊断')
  assert.match(errors[0], /^\[dsh-token-optimizer\] apply failed: Error: boom-ctx/)
})