// GUARD 2 (Roger 2026-12-11, «Yes, build all four guards»): a service that answers normally but lacks the
// check words is held back from the public page for CONTENT_HOLD_MIN, unless a second service fails too.
// Run: node --test test/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import { decide, contentFailure, CONTENT_HOLD_MIN } from '../scripts/lib/decide.mjs'

const T0 = Date.parse('2026-12-11T01:03:00Z')
const at = (min) => new Date(T0 + min * 60000).toISOString()
const run = (steps, content) => {
  let state = {}; const log = []
  for (const [min, verdicts] of steps) {
    const r = decide(state, verdicts, at(min), { content: content(min, verdicts) })
    state = r.state; log.push(...r.actions.map((a) => ({ min, ...a })))
  }
  return { state, log }
}
const opens = (log) => log.filter((a) => a.type === 'open' || a.type === 'reopen')
const UP = { website: 'up', 'client-portal': 'up' }

test('the 11.12.2026 night: the portal answers 200 without its words - nothing public for 30 minutes', () => {
  const steps = [0, 6, 12, 18, 24].map((m) => [m, { ...UP, 'client-portal': 'down' }])
  const { state, log } = run(steps, () => ({ 'client-portal': true }))
  assert.equal(opens(log).length, 0, 'no public incident inside the hold')
  assert.ok(!log.some((a) => a.type === 'component'), 'the colour on the public page does not change')
  assert.ok(log.every((a) => a.type === 'hold'), JSON.stringify(log))
  assert.equal(state['client-portal'].held.since, at(0), 'the state carries the hold for the board')
})

test('a content failure that lasts past the hold opens the incident as before', () => {
  const steps = [0, 10, 20, CONTENT_HOLD_MIN, CONTENT_HOLD_MIN + 6].map((m) => [m, { ...UP, 'client-portal': 'down' }])
  const { state, log } = run(steps, () => ({ 'client-portal': true }))
  const o = opens(log)
  assert.equal(o.length, 1)
  assert.equal(o[0].min, CONTENT_HOLD_MIN, 'opens at the end of the hold, not before')
  assert.equal(o[0].notify, true)
  assert.equal(state['client-portal'].held, undefined)
  assert.equal(state['client-portal'].lastHeld.opened, true)
})

test('a second service failing at the same time ends the hold at once: that is a real outage', () => {
  const steps = [[0, { website: 'down', 'client-portal': 'down' }], [6, { website: 'down', 'client-portal': 'down' }]]
  const { log } = run(steps, () => ({ website: true, 'client-portal': true }))
  assert.deepEqual(opens(log).map((a) => a.slug).sort(), ['client-portal', 'website'], 'both open after 2 checks, as before')
  assert.ok(!log.some((a) => a.type === 'hold'))
})

test('a held service whose neighbour starts failing opens at once', () => {
  const steps = [[0, { ...UP, 'client-portal': 'down' }], [6, { ...UP, 'client-portal': 'down' }], [12, { website: 'down', 'client-portal': 'down' }]]
  const { log } = run(steps, () => ({ 'client-portal': true }))
  assert.ok(opens(log).some((a) => a.slug === 'client-portal' && a.min === 12), JSON.stringify(log))
})

test('a real outage (no answer) is never held: it opens after 2 checks as before', () => {
  const steps = [[0, { ...UP, 'client-portal': 'down' }], [6, { ...UP, 'client-portal': 'down' }]]
  const { log } = run(steps, () => ({}))
  assert.equal(opens(log).length, 1)
  assert.equal(opens(log)[0].min, 6)
})

test('a content failure that is fixed inside the hold leaves no public trace, only lastHeld', () => {
  const steps = [[0, { ...UP, 'client-portal': 'down' }], [6, { ...UP, 'client-portal': 'down' }], [12, UP], [18, UP]]
  const { state, log } = run(steps, (m, v) => (v['client-portal'] === 'down' ? { 'client-portal': true } : {}))
  assert.equal(opens(log).length, 0)
  assert.ok(!log.some((a) => a.type === 'component'))
  assert.deepEqual(state['client-portal'].lastHeld, { since: at(0), until: at(12) })
})

test('content failure = Upptime says down although the service answered its normal code', () => {
  const cfg = { content_checks: { 'client-portal': [200], 'contact-form': [405] } }
  assert.equal(contentFailure('client-portal', 'down', 200, cfg), true, '11.12: down (200 in 501 ms)')
  assert.equal(contentFailure('client-portal', 'down', 0, cfg), false, 'no answer is an outage')
  assert.equal(contentFailure('client-portal', 'down', 503, cfg), false, 'a server error is an outage')
  assert.equal(contentFailure('contact-form', 'down', 405, cfg), true)
  assert.equal(contentFailure('contact-form', 'down', 200, cfg), false, 'the form script answering 200 is a wrong code')
  assert.equal(contentFailure('email', 'down', 200, cfg), false, 'a service without a text check is never content')
  assert.equal(contentFailure('client-portal', 'up', 200, cfg), false)
})

test('every text-checked service on this page has its normal codes listed', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  const rc = fs.readFileSync(new URL('../.upptimerc.yml', import.meta.url), 'utf8')
  const textChecked = [...rc.matchAll(/slug:\s*([\w-]+)[\s\S]*?(?=\n\s*- name:|\n\S|$)/g)]
    .filter((m) => /__dangerous__body_down_if_text_missing/.test(m[0])).map((m) => m[1])
  assert.ok(textChecked.length > 0, 'found the text checks')
  for (const slug of textChecked) {
    if (!cfg.components[slug]) continue // not shown on the page
    assert.ok(Array.isArray(cfg.content_checks?.[slug]), `${slug}: add its normal HTTP codes to statuspage.json content_checks`)
  }
})
