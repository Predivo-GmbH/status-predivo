import test from 'node:test'
import assert from 'node:assert/strict'
import { lastCheck, checkEnd, RECENT } from '../scripts/last-check.mjs'

const job = (time, conclusion = 'success') => ({ conclusion, steps: [{ name: 'Checkout', completed_at: '2026-12-13T00:00:01Z' }, { name: 'Check endpoint status', completed_at: `2026-12-13T${time}Z` }, { name: 'Complete job', completed_at: `2026-12-13T${time}Z` }] })
const at = (time) => Date.parse(`2026-12-13T${time}Z`) / 1000

// listed: run ids as GitHub lists them (newest created first); attempts: the first-attempt jobs of each
const api = (listed, attempts) => async (path) => {
  if (path.includes('/workflows/')) {
    const page = Number(path.match(/&page=(\d+)/)[1])
    return { workflow_runs: listed.slice((page - 1) * RECENT, page * RECENT).map((id) => ({ id, run_attempt: 1, conclusion: attempts[id]?.[0]?.conclusion ?? null })) }
  }
  if (path.endsWith("/attempts/1")) return { conclusion: attempts[path.match(/runs\/(\d+)\//)[1]]?.[0]?.conclusion ?? null, run_started_at: "2026-12-31T00:00:00Z" }
  return { jobs: attempts[path.match(/runs\/(\d+)\/attempts\/1\/jobs/)[1]] }
}

test('the check that ended last counts, not the one created last', async () => {
  const get = api([2, 1], { 1: [job('09:10:00')], 2: [job('09:05:00')] })
  assert.equal(await lastCheck(get), at('09:10:00'))
})

test('every sync of one check gets the same mark, with or without the triggering run', async () => {
  const get = api([1], { 1: [job('09:00:00')] })
  assert.equal(await lastCheck(get, '1'), await lastCheck(get))
})

test('the triggering run counts even before the list shows it', async () => {
  const get = api([1], { 1: [job('09:00:00')], 2: [job('09:05:00')] })
  assert.equal(await lastCheck(get, '2'), at('09:05:00'))
})

test('a first attempt that failed or is still running is no check', async () => {
  const get = api([3, 2, 1], { 1: [job('09:00:00')], 2: [job('09:05:00', 'failure')], 3: [] })
  assert.equal(await lastCheck(get, '2'), at('09:00:00'))
  assert.equal(checkEnd([job('09:05:00', null)]), 0)
})

test('after many failed checks the last successful one is still found, and an old trigger does not hide it', async () => {
  const failed = Array.from({ length: RECENT }, (_, i) => 10 + i)
  const attempts = { 1: [job('07:00:00')], 2: [job('08:00:00')] }
  for (const id of failed) attempts[id] = [job('09:00:00', 'failure')]
  const get = api([...failed, 2, 1], attempts)
  assert.equal(await lastCheck(get), at('08:00:00'))
  assert.equal(await lastCheck(get, '1'), at('08:00:00'))
})

test('a check that ended later is found just past a page boundary', async () => {
  const failed = Array.from({ length: RECENT - 1 }, (_, i) => 10 + i)
  const attempts = { 1: [job('09:10:00')], 2: [job('09:05:00')] }
  for (const id of failed) attempts[id] = [job('09:00:00', 'failure')]
  assert.equal(await lastCheck(api([...failed, 2, 1], attempts)), at('09:10:00'))
})

test('a re-run run is judged by its first attempt, whatever the list says now', async () => {
  const get = async (path) => (path.includes('/workflows/')
    ? { workflow_runs: path.endsWith('page=1') ? [{ id: 1, run_attempt: 2, conclusion: 'failure' }] : [] }
    : { jobs: [job('09:00:00')] })
  assert.equal(await lastCheck(get), at('09:00:00'))
})

test('no successful check stops the sync', async () => {
  await assert.rejects(lastCheck(api([1], { 1: [job('09:00:00', 'failure')] })), /no successful/)
})
