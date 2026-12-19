#!/usr/bin/env node
// THE ONE DOOR for every update that is not a fixed rule of layer A (Playbook
// docs/PLAN-self-healing-status-page-2026-10-01.md, layers B and C):
//   - healing  : one of our automatic repairs acted (fixed text, e.g. "we are redeploying the website")
//   - identified / update / monitoring : the AI's explanation while an incident is open
//   - review   : the AI's look back on a closed incident (what happened, why, the fix, the prevention)
// Every text goes through guard(); a refused text is NOT posted, the run fails with the reasons, and the
// fixed texts of layer A stay. No email is ever sent from here: subscribers are emailed only when an
// incident opens and closes (Roger, 2026-10-01).
//
// Run by the "Status update" workflow (workflow_dispatch or repository_dispatch), e.g. by the board worker:
//   gh workflow run "Status update" -R Predivo-GmbH/status-predivo -f slug=website -f stage=identified -f de="..." -f en="..."
// Env: SLUG, STAGE, TEXT_DE, TEXT_EN, STATUSPAGE_API_KEY, GITHUB_TOKEN.  --drill: end-to-end proof, see drill().
import { guard, compose, TEMPLATES } from './lib/guard.mjs'
import { cfg, sp, loadState, verdicts } from './lib/io.mjs'

export const STAGES = {
  healing: { status: 'identified', needs: 'open' },
  identified: { status: 'identified', needs: 'open' },
  update: { status: null, needs: 'open' },
  monitoring: { status: 'monitoring', needs: 'open', needsUp: true },
  review: { status: 'resolved', needs: 'resolved' },
}
const REVIEW_WINDOW_H = 48

/** Pure: which incident to post to, and whether this stage may post now. */
export function target(stage, slugState, verdict, now) {
  const rule = STAGES[stage]
  if (!rule) return { error: `unknown stage "${stage}" (allowed: ${Object.keys(STAGES).join(', ')})` }
  if (rule.needs === 'open') {
    if (!slugState?.incident?.id) return { error: `no open incident for this service - "${stage}" needs one` }
    if (rule.needsUp && verdict !== 'up') return { error: `"monitoring" needs the check to pass; it is "${verdict}"` }
    return { id: slugState.incident.id }
  }
  const last = slugState?.lastResolved
  if (!last?.id) return { error: 'no closed incident to review' }
  if ((new Date(now) - new Date(last.at)) / 3600000 > REVIEW_WINDOW_H) return { error: `the last incident closed more than ${REVIEW_WINDOW_H} h ago` }
  return { id: last.id }
}

/**
 * Pure: may THIS older, already closed incident get the review? (2026-12-19) The review normally goes to the
 * service's LAST closed incident; when a newer one has closed since (the check-side outages come in waves,
 * several per night), the older one could never be reviewed. A named incident is accepted only when it is on
 * this service's component, still plain "resolved" (no review yet) and closed within the window.
 */
export function checkNamedIncident(inc, componentId, now) {
  if (!inc?.id) return { error: 'the named incident does not exist' }
  if (!(inc.components || []).some((c) => c.id === componentId)) return { error: 'the named incident is not on this service' }
  if (inc.status !== 'resolved') return { error: `the named incident is "${inc.status}"; only a resolved incident without a review can get one` }
  const age = (new Date(now) - new Date(inc.resolved_at)) / 3600000
  if (!inc.resolved_at || !Number.isFinite(age) || age < 0) return { error: 'the named incident has no usable closing time' }
  if (age > REVIEW_WINDOW_H) return { error: `the named incident closed more than ${REVIEW_WINDOW_H} h ago` }
  return { id: inc.id }
}

/** Pure: the text for this stage, checked. */
export function textFor(stage, slug, de, en, verdict) {
  let t = stage === 'healing' && !de && !en ? TEMPLATES.healing(slug) : { de: de || '', en: en || '' }
  // The label is added once: the first real reviews read "Rückblick: Rückblick: ..." because the AI had
  // already written it (incidents of 11 and 24 Nov 2026).
  if (stage === 'review') t = { de: `Rückblick: ${t.de.replace(/^\s*Rückblick:\s*/i, '')}`, en: `Review: ${t.en.replace(/^\s*(Review|Look back):\s*/i, '')}` }
  const v = guard(t, { probeUp: verdict === 'up' || stage === 'review' })
  return v.ok ? { body: compose(t) } : { error: `the guard refused this text: ${v.reasons.join('; ')}` }
}

/**
 * Pure: the Statuspage requests one post makes.
 *
 * THE REVIEW IS A POSTMORTEM, NOT AN UPDATE (2026-11-11). Statuspage refuses any new update on an
 * incident that is already resolved: the first real review (incident 2wd113571flc, run 42999335161)
 * failed with HTTP 422 "Incident cannot be updated once set to resolved". Its place for a look back on
 * a closed incident is the incident's postmortem: write the draft, then publish it. Subscribers are
 * not notified, the same rule as every other post from this door.
 */
export function requestsFor(stage, id, body) {
  if (stage === 'review') {
    return [
      ['PUT', `/incidents/${id}/postmortem`, { postmortem: { body_draft: body } }],
      ['PUT', `/incidents/${id}/postmortem/publish`, { postmortem: { notify_subscribers: false, notify_twitter: false } }],
    ]
  }
  const patch = { body, deliver_notifications: false }
  if (STAGES[stage].status) patch.status = STAGES[stage].status
  return [['PATCH', `/incidents/${id}`, { incident: patch }]]
}

async function post(id, stage, body) {
  for (const [method, path, payload] of requestsFor(stage, id, body)) await sp(method, path, payload)
}

async function main() {
  const slug = process.env.SLUG, stage = process.env.STAGE
  if (!cfg.components[slug]) throw new Error(`unknown service "${slug}" (known: ${Object.keys(cfg.components).join(', ')})`)
  const verdict = verdicts()[slug]
  const { state } = await loadState()
  let tgt = target(stage, state[slug], verdict, new Date().toISOString())
  const named = (process.env.INCIDENT || '').trim()
  if (named) {
    if (stage !== 'review') { console.error('::error::not posted: an incident id is only for the review stage'); process.exit(1) }
    const inc = await sp('GET', `/incidents/${encodeURIComponent(named)}`).catch((e) => ({ error: e.message }))
    tgt = inc.error ? { error: inc.error } : checkNamedIncident(inc, cfg.components[slug], new Date().toISOString())
  }
  if (tgt.error) { console.error(`::error::not posted: ${tgt.error}`); process.exit(1) }
  const txt = textFor(stage, slug, process.env.TEXT_DE, process.env.TEXT_EN, verdict)
  if (txt.error) { console.error(`::error::not posted: ${txt.error}`); process.exit(1) }
  await post(tgt.id, stage, txt.body)
  console.log(`posted ${stage} to incident ${tgt.id} (${slug}); emails: none`)
}

// The proof that the door works end to end: a labelled test incident (emails off), a healing note, an
// AI-style explanation, a planted bad text that MUST be refused, then resolved and deleted.
async function drill() {
  const inc = await sp('POST', '/incidents', { incident: {
    name: 'Systemtest – bitte ignorieren / System test – please ignore', status: 'investigating',
    body: compose(TEMPLATES.investigating('website', 'down')), deliver_notifications: false,
  } })
  const id = inc.id
  try {
    const s = { incident: { id } }
    for (const [stage, de, en] of [
      ['healing', '', ''],
      ['identified', 'Ein fehlerhaftes Update hat die Website unterbrochen. Wir stellen die vorherige Version wieder her.', 'A faulty update interrupted the website. We are restoring the previous version.'],
    ]) {
      const tgt = target(stage, s, 'down', new Date().toISOString())
      const txt = textFor(stage, 'website', de, en, 'down')
      if (tgt.error || txt.error) throw new Error(`drill ${stage}: ${tgt.error || txt.error}`)
      await post(tgt.id, stage, txt.body)
      console.log(`DRILL ${stage}: posted`)
    }
    const bad = textFor('update', 'website', 'Die Website ist wegen Metanet in 10 Minuten wieder da (80.74.145.155).', 'Fixed by redeploying deploy.yml on tertia.', 'down')
    if (!bad.error) throw new Error('drill: the planted bad text was NOT refused')
    console.log(`DRILL planted bad text refused: ${bad.error.slice(0, 160)}...`)
    await sp('PATCH', `/incidents/${id}`, { incident: { status: 'resolved', body: compose(TEMPLATES.resolved('website')), deliver_notifications: false } })
    const done = await sp('GET', `/incidents/${id}`)
    console.log(`DRILL incident ${id}: ${done.status}; updates: ${(done.incident_updates || []).map((u) => u.status).reverse().join(' > ')}`)
    // The review of a closed incident goes in as its postmortem (Statuspage refuses updates once resolved).
    const review = textFor('review', 'website', 'Ein fehlerhaftes Update war die Ursache. Neue Versionen werden jetzt vorher automatisch geprüft.', 'A faulty update was the cause. New versions are now checked automatically before release.', 'up')
    if (review.error) throw new Error(`drill review: ${review.error}`)
    await post(id, 'review', review.body)
    console.log('DRILL review: published as the postmortem')
  } finally {
    await sp('DELETE', `/incidents/${id}`)
    console.log(`DRILL incident ${id} deleted`)
  }
}

if (process.argv[1]?.endsWith('post-update.mjs')) await (process.argv.includes('--drill') ? drill() : main())
