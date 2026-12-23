// THE CHECK'S OWN FILE WINS (23.12.2026, scripts/lib/verdict-source.mjs): a summary.json that lags the check
// must not turn a working service into a content failure.
// Run: node --test test/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert'
import { verdictsFrom, historyStatus } from '../scripts/lib/verdict-source.mjs'
import { decide, contentFailure } from '../scripts/lib/decide.mjs'

const components = { website: 'l1hbmt8jhkwv', 'client-portal': 'fg72ngq4b2yq', email: 'scnqqspwtq5x' }
const yml = (status, code) => `url: https://predivo.ch/de\nstatus: ${status}\ncode: ${code}\nresponseTime: 1617\n`

test('the 23.12.2026 13:47 summary: website "down" in summary.json, "up, 200" in its history file -> up', () => {
  const summary = [{ slug: 'website', status: 'down' }, { slug: 'client-portal', status: 'up' }, { slug: 'email', status: 'up' }]
  const files = { website: yml('up', 200), 'client-portal': yml('up', 200), email: yml('up', 200) }
  const v = verdictsFrom(summary, components, (s) => files[s])
  assert.deepEqual(v, { website: 'up', 'client-portal': 'up', email: 'up' })
  // and so no content failure and no hold, where the summary's word alone had held the website
  const cfg = { content_checks: { website: [200] } }
  assert.equal(contentFailure('website', v.website, 200, cfg), false)
  assert.equal(contentFailure('website', 'down', 200, cfg), true, 'the old reading was a content failure')
  const state = { website: { down: 4, up: 0, component: 'operational', incident: null, lastResolved: null, held: { since: '2026-12-23T13:48:06.215Z' } } }
  const r = decide(state, v, '2026-12-23T14:20:00Z', { content: {} })
  assert.equal(r.state.website.held, undefined, 'the hold ends')
  assert.ok(!r.actions.some((a) => a.type === 'open' || a.type === 'reopen'), 'nothing public opens')
})

test('a real outage still reads down: the history file says down', () => {
  const summary = [{ slug: 'website', status: 'up' }]
  assert.deepEqual(verdictsFrom(summary, components, () => yml('down', 0)), { website: 'down' })
  assert.deepEqual(verdictsFrom(summary, components, () => yml('degraded', 200)), { website: 'degraded' })
})

test('no readable history file, or no known status in it: the summary decides as before', () => {
  const summary = [{ slug: 'website', status: 'down' }, { slug: 'email', status: 'up' }]
  assert.deepEqual(verdictsFrom(summary, components, () => null), { website: 'down', email: 'up' })
  assert.deepEqual(verdictsFrom(summary, components, () => { throw new Error('ENOENT') }), { website: 'down', email: 'up' })
  assert.deepEqual(verdictsFrom(summary, components, () => 'status: weird\n'), { website: 'down', email: 'up' })
})

test('a service the page does not map is left out, as before', () => {
  const summary = [{ slug: 'website', status: 'up' }, { slug: 'client-portal-signin', status: 'up' }]
  assert.deepEqual(verdictsFrom(summary, components, () => null), { website: 'up' })
})

test('historyStatus reads only the top-level status line', () => {
  assert.equal(historyStatus(yml('up', 200)), 'up')
  assert.equal(historyStatus('url: x\n  status: down\ncode: 0\n'), null, 'an indented key is not the status')
  assert.equal(historyStatus(''), null)
  assert.equal(historyStatus(null), null)
})
