// The two Codex findings on status-mitchind#32 (17.12.2026), held offline.
//   P1: two checks that end before one sync asks are BOTH counted, oldest first.
//   P2: a check's verdict comes from history/<slug>.yml (written by the check), not from summary.json (can lag).
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkEnds, lastCheck, oldestMark, RECENT } from '../scripts/last-check.mjs'
import { decide, pickVerdicts, plan, breakGaps, breakMissing, OPEN_AFTER, CONTENT_HOLD_MIN } from '../scripts/lib/decide.mjs'

const job = (time, conclusion = 'success') => ({ conclusion, steps: [{ name: 'Check endpoint status', completed_at: `2026-12-17T${time}Z` }, { name: 'Complete job', completed_at: `2026-12-17T${time}Z` }] })
const at = (time) => Date.parse(`2026-12-17T${time}Z`) / 1000
const api = (listed, attempts) => async (path) => {
  if (path.includes('/workflows/')) {
    const page = Number(path.match(/&page=(\d+)/)[1])
    return { workflow_runs: listed.slice((page - 1) * RECENT, page * RECENT).map((id) => ({ id, run_attempt: 1, conclusion: attempts[id]?.[0]?.conclusion ?? null })) }
  }
  // the first attempt's own record (asked when its job data names no outcome): not finished, started late
  if (path.endsWith('/attempts/1')) return { conclusion: attempts[path.match(/runs\/(\d+)\//)[1]]?.[0]?.conclusion ?? null, run_started_at: '2026-12-31T00:00:00Z' }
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

// ---- the second Codex review of #32 (head c0319d7e) ----

test('a record without a check mark takes only the latest check of a batch (no replay of what it may have counted)', () => {
  const legacy = { website: { down: 2, up: 0, component: 'major_outage', incident: { id: 'i1', status: 'investigating' }, lastResolved: null } }
  const p = plan(legacy, [at('07:00:00'), at('07:05:00'), at('07:10:00')], '2026-12-17T07:11:00Z')
  assert.deepEqual(p, [{ check: at('07:10:00'), at: '2026-12-17T07:11:00Z', replay: false }])
})

test('older checks are catch-up, only the latest is judged in full', () => {
  const marked = { website: { down: 0, up: 1, check: at('06:55:00') } }
  const p = plan(marked, [at('07:05:00'), at('07:00:00')], '2026-12-17T07:11:00Z')
  assert.deepEqual(p, [
    { check: at('07:00:00'), at: '2026-12-17T07:11:00Z', replay: true },
    { check: at('07:05:00'), at: '2026-12-17T07:11:00Z', replay: false },
  ])
})

test('a catch-up check only counts: no action, no colour, no hold, even against an open incident', () => {
  const s = { website: { down: 0, up: 0, component: 'major_outage', incident: { id: 'i1', status: 'investigating', lastPostAt: '2026-12-17T05:00:00Z' }, lastResolved: null, check: at('07:00:00') } }
  const r = decide(s, { website: 'up' }, '2026-12-17T07:11:00Z', { check: at('07:05:00'), replay: true, content: { website: true } })
  assert.deepEqual(r.actions, [])
  assert.equal(r.state.website.up, 1)
  assert.equal(r.state.website.incident.status, 'investigating')
  assert.equal(r.state.website.component, 'major_outage')
})

test('a retired service without a mark does not stop catch-up for the mapped ones', () => {
  const p = plan({ website: { check: at('07:00:00') }, retired: { down: 1 } }, [at('07:05:00'), at('07:10:00')], 'now', { website: 'c1' })
  assert.equal(p.length, 2)
})

test('a streak is not carried across checks nobody read', () => {
  const s = { website: { down: 1, up: 0, check: at('06:00:00') }, signin: { down: 1, up: 0, check: at('07:05:00') } }
  const r = breakGaps(s, [at('07:05:00'), at('07:10:00')], { website: 'a', signin: 'b' })
  assert.equal(r.website.down, 0) // its mark was not in what was read: start again
  assert.equal(r.signin.down, 1) // its mark was read: the streak holds
})

test('a catch-up snapshot without a verdict for a service breaks its streak', () => {
  const r = breakMissing({ website: { down: 1, up: 0, check: 5 }, signin: { down: 1, up: 0, check: 5 }, api: { down: 1, up: 0, check: 9 } }, { signin: 'down' }, { website: 'a', signin: 'b', api: 'c' }, 7)
  assert.equal(r.website.check, 7) // its mark moves on
  assert.equal(r.api.down, 1) // already counted past this snapshot: untouched
  assert.equal(r.website.down, 0)
  assert.equal(r.signin.down, 1)
})

test('a held content failure already counted is not re-judged later: the recovery only ends the hold', () => {
  // held since 10:00, last counted down at 10:25, recovered at 10:29, the sync runs at 10:31
  const t = (hm) => Date.parse('2026-12-17T' + hm + ':00Z') / 1000
  let state = { website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null, held: { since: '2026-12-17T10:00:00Z' }, check: t('10:25') } }
  const actions = []
  const steps = [{ check: t('10:25'), v: 'down' }, { check: t('10:29'), v: 'up' }]
  for (const [i, p] of plan(state, steps.map((s) => s.check), '2026-12-17T10:31:00Z').entries()) {
    const r = decide(state, { website: steps[i].v }, p.at, { check: p.check, replay: p.replay, content: steps[i].v === 'down' ? { website: true } : {} })
    actions.push(...r.actions); state = r.state
  }
  assert.ok(CONTENT_HOLD_MIN <= 31)
  assert.deepEqual(actions.filter((a) => a.type !== 'component'), [])
  assert.equal(state.website.incident, null)
})

test('a catch-up check already counted changes nothing at all', () => {
  const s = { website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null, check: at('07:21:00') } }
  const r = decide(s, { website: 'down' }, '2026-12-17T07:21:00.000Z', { check: at('07:21:00'), replay: true })
  assert.deepEqual(r.state, s)
  assert.deepEqual(r.actions, [])
})

test('missed syncs: pages are read back until the stored mark is covered', async () => {
  const hms = (iso) => new Date(iso).toISOString().slice(11, 19)
  // 20 successful checks newer than the mark, 5 minutes apart, newest created first; 10 older ones behind them
  const ids = Array.from({ length: 20 }, (_, i) => 100 - i)
  const attempts = Object.fromEntries(ids.map((id, i) => [id, [job(hms(Date.parse('2026-12-17T09:00:00Z') - i * 300000))]]))
  const mark = at('07:20:00')
  const older = Array.from({ length: 10 }, (_, i) => 50 - i)
  for (const [i, id] of older.entries()) attempts[id] = [job(hms(Date.parse('2026-12-17T07:20:00Z') - i * 300000))]
  const ends = await checkEnds(api([...ids, ...older], attempts), undefined, mark)
  assert.equal(ends.length, 21) // all 20 newer ones plus the mark itself, nothing older
  assert.equal(ends[0], mark)
  assert.ok(ends.length > 2 * RECENT)
})

test('the oldest mark ignores unmapped services and is 0 while any record has none', () => {
  assert.equal(oldestMark({ website: { check: 5 }, signin: { check: 3 }, old: { check: 1 } }, { website: 'a', signin: 'b' }), 3)
  assert.equal(oldestMark({ website: { check: 5 }, signin: {} }, { website: 'a', signin: 'b' }), 0)
  assert.equal(oldestMark({}, { website: 'a' }), 0)
})

test('every script parses (incident-sync.mjs is not imported by any test, so a syntax error would only show on GitHub)', async () => {
  const { spawnSync } = await import('node:child_process')
  for (const f of ['scripts/incident-sync.mjs', 'scripts/last-check.mjs', 'scripts/post-update.mjs']) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
    assert.equal(r.status, 0, f + ': ' + r.stderr)
  }
})

test('a successful check with no end time stops the sync instead of being dropped', async () => {
  const get = api([2, 1], { 1: [job('07:21:00')], 2: [{ conclusion: 'success', steps: [{ completed_at: null }] }] })
  await assert.rejects(checkEnds(get), /no end time/)
})

test('breaking a streak also ends a content hold', () => {
  const r = breakMissing({ website: { down: 1, up: 0, check: 5, held: { since: 'x' } } }, {}, { website: 'a' }, 7)
  assert.equal(r.website.held, undefined)
  const g = breakGaps({ website: { down: 1, up: 0, check: 1, held: { since: 'x' } } }, [5, 7], { website: 'a' })
  assert.equal(g.website.held, undefined)
})

// Sixth Codex review of status-mitchind#32 (17.12.2026, head 466be099): three P2 findings.
test('R6-1: a check is never marked by a step before the check (checkout time alone stops the sync)', async () => {
  const early = { conclusion: 'success', steps: [{ name: 'Checkout', completed_at: '2026-12-17T07:20:00Z' }, { name: 'Check endpoint status', completed_at: null }] }
  const get = api([2, 1], { 1: [job('07:21:00')], 2: [early] })
  await assert.rejects(checkEnds(get), /no end time/)
  const later = { conclusion: 'success', steps: [{ name: 'Checkout', completed_at: '2026-12-17T07:20:00Z' }, { name: 'Check endpoint status', completed_at: '2026-12-17T07:26:00Z' }, { name: 'Post Checkout', completed_at: '2026-12-17T07:26:05Z' }, { name: 'Complete job', completed_at: '2026-12-17T07:26:05Z' }] }
  // the last step from the check step on, as since 13.12 (stored marks stay the same)
  assert.deepEqual(await checkEnds(api([2, 1], { 1: [job('07:21:00')], 2: [later] })), [at('07:21:00'), at('07:26:05')])
  // a later step without its end yet: no end, the sync stops (the next read would give the same check a new mark)
  const partial = { conclusion: 'success', steps: [{ name: 'Check endpoint status', completed_at: '2026-12-17T07:26:00Z' }, { name: 'Post Checkout', completed_at: null }] }
  await assert.rejects(checkEnds(api([2, 1], { 1: [job('07:21:00')], 2: [partial] })), /no end time/)
})

test('R8-2: a run the list still shows as running is read, and a lagging one that already succeeded counts', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 3, run_attempt: 1, conclusion: 'success' }, { id: 2, run_attempt: 1, conclusion: null }, { id: 1, run_attempt: 1, conclusion: 'success' }] }
    return { jobs: [job(path.includes('/runs/3/') ? '07:31:00' : path.includes('/runs/2/') ? '07:26:00' : '07:21:00')] }
  }
  assert.deepEqual(await checkEnds(get), [at('07:21:00'), at('07:26:00'), at('07:31:00')])
  // really still running, with a newer finished check: the sync stops
  const running = async (path) => path.includes('/workflows/') ? (await get(path)) : path.endsWith('/attempts/1') ? { conclusion: null, run_started_at: '2026-12-17T07:22:00Z' } : { jobs: path.includes('/runs/2/') ? [{ conclusion: null, steps: [] }] : (await get(path)).jobs }
  await assert.rejects(checkEnds(running), /not finished/)
})

test('R8-3: failures that ended before the incident was resolved do not count toward reopening it', () => {
  const state = { website: { down: 0, up: 1, component: 'operational', incident: null, lastResolved: { id: 'i1', at: '2026-12-17T07:04:00Z' }, check: at('07:00:00') } }
  let s = decide(state, { website: 'down' }, '2026-12-17T07:05:00Z', { check: at('07:02:00'), replay: true }).state
  const r = decide(s, { website: 'down' }, '2026-12-17T07:05:00Z', { check: at('07:03:00') })
  assert.equal(r.state.website.down, 0)
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'))
  // a failure after the resolution counts as usual
  assert.equal(decide(r.state, { website: 'down' }, '2026-12-17T07:10:00Z', { check: at('07:06:00') }).state.website.down, 1)
})

test('R8-1: the trigger known as a successful first attempt keeps that when the list shows a later attempt', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 9, run_attempt: 2, conclusion: 'success' }, { id: 1, run_attempt: 1, conclusion: 'success' }] }
    if (path.endsWith('/attempts/1')) return { conclusion: 'failure' }
    return { jobs: path.includes('/runs/9/') ? [] : [job('07:21:00')] }
  }
  await assert.rejects(checkEnds(get, '9', 0, true), /no end time/)
})

// Seventh Codex review (17.12.2026, head f6d3fec0).
test('R7-1: a triggering run already in the list is read once, so it can never give two checks', async () => {
  let reads = 0
  const answers = [[job('09:05:00')], [{ conclusion: 'success', steps: [{ name: 'Check endpoint status', completed_at: '2026-12-17T09:05:00Z' }, { name: 'Post Checkout', completed_at: '2026-12-17T09:05:05Z' }] }]]
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 7, run_attempt: 1, conclusion: 'success' }] }
    return { jobs: answers[Math.min(reads++, 1)] }
  }
  assert.deepEqual(await checkEnds(get, '7'), [at('09:05:00')])
  assert.equal(reads, 1)
})

test('R7-2: a trigger the workflow event names as a successful first attempt must have an end', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 1, run_attempt: 1, conclusion: 'success' }] }
    if (path.endsWith('/attempts/1')) return { conclusion: 'failure' }
    return { jobs: path.includes('/runs/9/') ? [] : [job('07:21:00')] }
  }
  await assert.rejects(checkEnds(get, '9', 0, true), /no end time/)
  assert.deepEqual(await checkEnds(get, '9', 0, false), [at('07:21:00')]) // a trigger not known as successful
})

test('R7-3: a re-run trigger older than every listed check is left out (it would bridge unread checks)', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 402, run_attempt: 1, conclusion: 'success' }] }
    return { jobs: path.includes('/runs/402/') ? [job('12:00:00')] : [job('07:00:00')] }
  }
  assert.deepEqual(await checkEnds(get, '1', at('07:00:00')), [at('12:00:00')])
  // with its run number too: left out before its predecessor is asked for (eleventh Codex review)
  assert.deepEqual(await checkEnds(get, '1', at('07:00:00'), true, 5), [at('12:00:00')])
})

test('R7-4: a service without a component id gives no verdict', () => {
  assert.deepEqual(pickVerdicts([{ slug: 'website', status: 'up' }, { slug: 'signin', status: 'down' }], {}, { website: 'c1', signin: '' }), { website: 'up' })
})

test('R6-2: a run listed as a successful first attempt whose job data names no successful job stops the sync', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 2, run_attempt: 1, conclusion: 'success' }, { id: 1, run_attempt: 1, conclusion: 'success' }] }
    return { jobs: path.includes('/runs/2/') ? [{ conclusion: null, steps: [] }] : [job('07:21:00')] }
  }
  await assert.rejects(checkEnds(get), /no end time/)
})

test('R6-3: a legacy record does not carry its streak or hold across checks the plan discards', () => {
  const components = { website: 'a' }
  const state = { website: { down: 2, up: 0, component: 'operational', incident: null, lastResolved: null, held: { since: '2026-12-17T10:00:00Z' } } }
  const read = [at('10:10:00'), at('10:35:00')] // 10:10 a recovery, 10:35 a content failure
  const planned = plan(state, read, '2026-12-17T10:36:00Z', components)
  assert.deepEqual(planned.map((p) => p.check), [at('10:35:00')])
  const counted = breakGaps(state, planned.map((p) => p.check), components, read)
  assert.deepEqual([counted.website.down, counted.website.up, counted.website.held, counted.website.check], [0, 0, undefined, at('10:10:00')])
  const r = decide(counted, { website: 'down' }, '2026-12-17T10:36:00Z', { check: at('10:35:00'), content: { website: true } })
  assert.equal(r.state.website.down, 1)
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'), JSON.stringify(r.actions))
  // without discarded checks a legacy record is left as it is
  assert.deepEqual(breakGaps(state, [at('10:35:00')], components, [at('10:35:00')]), state)
})

// Ninth Codex review (17.12.2026, heads 8d3987aa / a366a4ff / 1eb7972e).
test('R9-1: a failure from before a resolution starts no hold and opens nothing', () => {
  const state = { website: { down: 0, up: 0, component: 'operational', incident: null, lastResolved: { id: 'i1', at: '2026-12-17T07:04:00Z' }, check: at('07:00:00') } }
  const r = decide(state, { website: 'down' }, '2026-12-17T07:05:00Z', { check: at('07:03:00'), content: { website: true } })
  assert.equal(r.state.website.down, 0)
  assert.equal(r.state.website.held, undefined)
  assert.deepEqual(r.actions.filter((a) => a.type !== 'component'), [])
})

test('R9-2: a step list without its last step gives no end, so one check never gets two marks', async () => {
  const short = { conclusion: 'success', steps: [{ name: 'Check endpoint status', completed_at: '2026-12-17T09:05:00Z' }] }
  await assert.rejects(checkEnds(api([2, 1], { 1: [job('07:21:00')], 2: [short] })), /no end time/)
  const full = { conclusion: 'success', steps: [{ name: 'Check endpoint status', completed_at: '2026-12-17T09:05:00Z' }, { name: 'Post Checkout', completed_at: '2026-12-17T09:05:05Z' }, { name: 'Complete job', completed_at: '2026-12-17T09:05:05Z' }] }
  assert.deepEqual(await checkEnds(api([2, 1], { 1: [job('07:21:00')], 2: [full] })), [at('07:21:00'), at('09:05:05')])
})

test('R9-3: an unfinished run is ordered by when it started, not by its id', async () => {
  // run 3 started at 07:22 and still shows no result; run 2 ended at 07:31: run 3 may have ended first, so the sync stops
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 3, run_attempt: 1, conclusion: null }, { id: 2, run_attempt: 1, conclusion: 'success' }, { id: 1, run_attempt: 1, conclusion: 'success' }] }
    if (path.endsWith('/attempts/1')) return { conclusion: null, run_started_at: '2026-12-17T07:22:00Z' }
    return { jobs: path.includes('/runs/3/') ? [] : [job(path.includes('/runs/2/') ? '07:31:00' : '07:21:00')] }
  }
  await assert.rejects(checkEnds(get), /not finished/)
  // started after the newest check ended: it cannot hide an older result, so the checks count
  const later = async (path) => path.endsWith('/attempts/1') ? { conclusion: null, run_started_at: '2026-12-17T07:32:00Z' } : get(path)
  assert.deepEqual(await checkEnds(later), [at('07:21:00'), at('07:31:00')])
})

test('R9-4: a re-run whose first attempt has no job data is checked through the first attempt itself', async () => {
  const list = async (path, first) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 3, run_attempt: 1, conclusion: 'success' }, { id: 2, run_attempt: 2, conclusion: 'success' }, { id: 1, run_attempt: 1, conclusion: 'success' }] }
    if (path.endsWith('/attempts/1')) return first
    return { jobs: path.includes('/runs/2/') ? [] : [job(path.includes('/runs/3/') ? '07:31:00' : '07:21:00')] }
  }
  await assert.rejects(checkEnds((p) => list(p, { conclusion: 'success' })), /no end time/)
  assert.deepEqual(await checkEnds((p) => list(p, { conclusion: 'failure' })), [at('07:21:00'), at('07:31:00')])
})

test('R9-5: a trigger the list does not show yet may not jump over runs the list does not show either', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 1, run_number: 10, run_attempt: 1, conclusion: 'success' }] }
    return { jobs: [job(path.includes('/runs/3/') ? '07:31:00' : '07:21:00')] }
  }
  await assert.rejects(checkEnds(get, '3', 0, true, 12), /not listed yet/)
  assert.deepEqual(await checkEnds(get, '3', 0, true, 11), [at('07:21:00'), at('07:31:00')])
})

// Found in our own review of round 9 (17.12.2026): Uptime CI runs one at a time and a check can outlast the
// 5-minute schedule in an outage, so the next run is created (and GitHub calls it "started") before the check
// before it ends. Its job's own start decides, and a run whose job has not begun holds no result yet.
test('R10-1: a run queued behind the check before it does not stop the sync', async () => {
  const list = (first, jobs3) => async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 3, run_attempt: 1, conclusion: null }, { id: 2, run_attempt: 1, conclusion: 'success' }] }
    if (path.endsWith('/attempts/1')) return first
    return { jobs: path.includes('/runs/3/') ? jobs3 : [job('07:31:00')] }
  }
  // created at 07:30 while run 2 still ran, waiting for it: nothing has begun
  assert.deepEqual(await checkEnds(list({ status: 'queued', conclusion: null, run_started_at: '2026-12-17T07:30:00Z' }, [])), [at('07:31:00')])
  // its job began after run 2's check ended
  const begun = [{ status: 'in_progress', conclusion: null, started_at: '2026-12-17T07:31:10Z', steps: [] }]
  assert.deepEqual(await checkEnds(list({ status: 'in_progress', conclusion: null, run_started_at: '2026-12-17T07:30:00Z' }, begun)), [at('07:31:00')])
  // its job began before run 2's check ended: it may hold an older result, so the sync stops
  const early = [{ status: 'in_progress', conclusion: null, started_at: '2026-12-17T07:30:30Z', steps: [] }]
  await assert.rejects(checkEnds(list({ status: 'in_progress', conclusion: null, run_started_at: '2026-12-17T07:30:00Z' }, early)), /not finished/)
})

test('R10-2: a higher run number listed does not stand in for the run just before an unlisted trigger', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 13, run_number: 13, run_attempt: 1, conclusion: 'cancelled' }, { id: 10, run_number: 10, run_attempt: 1, conclusion: 'success' }] }
    return { jobs: [job(path.includes('/runs/12/') ? '07:31:00' : '07:21:00')] }
  }
  await assert.rejects(checkEnds(get, '12', 0, true, 12), /not listed yet/)
})

test('R10-3: a failure from before its own resolution does not end another service\'s content hold', () => {
  const state = {
    website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null, check: at('07:00:00'), held: { since: '2026-12-17T07:00:00Z' } },
    email: { down: 0, up: 0, component: 'operational', incident: null, lastResolved: { id: 'i1', at: '2026-12-17T07:06:00Z' }, check: at('07:00:00') },
  }
  const r = decide(state, { website: 'down', email: 'down' }, '2026-12-17T07:06:30Z', { check: at('07:05:00'), content: { website: true } })
  assert.ok(r.actions.some((a) => a.type === 'hold' && a.slug === 'website'), JSON.stringify(r.actions))
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'))
})

test('R10-4: a run number missing above the mark: only the checks after it are handed on (the streak starts again)', async () => {
  const runs = [{ id: 12, run_number: 12, run_attempt: 1, conclusion: 'success' }, { id: 10, run_number: 10, run_attempt: 1, conclusion: 'success' }, { id: 9, run_number: 9, run_attempt: 1, conclusion: 'success' }]
  const ends = { 12: '07:31:00', 10: '07:21:00', 9: '07:16:00' }
  const get = async (path) => path.includes('/workflows/') ? { workflow_runs: runs } : { jobs: [job(ends[path.match(/runs\/(\d+)\//)[1]])] }
  assert.deepEqual(await checkEnds(get, '', at('07:16:00')), [at('07:31:00')])
  // the stored mark (07:16) is not among them, so breakGaps starts that service's streak again
  const s = breakGaps({ website: { down: 1, up: 0, check: at('07:16:00') } }, [at('07:31:00')], { website: 'c1' })
  assert.equal(s.website.down, 0)
  // no number missing: every check after the mark is handed on
  const whole = async (path) => path.includes('/workflows/') ? { workflow_runs: [{ id: 11, run_number: 11, run_attempt: 1, conclusion: 'failure' }, ...runs] } : get(path)
  assert.deepEqual(await checkEnds(whole, '', at('07:16:00')), [at('07:16:00'), at('07:21:00'), at('07:31:00')])
  // a gap below the mark is already behind us
  const low = [{ id: 12, run_number: 12, run_attempt: 1, conclusion: 'success' }, { id: 11, run_number: 11, run_attempt: 1, conclusion: 'success' }, { id: 9, run_number: 9, run_attempt: 1, conclusion: 'success' }]
  const lowEnds = { 12: '07:31:00', 11: '07:26:00', 9: '07:16:00' }
  const below = async (path) => path.includes('/workflows/') ? { workflow_runs: low } : { jobs: [job(lowEnds[path.match(/runs\/(\d+)\//)[1]])] }
  assert.deepEqual(await checkEnds(below, '', at('07:26:00')), [at('07:26:00'), at('07:31:00')])
})

test('R10-5: a stored streak the check\'s own file contradicts at the mark restarts there (no open on one failure)', () => {
  const state = { website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null, check: 100 } }
  let s = decide(state, { website: 'up' }, '2026-12-17T07:05:00Z', { check: 100, replay: true }).state
  assert.equal(s.website.down, 0)
  assert.equal(s.website.up, 1)
  const r = decide(s, { website: 'down' }, '2026-12-17T07:05:00Z', { check: 200 })
  assert.equal(r.state.website.down, 1)
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'))
  // the same verdict as the stored streak changes nothing
  const same = decide(state, { website: 'down' }, '2026-12-17T07:05:00Z', { check: 100, replay: true }).state
  assert.equal(same.website.down, 1)
})

// Eleventh Codex review (17.12.2026, heads 65141150 / 342fb2a1 / b0cc634f).
const numbered = (runs, ends) => async (path) => path.includes('/workflows/')
  ? { workflow_runs: runs.map((n) => ({ id: n, run_number: n, run_attempt: 1, conclusion: 'success' })) }
  : { jobs: [job(ends[path.match(/runs\/(\d+)\//)[1]])] }

test('R11-1: across a missing run only the latest check BY END is handed on (no open on two failures a recovery split)', async () => {
  // mark at #9; #11 missing; #12 ended down at 07:26, #10 ended up at 07:31, #13 ended down at 07:36
  const ends = { 9: '07:16:00', 10: '07:31:00', 12: '07:26:00', 13: '07:36:00' }
  const info = {}
  assert.deepEqual(await checkEnds(numbered([13, 12, 10, 9], ends), '', at('07:16:00'), false, 0, info), [at('07:36:00')])
  assert.deepEqual(info.skipped, [at('07:16:00'), at('07:26:00'), at('07:31:00')])
  const components = { website: 'c1' }
  const state = { website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null, check: at('07:16:00') } }
  const counted = breakGaps(state, [at('07:36:00')], components, [at('07:36:00'), ...info.skipped])
  const r = decide(counted, { website: 'down' }, '2026-12-17T07:37:00Z', { check: at('07:36:00') })
  assert.equal(r.state.website.down, 1)
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'), JSON.stringify(r.actions))
})

test('R11-2: a missing run after the last success does not stop the hourly retry', async () => {
  // #10 the last success, #11 on another branch, #12 failed
  const get = async (path) => path.includes('/workflows/')
    ? { workflow_runs: [{ id: 12, run_number: 12, run_attempt: 1, conclusion: 'failure' }, { id: 10, run_number: 10, run_attempt: 1, conclusion: 'success' }] }
    : { jobs: [job('07:21:00')] }
  assert.deepEqual(await checkEnds(get, '', at('07:21:00')), [at('07:21:00')])
})

test('R11-3: a record without a mark restarts past the checks a missing run left out', async () => {
  const ends = { 9: '07:16:00', 10: '07:21:00', 12: '07:31:00' }
  const info = {}
  const ats = await checkEnds(numbered([12, 10, 9], ends), '', 0, false, 0, info)
  assert.deepEqual(ats, [at('07:31:00')])
  const components = { website: 'c1' }
  const state = { website: { down: 2, up: 0, component: 'operational', incident: null, lastResolved: null, held: { since: '2026-12-17T07:00:00Z' } } }
  const counted = breakGaps(state, ats, components, [...ats, ...info.skipped])
  assert.deepEqual([counted.website.down, counted.website.up, counted.website.held, counted.website.check], [0, 0, undefined, at('07:21:00')])
})

test('R11-4: the mark re-read never counts a failure from before the resolution', () => {
  const state = { website: { down: 0, up: 1, component: 'operational', incident: null, lastResolved: { id: 'i1', at: '2026-12-17T07:10:00Z' }, check: at('07:05:00') } }
  const s = decide(state, { website: 'down' }, '2026-12-17T07:12:00Z', { check: at('07:05:00'), replay: true }).state
  assert.equal(s.website.down, 0)
  const r = decide(s, { website: 'down' }, '2026-12-17T07:16:00Z', { check: at('07:15:00') })
  assert.equal(r.state.website.down, 1)
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'), JSON.stringify(r.actions))
})

test('R11-5: a trigger number without a trigger is not a run the list missed', async () => {
  const ends = { 9: '07:16:00', 10: '07:21:00' }
  assert.deepEqual(await checkEnds(numbered([10, 9], ends), '', at('07:16:00'), false, 12), [at('07:16:00'), at('07:21:00')])
})

// Twelfth Codex review (17.12.2026, heads 7f691087 / 97b8451a / c738e4de).
test('R12-1: a missing run is found from the stored mark\'s own run, even when an older-numbered run ended first', async () => {
  // #12 ended before #10; #10 is the stored mark; #11 is missing; #13 ended after
  const ends = { 12: '07:16:00', 10: '07:21:00', 13: '07:31:00' }
  assert.deepEqual(await checkEnds(numbered([13, 12, 10], ends), '', at('07:21:00')), [at('07:31:00')])
})

test('R12-2: a check that ended after the mark but was created before it lowers where the scan starts', async () => {
  // #12 is the stored mark; #10 ended after it; #11 is missing; #13 ended last
  const ends = { 12: '07:16:00', 10: '07:21:00', 13: '07:31:00' }
  const info = {}
  assert.deepEqual(await checkEnds(numbered([13, 12, 10], ends), '', at('07:16:00'), false, 0, info), [at('07:31:00')])
  assert.deepEqual(info.skipped, [at('07:16:00'), at('07:21:00')])
  // no number missing: both checks after the mark are handed on
  const whole = { ...ends, 11: '07:26:00' }
  assert.deepEqual(await checkEnds(numbered([13, 12, 11, 10], whole), '', at('07:16:00')), [at('07:16:00'), at('07:21:00'), at('07:26:00'), at('07:31:00')])
})

test('R12-3: an old re-run left out makes no gap', async () => {
  const get = async (path) => path.includes('/workflows/')
    ? { workflow_runs: [{ id: 402, run_number: 402, run_attempt: 1, conclusion: 'success' }, { id: 401, run_number: 401, run_attempt: 1, conclusion: 'success' }] }
    : { jobs: [job(path.includes('/runs/402/') ? '07:21:00' : path.includes('/runs/401/') ? '07:16:00' : '06:00:00')] }
  assert.deepEqual(await checkEnds(get, '1', 0, true, 1), [at('07:16:00'), at('07:21:00')])
})

test('R12-4: a job that says it is queued has not begun, even when its run already says in_progress', async () => {
  const get = async (path) => {
    if (path.includes('/workflows/')) return { workflow_runs: [{ id: 3, run_attempt: 1, conclusion: null }, { id: 2, run_attempt: 1, conclusion: 'success' }] }
    if (path.endsWith('/attempts/1')) return { status: 'in_progress', conclusion: null, run_started_at: '2026-12-17T07:30:00Z' }
    return { jobs: path.includes('/runs/3/') ? [{ status: 'queued', conclusion: null, steps: [] }] : [job('07:31:00')] }
  }
  assert.deepEqual(await checkEnds(get), [at('07:31:00')])
})
