// 13.12.2026: two syncs read one failed check 20 s apart, counted it as two and emailed subscribers about an
// outage that was already over. And the review of the e-mail incident could not be posted: the workflow did
// not offer the service.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { decide, undoAction } from '../scripts/lib/decide.mjs'

const T = (m) => new Date(Date.parse('2026-12-13T09:00:00Z') + m * 60000).toISOString()
const types = (r) => r.actions.map((a) => a.type).filter((t) => t !== 'component')

test('a second sync of the same result (schedule, manual) opens nothing', () => {
  const a = decide({}, { email: 'down' }, T(29), { fresh: true })
  const b = decide(a.state, { email: 'down' }, T(30), { fresh: false })
  assert.deepEqual(types(b), [])
  assert.equal(b.state.email.down, 1)
})

test('two finished Uptime runs with a failed check still open the incident', () => {
  const a = decide({}, { email: 'down' }, T(0), { fresh: true })
  const b = decide(a.state, { email: 'down' }, T(5), { fresh: true })
  assert.deepEqual(types(b), ['open'])
})

test('without the Uptime trigger the hourly safety net still counts and opens', () => {
  const a = decide({}, { email: 'down' }, T(0), { fresh: false })
  const b = decide(a.state, { email: 'down' }, T(60), { fresh: false })
  assert.deepEqual(types(b), ['open'])
})

test('a sync that counts nothing still posts the "still working" line', () => {
  let s = decide({}, { email: 'down' }, T(0)).state
  s = decide(s, { email: 'down' }, T(5)).state
  s.email.incident.id = 'x'
  s.email.countedAt = T(50)
  assert.deepEqual(types(decide(s, { email: 'down' }, T(70), { fresh: false })), ['still'])
})

test('a recovery seen by an uncounted sync ends the failure streak', () => {
  let s = decide({}, { email: 'down' }, T(0)).state
  s = decide(s, { email: 'up' }, T(2), { fresh: false }).state
  assert.deepEqual(types(decide(s, { email: 'down' }, T(7))), [])
})

test('the triggered sync right after a safety-net count reads the same result and counts nothing', () => {
  let s = decide({}, { email: 'up' }, T(0)).state
  s = decide(s, { email: 'down' }, T(40), { fresh: false }).state
  const r = decide(s, { email: 'down' }, T(40.3), { fresh: true })
  assert.deepEqual(types(r), [])
  assert.equal(r.state.email.down, 1)
})

test('a failed public action is retried without waiting for another check', () => {
  const one = decide({}, { email: 'down' }, T(0)).state
  const two = decide(one, { email: 'down' }, T(5)).state
  const kept = { email: undoAction(one.email, two.email) }
  assert.deepEqual(types(decide(kept, { email: 'down' }, T(6), { fresh: false })), ['open'])
})

test('every service on the page can be chosen in the "Status update" workflow', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/status-update.yml', import.meta.url), 'utf8')
  const options = yml.match(/slug:[\s\S]*?options: \[([^\]]*)\]/)[1].split(',').map((s) => s.trim())
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  assert.deepEqual(options.sort(), Object.keys(cfg.components).sort())
})
