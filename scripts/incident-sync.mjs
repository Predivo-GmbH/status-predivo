#!/usr/bin/env node
// THE ALWAYS-ON LAYER of the self-healing status page (layer A of the plan). Runs on GitHub after every
// Upptime check, with no AI and nothing on our own machines, so it keeps working when they do not.
//
// It is the ONLY writer to Statuspage: service colours and incidents. It replaced statuspage-sync.mjs,
// which turned a service red on the first failed check - the plan says one blip must do nothing.
//
// State (streaks, the open incident per service) lives in incidents-state.json on the branch
// "incident-state", written through the GitHub contents API with its sha, so two runs can never
// silently overwrite each other and Upptime's own commits on master are never touched.
//
//   node scripts/incident-sync.mjs            normal run (needs STATUSPAGE_API_KEY, GITHUB_TOKEN, GITHUB_REPOSITORY)
//   node scripts/incident-sync.mjs --dry-run  decide and print, write nothing
//   node scripts/incident-sync.mjs --drill    the end-to-end proof: a clearly labelled test incident is opened,
//                                             moved through monitoring and resolved, with emails OFF, then deleted
import fs from 'fs'
import { decide, contentFailure, undoAction, plan, breakGaps, breakMissing, VERDICTS } from './lib/decide.mjs'
import { guard, compose, TEMPLATES } from './lib/guard.mjs'
import { cfg, sp, loadState, saveState, verdicts as readVerdicts } from './lib/io.mjs'

/** The HTTP code Upptime recorded for a service (<dir>/history/<slug>.yml, "code: 200"), or null. */
function lastCode(slug, dir = '.') {
  try { return Number((fs.readFileSync(`${dir}/history/${slug}.yml`, 'utf8').match(/^code:\s*(\d+)/m) || [])[1]) || null } catch { return null }
}

const DRY = process.argv.includes('--dry-run')
const DRILL = process.argv.includes('--drill')
if (!process.env.STATUSPAGE_API_KEY && !DRY) { console.error('STATUSPAGE_API_KEY is not set'); process.exit(1) }

// ---- carrying out one action ---------------------------------------------------------------------------
function textFor(a) {
  const t = a.type === 'open' || a.type === 'reopen' || a.type === 'relapse' ? TEMPLATES.investigating(a.slug, a.kind)
    : a.type === 'still' ? TEMPLATES.still(a.slug)
      : a.type === 'monitoring' ? TEMPLATES.monitoring(a.slug)
        : a.type === 'resolve' ? TEMPLATES.resolved(a.slug) : null
  if (!t) return null
  const verdict = guard(t, { probeUp: a.type === 'monitoring' || a.type === 'resolve' })
  // the fixed texts are tested, so a refusal here is a code defect: stop instead of posting
  if (!verdict.ok) throw new Error(`guard refused the fixed ${a.type} text for ${a.slug}: ${verdict.reasons.join('; ')}`)
  return compose(t)
}
const STATUS = { open: 'investigating', reopen: 'investigating', relapse: 'investigating', still: null, monitoring: 'monitoring', resolve: 'resolved' }

async function apply(a, componentId, opts = {}) {
  const body = textFor(a)
  const components = a.component && componentId ? { [componentId]: a.component } : undefined
  const notify = DRILL ? false : !!a.notify
  if (a.type === 'hold') { console.log(`  hold ${a.slug}: answers normally but the check words are missing, since ${a.since} - nothing public yet`); return null }
  if (DRY) { console.log('  would', a.type, a.slug, a.component || '', notify ? '(email)' : '', body ? `\n    ${body.replace(/\n/g, '\n    ')}` : ''); return a.id || 'dry-run-id' }
  if (a.type === 'component') { await sp('PATCH', `/components/${componentId}`, { component: { status: a.component } }); return null }
  if (a.type === 'open') {
    const inc = await sp('POST', '/incidents', { incident: {
      name: opts.name || TEMPLATES.name(a.slug, a.kind), status: 'investigating', body,
      impact_override: a.kind === 'degraded' ? 'minor' : 'major',
      component_ids: componentId ? [componentId] : [], components, deliver_notifications: notify,
    } })
    return inc.id
  }
  const patch = { body, deliver_notifications: notify }
  if (STATUS[a.type]) patch.status = STATUS[a.type]
  if (components) patch.components = components
  const res = await sp('PATCH', `/incidents/${a.id}`, { incident: patch })
  // the resolution's real time, not the moment it was decided (tenth Codex review): a check that failed while the
  // request was on its way ended before the resolution and may not count toward reopening
  if (a.type === 'resolve') a.resolvedAt = res?.resolved_at || new Date().toISOString()
  return a.id
}

// ---- the drill: the whole path against the real API, labelled, emails off, deleted afterwards ------------
async function drill() {
  console.log('DRILL: one labelled test incident through open -> still -> monitoring -> resolve, emails off')
  const t0 = Date.parse('2026-01-01T00:00:00Z')
  const at = (m) => new Date(t0 + m * 60000).toISOString()
  const steps = [['down', 0], ['down', 5], ['down', 70], ['up', 75], ['up', 80], ['up', 85]]
  let state = {}, id = null
  try {
    for (const [v, m] of steps) {
      const r = decide(state, { website: v }, at(m))
      state = r.state
      for (const a of r.actions.filter((x) => x.type !== 'component')) {
        if (id) a.id = id
        const got = await apply(a, null, { name: 'Systemtest – bitte ignorieren / System test – please ignore' })
        if (a.type === 'open') { id = got; state.website.incident.id = id }
        console.log(`  ${v} @+${m}min -> ${a.type} ok`)
      }
    }
    const inc = await sp('GET', `/incidents/${id}`)
    const kinds = (inc.incident_updates || []).map((u) => u.status).reverse().join(' > ')
    console.log(`DRILL incident ${id}: final status ${inc.status}; updates: ${kinds}`)
    if (inc.status !== 'resolved') throw new Error('drill incident did not end resolved')
  } finally {
    if (id) { await sp('DELETE', `/incidents/${id}`); console.log(`DRILL incident ${id} deleted`) }
  }
}

// ---- the normal run ---------------------------------------------------------------------------------------
async function run() {
  // Every recent check, oldest first (last-check.mjs ats): the workflow put each one's history/ under checks/<at>/.
  // Without that list (an older workflow, or a dry run here) the one check pinned in history/ is used, as before.
  const ats = (process.env.CHECK_ATS || '').split(/\s+/).map(Number).filter(Boolean).sort((a, b) => a - b)
  const checks = ats.length ? ats.map((at) => ({ at, dir: `checks/${at}` })) : [{ at: Number(process.env.CHECK_AT) || undefined, dir: '.' }]
  if (!DRY && checks.some((c) => !c.at)) throw new Error('CHECK_AT is missing: without it one check could be counted twice')
  const { state, sha } = DRY ? { state: {}, sha: null } : await loadState()

  // reconcile with what a person (or the AI, layer C) did on Statuspage since the last run
  for (const [slug, s] of Object.entries(state)) {
    if (!s.incident?.id || DRY) continue
    const inc = await sp('GET', `/incidents/${s.incident.id}`).catch(() => null)
    if (!inc) { s.incident = null; continue }
    // A resolution also ends the streak counted before it (ninth Codex review: two failures counted before a
    // person resolved the incident reopened it, with an email, on the very next sync); two new failures reopen it.
    if (inc.status === 'resolved' || inc.status === 'postmortem') {
      s.lastResolved = { id: inc.id, at: inc.resolved_at || new Date().toISOString() }; s.incident = null
      s.down = 0; s.up = 0; delete s.held
      continue
    }
    s.incident.status = inc.status
    const latest = (inc.incident_updates || []).map((u) => u.created_at).sort().pop()
    if (latest && latest > s.incident.lastPostAt) s.incident.lastPostAt = latest
  }

  const now = new Date().toISOString()
  // Which checks are used (decide.mjs plan): a record from before check marks takes only the latest check.
  const read = checks.map((c) => c.at).filter(Boolean)
  const planned = plan(state, read, now, cfg.components)
  // Every snapshot is read and checked BEFORE anything is decided: a bad one stops the run with nothing done.
  const batch = planned.map((p) => {
    const { dir } = checks.find((c) => c.at === p.check)
    const verdicts = readVerdicts(dir)
    for (const [slug, v] of Object.entries(verdicts)) if (!VERDICTS.includes(v)) throw new Error(`unknown verdict "${v}" for ${slug} in ${dir}`)
    const content = Object.fromEntries(Object.entries(verdicts).filter(([slug, v]) => contentFailure(slug, v, lastCode(slug, dir), cfg)).map(([slug]) => [slug, true]))
    return { ...p, verdicts, content }
  })
  // The older checks only count: no public action (decide.mjs). A streak is not carried across checks nobody read.
  // against the checks actually used: a plan that skips checks (a record without a mark) breaks the other streaks
  const used = planned.map((p) => p.check).filter(Boolean)
  // (and a record without a mark, when the plan discarded checks it could not tell apart: decide.mjs breakGaps)
  // Only for a real list of checks (CHECK_ATS): the single CHECK_AT of an older workflow has no gaps to find, and
  // breaking there would reset every streak on every run (seventh Codex review).
  // Checks last-check.mjs read but did not hand on (a run number missing above the mark) are never judged, but a
  // record without a mark restarts past them too (eleventh Codex review: it kept its streak and hold across them).
  const skipped = (process.env.CHECK_SKIPPED || '').split(/\s+/).map(Number).filter(Boolean)
  let counted = ats.length && used.length ? breakGaps(state, used, cfg.components, [...read, ...skipped]) : state
  for (const { check, replay, verdicts } of batch.filter((b) => b.replay)) {
    counted = decide(breakMissing(counted, verdicts, cfg.components, check), verdicts, now, { check, replay }).state
    console.log(`check ${new Date(check * 1000).toISOString()} (catch-up, counted only): ${Object.entries(verdicts).map(([k, v]) => `${k}=${v}`).join(', ')}`)
  }
  // The latest check is judged in full, as before.
  const { check, verdicts, content } = batch.at(-1)
  counted = breakMissing(counted, verdicts, cfg.components, check)
  const { state: next, actions } = decide(counted, verdicts, now, { content, check })
  console.log(`check ${check ? new Date(check * 1000).toISOString() : '(none)'}: ${Object.entries(verdicts).map(([k, v]) => `${k}=${v}`).join(', ')} | actions: ${actions.map((a) => `${a.type}:${a.slug}`).join(', ') || 'none'}`)
  // Save what was done even when an action fails halfway: otherwise the next run would not know an
  // incident is already open and would open a second one.
  // decide() gives each service at most one action per run, so a failed action is undone by keeping
  // that service's previous state: the next run sees the same situation and tries again.
  let failure = null
  for (const a of actions) {
    try {
      const id = await apply(a, cfg.components[a.slug])
      if (a.type === 'open') next[a.slug].incident.id = id
      if (a.type === 'resolve' && a.resolvedAt && next[a.slug]?.lastResolved) next[a.slug].lastResolved.at = a.resolvedAt
    } catch (e) {
      failure = failure || e
      console.error(`::error::${a.type} ${a.slug} failed: ${e.message}`)
      next[a.slug] = undoAction(counted[a.slug], next[a.slug])
      if (!next[a.slug]) delete next[a.slug]
    }
  }
  if (!DRY) await saveState(next, sha)
  if (failure) throw failure
}

await (DRILL ? drill() : run())
