#!/usr/bin/env node
// WHICH CHECK DO THE VERDICTS COME FROM (13.12.2026). A check is the FIRST attempt of an Uptime CI run that
// succeeded, marked by the end of its last step. Only first attempts are read because they never change: a
// re-run changes what GitHub lists for a run, and two syncs would then disagree. Step times come from the
// runner's clock, like Upptime's commit times; GitHub's own run times do not, and could cut off a run's last
// commits. The recent runs are compared by when they ENDED, since GitHub lists them by when they were created.
//
// EVERY CHECK, IN THE ORDER THEY ENDED (17.12.2026, Codex on status-mitchind#32). When two checks end before a
// sync asks, taking only the newer one skips the older one for good: a failure streak or a recovery goes
// uncounted. So the sync gets every check the runs it reads hold, oldest first, and counts each one it has not
// counted yet (decide() skips what it already counted, so handing it the same check again changes nothing).
//
//   node scripts/last-check.mjs   writes end=<ISO> and at=<epoch seconds> of the last check,
//                                 ats=<every check's end in epoch seconds, oldest first>, and
//                                 skipped=<checks read but not handed on, across a missing run> to GITHUB_OUTPUT
import fs from 'fs'
import { pathToFileURL } from 'url'

export const RECENT = 8
// how far back to look when the recent runs all failed: 50 pages are well over a day of checks
export const PAGES = 50

// The step of uptime.yml that runs the check and commits history/. A check is marked by the end of the last step
// from this one on, as since 13.12 (so marks already stored stay the same), but only when every one of those steps
// names its end (17.12.2026, Codex reviews 6 to 8 of status-mitchind#32): an earlier step's time (checkout) would
// pin history/ to before the check committed its result, and a later step's time missing on one read and present
// on the next would give the same check two marks. Incomplete step data gives no end, so the sync stops.
export const CHECK_STEP = 'Check endpoint status'
// GitHub ends every job's step list with this step. A list without it is not complete yet (ninth Codex review: a
// step missing on one read and present on the next gave the same check two marks), so it gives no end either. The
// mark stays the 13.12 one: this step was always the last one counted.
export const LAST_STEP = 'Complete job'

/** Pure: when the check of this first attempt ended (epoch seconds), or 0 if it did not succeed or has no usable end. */
export function checkEnd(jobs) {
  const ends = (jobs || []).filter((j) => j.conclusion === 'success').map((j) => {
    const steps = j.steps || []
    const from = steps.findIndex((s) => s.name === CHECK_STEP)
    const times = from < 0 || steps.at(-1)?.name !== LAST_STEP ? [] : steps.slice(from).map((s) => Date.parse(s.completed_at) || 0)
    return times.length && times.every(Boolean) ? Math.max(...times) : 0
  })
  return ends.every(Boolean) ? Math.floor(Math.max(0, ...ends) / 1000) : 0
}

/**
 * Every successful first-attempt check the runs read hold, as end times (epoch seconds), oldest first.
 * @param {(path: string) => Promise<object>} get  GitHub API, relative to the repository
 * @param {string} [trigger]  id of the Uptime CI run that started this sync; the list may not show it yet
 * @param {number} [since]    the oldest check mark in the stored state: pages are read back until it is covered,
 *                            so missed syncs are caught up check by check (bounded by PAGES); older checks are dropped
 */
export async function checkEnds(get, trigger, since = 0, triggerSuccess = false, triggerNumber = 0, info = {}) {
  info.skipped = []
  // a successful first attempt with no usable end time stops the sync: dropping it could hide a recovery.
  // `success` is a first attempt already known as successful (the runs list, or the workflow event for the
  // trigger): its job data must then name the end, or the sync stops and the next one reads it again (sixth and
  // seventh Codex reviews: such a run was silently dropped).
  // Each run is read once per sync (seventh Codex review): read twice, two answers could give one check two ends.
  const looked = new Set()
  // A first attempt the list still shows as not finished is read too (eighth Codex review): the list can lag behind
  // a check that already succeeded. If its job is really not finished yet and a newer run already gave a check, the
  // sync stops: counting the newer check would move the mark past it for good. Uptime CI runs one at a time
  // (its concurrency group), so this only happens while the list lags, and the next sync reads it again.
  // Ninth Codex review: job data that names no outcome (no jobs, or a job without a conclusion) is never taken as
  // "no check". The first attempt's own record decides: succeeded -> the sync stops; not finished -> it is kept
  // with the time it started, and a check that ended after that start may not be counted past it (run ids do not
  // tell which ended first). This covers re-runs too, whose list entry shows only the latest attempt.
  const unsettled = []
  const numberOf = new Map()
  const endsOf = async (runs) => (await Promise.all(runs.filter(({ id }) => !looked.has(id) && looked.add(id)).map(async ({ id, success, number }) => {
    const { jobs } = await get(`/actions/runs/${id}/attempts/1/jobs`)
    const end = checkEnd(jobs)
    if (!end && (success || (jobs || []).some((j) => j.conclusion === 'success'))) throw new Error(`Uptime CI run ${id} succeeded but has no end time`)
    if (!end && (!(jobs || []).length || jobs.some((j) => !j.conclusion))) {
      const first = await get(`/actions/runs/${id}/attempts/1`)
      if (first?.conclusion === 'success') throw new Error(`Uptime CI run ${id} succeeded but has no end time`)
      if (!first?.conclusion) {
        // When it started is when its job began: Uptime CI runs one check at a time and a check can outlast the
        // 5-minute schedule in an outage, so the next run is created (GitHub's run_started_at) before the check
        // before it ends; that time would stop every sync of the outage. A run none of whose jobs has begun
        // holds no result yet.
        const begun = (jobs || []).filter((j) => j.status === 'in_progress' || j.status === 'completed' || j.conclusion)
        // A job that says it is queued has not begun, whatever the run says by now (twelfth Codex review: the run
        // turned in_progress between the two reads, and its creation time then stopped the sync).
        const queued = (s) => ['queued', 'waiting', 'pending', 'requested'].includes(s)
        const waiting = !begun.length && ((jobs || []).length ? jobs.every((j) => queued(j.status)) : queued(first?.status))
        if (!waiting) {
          const starts = begun.map((j) => Date.parse(j.started_at) || 0)
          const started = (starts.length && starts.every(Boolean) ? Math.min(...starts) : Date.parse(first?.run_started_at || first?.created_at) || 0) / 1000
          if (!started) throw new Error(`Uptime CI run ${id} is not finished and has no start time`)
          unsettled.push({ id, started })
        }
      }
    }
    if (end && number) numberOf.set(end, number)
    return end
  }))).filter(Boolean)
  // the trigger's known success holds even when the list already shows a later attempt of it (eighth Codex review)
  const numbers = []
  const listedRun = (r) => {
    if (r.run_number) numbers.push(Number(r.run_number))
    return { id: String(r.id), number: Number(r.run_number) || 0, success: (r.run_attempt === 1 && r.conclusion === 'success') || (!!triggerSuccess && String(r.id) === String(trigger)) }
  }
  // No status filter: GitHub filters by the latest attempt. After a long run of failed checks the recent page holds
  // no success, so older pages are read until one does: the hourly sync can still post "still working on it" and
  // retry a failed action. One page beyond that one is read too: pages are in creation order, so a check that
  // ended later can sit just past the boundary.
  const ends = new Set()
  for (let page = 1; page <= PAGES; page++) {
    const covered = ends.size > 0 && (!since || Math.min(...ends) <= since)
    const { workflow_runs: runs } = await get(`/actions/workflows/uptime.yml/runs?branch=master&per_page=${RECENT}&page=${page}`)
    for (const r of runs) if (r.run_number) numbers.push(Number(r.run_number))
    // a run that was never re-run and did not succeed needs no look at its jobs (API allowance in a long outage)
    for (const end of await endsOf(runs.filter((r) => r.run_attempt > 1 || r.conclusion === 'success' || !r.conclusion).map(listedRun))) ends.add(end)
    if (covered || !runs.length) break
  }
  // the triggering run is added to what the list holds; an old one never stands in for a newer check.
  // A trigger older than every check the list holds is a re-run of a past check: added, it could make a stored
  // mark look covered and bridge checks nobody read (seventh Codex review), so the list's own checks decide.
  // A trigger the list does not show yet may only be added when the run just before it is listed (ninth Codex
  // review: a list lagging by two runs would let the trigger jump over a recovery nobody read). Run numbers count
  // up one by one per workflow; a gap stops the sync and the next one reads the list again.
  let triggerAccepted = false
  if (trigger) {
    const listed = looked.has(String(trigger))
    for (const end of await endsOf([{ id: String(trigger), success: !!triggerSuccess, number: triggerNumber }])) {
      // a re-run of a past check is left out BEFORE its predecessor is asked for (eleventh Codex review: an old
      // re-run's predecessor is long off the list, so it stopped the sync)
      if (ends.size && end < Math.min(...ends)) continue
      // (tenth Codex review: a higher number listed proves nothing about the run just before the trigger)
      if (!listed && triggerNumber && !numbers.includes(triggerNumber - 1)) {
        throw new Error(`Uptime CI run #${triggerNumber} is not listed yet and neither is the run before it: the next sync reads the list again`)
      }
      ends.add(end)
      triggerAccepted = true
    }
  }
  const latest = Math.max(0, ...ends)
  const before = unsettled.filter((u) => latest > u.started)
  if (before.length) throw new Error(`Uptime CI run ${before[0].id} is not finished but a check that ended after it started is: the next sync reads it again`)
  if (!ends.size) throw new Error('no successful Uptime CI check found')
  // A RUN NUMBER MISSING ABOVE THE MARK (tenth Codex review): the list skipped a run (it lags, or the run is on
  // another branch), and its result is unknown, so no streak may be carried across it. Only the latest check, by
  // when it ENDED, is handed on (eleventh Codex review: run numbers are creation order, not completion order, so
  // cutting by number kept two failures and dropped the recovery that ended between them; and cutting away every
  // success stopped the hourly retry). The checks left out go to `info.skipped`: breakGaps then restarts every
  // streak older than the latest check, a record without a mark included. That only ever delays a change by a
  // check, and it never stops the sync. Once the mark is past the gap, the gap no longer matters.
  // (a trigger number counts only with its trigger: the workflow passes both for master runs alone; and only when
  // its check was taken - twelfth Codex review: an old re-run left out above made a gap that was not there)
  const seen = new Set([...numbers, ...(triggerAccepted && triggerNumber ? [triggerNumber] : [])])
  if (seen.size > 1) {
    // The scan starts at the stored mark's OWN run, or lower when a check that ended after the mark was created
    // before it (twelfth Codex review: the highest number that ended by the mark hid a missing run between the
    // mark's run and a later one). Without the mark's own run number, every listed number is scanned.
    const own = since ? numberOf.get(since) : 0
    const after = [...ends].filter((e) => e > since).map((e) => numberOf.get(e)).filter(Boolean)
    const top = Math.max(...seen)
    const floor = own ? Math.min(own, ...after) : Math.min(...seen)
    let gap = 0
    for (let n = top - 1; n > floor; n--) if (!seen.has(n)) { gap = n; break }
    if (gap) {
      const last = Math.max(...ends)
      info.skipped = [...ends].filter((e) => e !== last).sort((a, b) => a - b)
      return [last]
    }
  }
  const sorted = [...ends].sort((a, b) => a - b)
  // checks before the mark are counted already; the latest one always stays (the hourly safety net judges it)
  return since ? sorted.filter((e, i) => e >= since || i === sorted.length - 1) : sorted
}

/**
 * Pure: the oldest check mark among the mapped services' stored records, or 0 when there is none or a record
 * has no mark yet (such a record takes only the latest check anyway: decide.mjs plan).
 */
export function oldestMark(state, components) {
  const marks = Object.entries(state || {}).filter(([slug]) => !components || components[slug]).map(([, s]) => s?.check)
  if (!marks.length || marks.some((m) => !m)) return 0
  return Math.min(...marks)
}

/** The stored incident state (incident-state branch), or {} when there is none yet. */
async function storedState(get) {
  try {
    const r = await get('/contents/incidents-state.json?ref=incident-state')
    return JSON.parse(Buffer.from(r.content, 'base64').toString('utf8'))
  } catch { return {} }
}

/** The check that ended last (epoch seconds). */
export async function lastCheck(get, trigger) {
  return (await checkEnds(get, trigger)).at(-1)
}

async function get(path) {
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
  })
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${path}`)
  return res.json()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { components } = JSON.parse(fs.readFileSync('statuspage.json', 'utf8'))
  const triggerSuccess = process.env.TRIGGER_ATTEMPT === '1' && process.env.TRIGGER_CONCLUSION === 'success'
  const info = {}
  const ats = await checkEnds(get, process.env.TRIGGER, oldestMark(await storedState(get), components), triggerSuccess, Number(process.env.TRIGGER_NUMBER) || 0, info)
  const at = ats.at(-1)
  const out = `end=${new Date(at * 1000).toISOString()}\nat=${at}\nats=${ats.join(' ')}\nskipped=${info.skipped.join(' ')}\n`
  console.log(out.trim())
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, out)
}
