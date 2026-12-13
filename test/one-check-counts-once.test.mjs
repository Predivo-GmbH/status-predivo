// 13.12.2026: two syncs read one failed check 20 s apart, counted it as two and emailed subscribers about an
// outage that was already over. And the review of the e-mail incident could not be posted: the workflow did
// not offer the service.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { decide } from '../scripts/lib/decide.mjs'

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
  const b = decide(a.state, { email: 'down' }, T(5), { check: 101 })
  assert.deepEqual(types(b), ['open'])
})

test('one good check read three times does not resolve', () => {
  let s = decide({}, { email: 'down' }, T(0), { check: 1 }).state
  s = decide(s, { email: 'down' }, T(5), { check: 2 }).state
  s.email.incident.id = 'x'
  for (const m of [10, 11, 12]) s = decide(s, { email: 'up' }, T(m), { check: 3 }).state
  assert.equal(s.email.up, 1)
  assert.ok(s.email.incident)
})

test('every service on the page can be chosen in the "Status update" workflow', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/status-update.yml', import.meta.url), 'utf8')
  const options = yml.match(/slug:[\s\S]*?options: \[([^\]]*)\]/)[1].split(',').map((s) => s.trim())
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  assert.deepEqual(options.sort(), Object.keys(cfg.components).sort())
})
