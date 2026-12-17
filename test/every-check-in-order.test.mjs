// The two Codex findings on status-mitchind#32 (17.12.2026), held offline.
//   P1: two checks that end before one sync asks are BOTH counted, oldest first.
//   P2: a check's verdict comes from history/<slug>.yml (written by the check), not from summary.json (can lag).
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkEnds, lastCheck, RECENT } from '../scripts/last-check.mjs'
import { decide, pickVerdicts, OPEN_AFTER } from '../scripts/lib/decide.mjs'

const job = (time, conclusion = 'success') => ({ conclusion, steps: [{ completed_at: `2026-12-17T${time}Z` }] })
const at = (time) => Date.parse(`2026-12-17T${time}Z`) / 1000
const api = (listed, attempts) => async (path) => {
  if (path.includes('/workflows/')) {
    const page = Number(path.match(/&page=(\d+)/)[1])
    return { workflow_runs: listed.slice((page - 1) * RECENT, page * RECENT).map((id) => ({ id, run_attempt: 1, conclusion: attempts[id]?.[0]?.conclusion ?? null })) }
  }
  return { jobs: attempts[path.match(/runs\/(\d+)\/attempts\/1\/jobs/)[1]] }
}

test('P1: two checks that ended before the sync asked are both listed, oldest first', async () => {
  const get = api([2, 1], { 1: [job('07:21:00')], 2: [job('07:26:00')] })
  assert.deepEqual(await checkEnds(get, '1'), [at('07:21:00'), at('07:26:00')])
  assert.deepEqual(await checkEnds(get, '2'), [at('07:21:00'), at('07:26:00')])
  assert.equal(await lastCheck(get, '1'), at('07:26:00'))
})

test('P1: a failed or unfinished run adds no check, and one check is listed once', async () => {
  const get = api([3, 2, 1], { 1: [job('07:21:00')], 2: [job('07:26:00', 'failure')], 3: [] })
  assert.deepEqual(await checkEnds(get, '1'), [at('07:21:00')])
})

test('P1: counted in order, two failed checks open the incident although one sync saw both', () => {
  const v = { website: 'down' }
  let state = { website: { down: 0, up: 3, component: 'operational', incident: null, lastResolved: null, check: at('07:16:00') } }
  const opened = []
  for (const check of [at('07:21:00'), at('07:26:00')]) {
    const r = decide(state, v, '2026-12-17T07:27:00Z', { check })
    opened.push(...r.actions.filter((a) => a.type === 'open'))
    state = r.state
  }
  assert.equal(state.website.down, OPEN_AFTER)
  assert.equal(opened.length, 1)
})

test('P1: handing decide() the same checks again (the next sync) counts nothing twice', () => {
  const v = { website: 'down' }
  let state = { website: { down: 0, up: 3, component: 'operational', incident: null, lastResolved: null, check: at('07:16:00') } }
  for (const check of [at('07:21:00')]) state = decide(state, v, '2026-12-17T07:22:00Z', { check }).state
  // the hourly sync lists the same check plus nothing newer
  for (const check of [at('07:16:00'), at('07:21:00')]) state = decide(state, v, '2026-12-17T07:23:00Z', { check }).state
  assert.equal(state.website.down, 1)
})

test('P2: the service\'s own file wins over a summary.json that lags', () => {
  const summary = [{ slug: 'website', status: 'down' }, { slug: 'signin', status: 'up' }, { slug: 'unmapped', status: 'down' }]
  const components = { website: 'c1', signin: 'c2' }
  assert.deepEqual(pickVerdicts(summary, { website: 'up', signin: 'down' }, components), { website: 'up', signin: 'down' })
})

test('P2: summary.json only fills in for a service whose own file names no status', () => {
  const components = { website: 'c1', signin: 'c2', mail: 'c3' }
  assert.deepEqual(pickVerdicts([{ slug: 'signin', status: 'degraded' }], { website: 'up', signin: null }, components), { website: 'up', signin: 'degraded' })
})
