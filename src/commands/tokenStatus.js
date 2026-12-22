// /token-status 是会话观测入口；所有读数与驱动读取同一组活配置。
import { compressionMode } from '../config.js'
import { computePressure, compressionServices } from '../modules/compactionDriver.js'

const labels = {
  running: 'Digest request in progress (model call not yet confirmed)',
  success: 'Success', noop: 'Nothing to clean / no safe digestible segment',
  observed: 'Observed only, not compacted', below: 'Below trigger threshold',
  unavailable: 'Required service unavailable', noPressure: 'No reliable reading available',
  noHistory: 'Cannot read turn count', minTurns: 'Too few turns', limit: 'Success limit reached',
  busy: 'Kernel busy (manual compaction, queue or other maintenance)', backedOff: 'Busy detected; auto-digest stopped for this session',
  backoff: 'Brief backoff on same history, not retried yet', cancelled: 'Cancelled',
  timeout: 'Timed out', failed: 'Failed', unknown: 'Failed (cause unclassified)',
  result: 'Failed (kernel returned invalid result)',
}
const modeLabel = { legacy: 'Legacy driver', layered: 'Layered', off: 'Plugin auto-compaction off' }
const pct = (v) => (v * 100).toFixed(1) + '%'
const tokens = (p) => p ? String(p.totalTokens) : 'n/a'

export function registerTokenStatusCommand(ctx, config, stats, archive) {
  const read = typeof config === 'function' ? config : () => config
  const meter = compressionServices(ctx, ['tokenMeter'])
  const disposers = []
  let active = true
  const injection = ctx.inject?.(['commands'], (svc) => {
    if (!active) return
    try {
      disposers.push(svc.commands.register({
        name: 'token-status',
        description: 'Show the active compaction controller, thresholds, attempt/success counts and latest readings',
        handler(invocation) {
          try {
            const current = read()
            const mode = compressionMode(current)
            const cfg = mode === 'legacy' ? current.compactionDriver : current.layeredCompact
            const agent = invocation?.agent
            const snapshot = stats.snapshotSession(agent?.id ?? agent?.session?.id)
            const c = snapshot.counters
            const p = agent?.session ? computePressure(
              { get: () => meter.get('tokenMeter') }, agent.session,
              mode === 'legacy' ? cfg.contextWindow : cfg.sessionWindowFallback,
            ) : null
            const lines = [
              'Active controller: ' + modeLabel[mode] + ' (kernel safety compaction is still controlled by the host)',
              mode === 'legacy'
                ? 'Legacy driver threshold: ' + pct(cfg.pressureRatio) + '; at least ' + cfg.minTurns + ' turns, ' + cfg.minTokens + ' estimated tokens'
                : 'Layered thresholds: observe ' + pct(current.layeredCompact.lowRatio) + ' / tool-history cleanup ' + pct(current.layeredCompact.midRatio) + ' / model digest ' + pct(current.layeredCompact.highRatio) + (mode === 'off' ? ' (currently disabled)' : ''),
              'Settings: saved values apply at the next check; work already in progress uses the old config snapshot.',
              p ? 'Pressure ratio ' + pct(p.ratio) + ' (estimated used ' + p.totalTokens + ' / window ' + p.window + '; window source: ' + (p.windowSource === 'event' ? 'request/context declaration, not measured capacity' : 'fallback value, actual occupancy uncertain') + ')'
                : 'Pressure ratio: n/a (no session or no valid meter)',
              'Counts below are this plugin\'s records for the current agent; kernel auto/manual/other-plugin triggers are not included.',
              'Observer-layer triggers: ' + (c['layeredCompact.observed'] ?? 0) + ' (no pressure reduction)',
              'Tool-history cleanup: ' + (c['layeredCompact.lossless'] ?? 0) + ' effective / ' + (c['layeredCompact.pruneNoop'] ?? 0) + ' no-op / ' + (c['layeredCompact.pruneUnavailable'] ?? 0) + ' service missing',
              'Cleanup reduced the estimated context by ' + (c['layeredCompact.pruneSavedTokens'] ?? 0) + ' tokens in total (not a net billing saving)',
              'Layered model digest: attempts ' + (c['layeredCompact.attempts'] ?? 0) + ' / success ' + (c['layeredCompact.lossy'] ?? 0) + ' / no-digestible-segment ' + (c['layeredCompact.noop'] ?? 0),
              'Legacy-driver model digest: attempts ' + (c['compactionDriver.triggers'] ?? 0) + ' / success ' + (c['compactionDriver.completed'] ?? 0) + ' / no-digestible-segment ' + (c['compactionDriver.code.noop'] ?? 0),
            ]
            const issues = Object.entries(c).filter(([key]) => /(?:failed\.|code\.(?:busy|cancelled)$|backedOff$)/.test(key))
            if (issues.length) lines.push('Error/backoff counters: ' + issues.map(([k, v]) => k + '=' + v).join(', '))
            const recent = snapshot.samples.filter((s) => s.module === 'compression').slice(-6)
            for (const s of recent) {
              lines.push(s.at + ' ' + modeLabel[s.controller] + '/' + ({ check: 'check', prune: 'tool-history cleanup', summary: 'model digest' }[s.stage] ?? s.stage)
                + ': ' + (labels[s.status] ?? ('Failed (' + s.status + ')'))
                + '; estimated tokens ' + tokens(s.before) + ' → ' + tokens(s.after)
                + (s.before && s.after ? ' (change ' + (s.before.totalTokens - s.after.totalTokens) + ')' : '')
                + (s.durationMs !== undefined ? '; took ' + s.durationMs + 'ms' : '')
                + '; model call ' + (s.modelCall === true ? 'yes' : s.modelCall === false ? 'no' : 'unconfirmed'))
            }
            lines.push('Token use / API cost of the summarizer model itself: the host provides no per-call usage, so this plugin does not estimate net billing savings.')
            lines.push('Runtime raw archive: ' + (archive ? JSON.stringify(archive.status(agent?.session)) : 'not mounted'))
            return { kind: 'success', text: lines.join('\n') }
          } catch (err) {
            return { kind: 'error', text: 'token-status failed: ' + (err?.message ?? err) }
          }
        },
      }))
    } catch (err) { ctx.logger?.warn?.('token-status registration failed: %s', err?.message ?? err) }
  })
  return () => {
    active = false
    if (typeof injection === 'function') injection()
    for (const dispose of disposers) if (typeof dispose === 'function') dispose()
    meter.dispose()
  }
}
