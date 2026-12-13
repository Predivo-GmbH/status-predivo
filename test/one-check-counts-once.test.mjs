// 13.12.2026: two syncs read one failed check 20 s apart, counted it as two and emailed subscribers about an
// outage that was already over.
import test from 'node:test'
import assert from 'node:assert/strict'
import { decide, undoAction } from '../scripts/lib/decide.mjs'

const T = (m) => new Date(Date.parse('2026-12-13T09:00:00Z') + m * 60000).toISOString()
const types = (r) => r.actions.map((a) => a.type).filter((t) => t !== 'component')

test('the same check read twice opens nothing', () => {
  const a = decide({}, { email: 'down' }, T(29), { check: 100 })
  const b = decide(a.state, { email: 'down' }, T(30), { check: 100 })
  assert.deepEqual(types(b), [])
  assert.equal(b.state.email.down, 1)
})

test('two different failed checks still open the incident', () => {
  const a = decide({}, { email: 'down' }, T(0), { check: 100 })
  assert.deepEqual(types(decide(a.state, { email: 'down' }, T(5), { check: 101 })), ['open'])
})

test('a record from before this rule takes over the mark without counting again', () => {
  const old = { email: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null } }
  const a = decide(old, { email: 'down' }, T(0), { check: 100 })
  assert.deepEqual(types(a), [])
  assert.deepEqual(types(decide(a.state, { email: 'down' }, T(5), { check: 101 })), ['open'])
})

test('a recovery read while taking over the mark ends the failure streak', () => {
  const old = { email: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null } }
  const a = decide(old, { email: 'up' }, T(0), { check: 100 })
  assert.deepEqual(types(decide(a.state, { email: 'down' }, T(5), { check: 101 })), [])
})

test('results older than the ones counted change nothing', () => {
  const a = decide({}, { email: 'down' }, T(0), { check: 100 })
  const b = decide(a.state, { email: 'up' }, T(1), { check: 99 })
  assert.deepEqual(b.state, a.state)
})

test('a new verdict counts even while taking over the mark', () => {
  const old = { email: { down: 0, up: 5, component: 'operational', incident: null, lastResolved: null } }
  const a = decide(old, { email: 'down' }, T(0), { check: 100 })
  assert.deepEqual(types(decide(a.state, { email: 'down' }, T(5), { check: 101 })), ['open'])
})

test('a repeated read still posts the "still working" line', () => {
  let s = decide({}, { email: 'down' }, T(0), { check: 1 }).state
  s = decide(s, { email: 'down' }, T(5), { check: 2 }).state
  s.email.incident.id = 'x'
  assert.deepEqual(types(decide(s, { email: 'down' }, T(70), { check: 2 })), ['still'])
})

test('without a check nothing is counted, and the "still working" line is still posted', () => {
  let s = decide({}, { email: 'down' }, T(0), { check: 1 }).state
  s = decide(s, { email: 'down' }, T(5), { check: 2 }).state
  s.email.incident.id = 'x'
  const r = decide(s, { email: 'down' }, T(70), { check: 0 })
  assert.deepEqual(types(r), ['still'])
  assert.equal(r.state.email.down, 2)
  assert.deepEqual(decide({}, { email: 'down' }, T(0), { check: 0 }).state, {})
})

test('without a check an unconfirmed recovery changes nothing public', () => {
  let s = decide({}, { email: 'down' }, T(0), { check: 1 }).state
  s = decide(s, { email: 'down' }, T(5), { check: 2 }).state
  s.email.incident.id = 'x'
  const r = decide(s, { email: 'up' }, T(10), { check: 0 })
  assert.deepEqual(r.actions, [])
  assert.deepEqual(r.state, s)
})

test('a failed public action is retried without waiting for another check', () => {
  const one = decide({}, { email: 'down' }, T(0), { check: 1 }).state
  const two = decide(one, { email: 'down' }, T(5), { check: 2 }).state
  const kept = { email: undoAction(one.email, two.email) }
  assert.deepEqual(types(decide(kept, { email: 'down' }, T(6), { check: 2 })), ['open'])
})

