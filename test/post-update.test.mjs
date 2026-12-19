// The one door for AI-written and repair updates (layers B and C), offline. Run: node --test test/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import { target, textFor, requestsFor, checkNamedIncident } from '../scripts/post-update.mjs'

// The look back posted on incident vpx3fyksh63z (11.12.2026), kept here so the guard is proven on it.
export const DE_1112 = 'Fehlalarm: Das Kundenportal war die ganze Zeit erreichbar, und auch die Anmeldung funktionierte. Eine Änderung an der Startseite des Portals hat unsere automatische Prüfung getäuscht, sodass sie eine Störung meldete, die es nicht gab. Wir haben das korrigiert, und ein zusätzlicher Test verhindert, dass dieselbe Art von Änderung die Prüfung erneut täuscht. Wir entschuldigen uns für die irreführenden Meldungen.'
export const EN_1112 = "False alarm: the client portal was reachable the whole time, and sign-in worked too. A change to the portal's start page misled our automatic check, so it reported an outage that did not happen. We have corrected this, and an extra test now stops the same kind of change from misleading the check again. We apologise for the misleading notices."

const NOW = '2026-01-02T12:00:00.000Z'
const open = { incident: { id: 'inc1', status: 'investigating' } }
const closed = (hoursAgo) => ({ incident: null, lastResolved: { id: 'inc0', at: new Date(Date.parse(NOW) - hoursAgo * 3600000).toISOString() } })

test('while an incident is open, healing / identified / update go to it', () => {
  for (const stage of ['healing', 'identified', 'update']) assert.deepEqual(target(stage, open, 'down', NOW), { id: 'inc1' })
})
test('nothing is posted when no incident is open - an explanation needs an outage', () => {
  assert.match(target('identified', { incident: null }, 'up', NOW).error, /no open incident/)
  assert.match(target('healing', undefined, 'down', NOW).error, /no open incident/)
})
test('"monitoring" only once the check passes', () => {
  assert.match(target('monitoring', open, 'down', NOW).error, /needs the check to pass/)
  assert.deepEqual(target('monitoring', open, 'up', NOW), { id: 'inc1' })
})
test('the review goes to the incident that closed in the last 48 hours, never to an older one', () => {
  assert.deepEqual(target('review', closed(5), 'up', NOW), { id: 'inc0' })
  assert.match(target('review', closed(49), 'up', NOW).error, /more than 48/)
  assert.match(target('review', { incident: null }, 'up', NOW).error, /no closed incident/)
})
test('a named older incident gets the review only when it is on this service, resolved, and recent', () => {
  const inc = (o = {}) => ({ id: 'old1', status: 'resolved', components: [{ id: 'c1' }], resolved_at: new Date(Date.parse(NOW) - 8 * 3600000).toISOString(), ...o })
  assert.deepEqual(checkNamedIncident(inc(), 'c1', NOW), { id: 'old1' })
  assert.match(checkNamedIncident(inc(), 'c2', NOW).error, /not on this service/)
  assert.match(checkNamedIncident(inc({ status: 'postmortem' }), 'c1', NOW).error, /postmortem/)
  assert.match(checkNamedIncident(inc({ resolved_at: '2025-12-01T00:00:00Z' }), 'c1', NOW).error, /more than 48/)
  assert.match(checkNamedIncident(null, 'c1', NOW).error, /does not exist/)
  assert.match(checkNamedIncident(inc({ resolved_at: 'not a date' }), 'c1', NOW).error, /no usable closing time/)
  assert.match(checkNamedIncident(inc({ resolved_at: '2026-01-03T00:00:00Z' }), 'c1', NOW).error, /no usable closing time/)
})
test('an unknown stage is refused', () => {
  assert.match(target('resolved', open, 'up', NOW).error, /unknown stage/)
})
test('a repair note without text uses the fixed healing text', () => {
  const t = textFor('healing', 'website', '', '', 'down')
  assert.ok(t.body.includes('neu bereit') && t.body.includes('redeploying the website'), t.body)
})
test('a sound AI text passes; the review is labelled as one', () => {
  assert.ok(textFor('identified', 'website', 'Ein fehlerhaftes Update hat die Website unterbrochen. Wir stellen die vorherige Version wieder her.', 'A faulty update interrupted the website. We are restoring the previous version.', 'down').body)
  const r = textFor('review', 'website', 'Ein fehlerhaftes Update war die Ursache. Es ist behoben, und neue Versionen werden jetzt vorher automatisch geprüft.', 'A faulty update was the cause. It is fixed, and new versions are now checked automatically before release.', 'up')
  assert.ok(r.body.startsWith('Rückblick: ') && r.body.includes('Review: '), r.body)
})
test('the review label appears once, even when the text already starts with it', () => {
  const r = textFor('review', 'website', 'Rückblick: Ein fehlerhaftes Update war die Ursache. Es ist behoben.', 'Review: A faulty update was the cause. It is fixed.', 'up')
  assert.ok(!r.body.includes('Rückblick: Rückblick:') && !r.body.includes('Review: Review:'), r.body)
  assert.ok(r.body.startsWith('Rückblick: Ein') && r.body.includes('Review: A faulty'), r.body)
})
test('the 11.12.2026 false-alarm review passes the guard', () => {
  const r = textFor('review', 'client-portal', DE_1112, EN_1112, 'up')
  assert.ok(r.body, r.error)
})
test('every false alarm in statuspage.json is a Statuspage incident id with a reason', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  for (const [id, why] of Object.entries(cfg.false_alarms || {})) {
    assert.match(id, /^[a-z0-9]{12}$/, `"${id}" does not look like a Statuspage incident id`)
    assert.ok(typeof why === 'string' && why.length > 20, `${id}: say why it was a false alarm`)
  }
})
test('a review is published as the postmortem of the closed incident, never as an update (Statuspage refuses those, HTTP 422)', () => {
  const r = requestsFor('review', 'inc0', 'Rückblick: x\n\nReview: y')
  assert.deepEqual(r.map(([m, p]) => `${m} ${p}`), ['PUT /incidents/inc0/postmortem', 'PUT /incidents/inc0/postmortem/publish'])
  assert.equal(r[0][2].postmortem.body_draft, 'Rückblick: x\n\nReview: y')
  assert.equal(r[1][2].postmortem.notify_subscribers, false, 'no email from this door')
  assert.ok(!r.some(([m]) => m === 'PATCH'), 'a resolved incident is never patched')
})
test('an update on an open incident stays a PATCH with its status and no email', () => {
  const [[m, p, b]] = requestsFor('identified', 'inc1', 'text')
  assert.equal(`${m} ${p}`, 'PATCH /incidents/inc1')
  assert.deepEqual(b, { incident: { body: 'text', deliver_notifications: false, status: 'identified' } })
  const [[, , u]] = requestsFor('update', 'inc1', 'text')
  assert.equal(u.incident.status, undefined, 'a plain update keeps the current status')
})
test('a bad AI text is refused and never posted', () => {
  const bad = textFor('update', 'website', 'Die Website ist wegen Metanet in 10 Minuten wieder da.', 'Fixed by redeploying deploy.yml.', 'down')
  assert.ok(bad.error && /refused/.test(bad.error))
  assert.equal(bad.body, undefined)
})
