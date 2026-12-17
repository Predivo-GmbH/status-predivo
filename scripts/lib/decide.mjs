// THE RULES of the self-healing status page, as one pure function (no network, no clock of its own),
// so every case is tested offline. incident-sync.mjs feeds it the latest Upptime verdicts and the
// stored state, then carries out the actions it returns.
//
// Rules (Playbook docs/PLAN-self-healing-status-page-2026-10-01.md, section 3A; Roger 2026-10-01):
//   - a service counts as failing only after 2 failed checks in a row (one blip does nothing);
//   - then ONE incident opens (or the last one reopens if it closed less than 60 min ago), and
//     subscribers are emailed;
//   - while it fails and nobody has posted for 60 min, a fixed "still working on it" line goes up;
//   - the first good check moves the incident to "monitoring" and turns the service green;
//   - 3 good checks in a row resolve it, and subscribers are emailed again.
//   Emails go out on open and on close only (Roger, 2026-10-01: "the email question, yes").

export const OPEN_AFTER = 2
export const RESOLVE_AFTER = 3
export const REOPEN_WINDOW_MIN = 60
export const SILENCE_MIN = 60
// A CONTENT FAILURE IS HELD BACK (Roger 2026-12-11, «Yes, build all four guards»). On 11.12.2026 the portal
// answered HTTP 200 all night, but a page wording change hid the words the check looks for: the public page
// showed a major outage for 6.5 h and subscribers were emailed. Now a failure where the service answers with
// its normal code and only the words are missing opens NO public incident for CONTENT_HOLD_MIN, unless a
// second service on the page fails at the same time (then it is real, e.g. a host error page everywhere).
// While held, the state carries `held`; production-monitor turns that into an urgent board row.
export const CONTENT_HOLD_MIN = 30
const COMPONENT = { up: 'operational', degraded: 'degraded_performance', down: 'major_outage' }

const minutes = (a, b) => (new Date(a) - new Date(b)) / 60000

/**
 * Pure: is this failure a CONTENT failure? Upptime said "down" although the service answered with the
 * code it normally answers (statuspage.json `content_checks: { slug: [codes] }`), so only the words were
 * missing. A service without a text check (e.g. the mail server) is never a content failure.
 */
export function contentFailure(slug, verdict, code, cfg) {
  const codes = cfg?.content_checks?.[slug]
  return verdict !== 'up' && Array.isArray(codes) && codes.includes(Number(code))
}

/**
 * @param {object} state      { [slug]: { down, up, component, incident: {id, status, kind, lastPostAt}|null, lastResolved: {id, at}|null, held?: {since} } }
 * @param {object} verdicts   { [slug]: 'up' | 'down' | 'degraded' }   (Upptime, this run)
 * @param {string} now        ISO time of this run
 * @param {object} [opts]     { content: { [slug]: true } } - this run's failure of slug is a content failure
 *                            { check: number } - when the Uptime CI run that produced the verdicts ended
 * @returns {{ state: object, actions: object[] }}
 */
export function decide(state, verdicts, now, opts = {}) {
  const next = structuredClone(state || {})
  const actions = []
  // a failure from before that service's resolution is ignored below, so it does not corroborate another
  // service's failure either (tenth Codex review: it ended a content hold and opened an incident)
  const ignored = (slug) => opts.check && next[slug]?.lastResolved?.at && opts.check * 1000 <= Date.parse(next[slug].lastResolved.at)
  const failingSlugs = Object.entries(verdicts).filter(([k, v]) => v !== 'up' && !ignored(k)).map(([k]) => k)
  for (const [slug, verdict] of Object.entries(verdicts)) {
    const known = !!next[slug]
    if (!COMPONENT[verdict]) throw new Error(`unknown verdict "${verdict}" for ${slug}`)
    const s = next[slug] || (next[slug] = { down: 0, up: 0, component: 'operational', incident: null, lastResolved: null })
    const failing = verdict !== 'up'
    // A failure that ended before the incident was resolved (by us or by a person on Statuspage) never counts
    // toward opening it again (eighth Codex review: two caught-up failures from before a manual resolution reopened it).
    // Known before the mark is re-read below (eleventh Codex review: the re-read set down = 1 from such a failure).
    const beforeResolved = failing && opts.check && s.lastResolved?.at && opts.check * 1000 <= Date.parse(s.lastResolved.at)
    // ONE CHECK COUNTS ONCE (13.12.2026). Several syncs can read the same Upptime result (the hourly schedule
    // 20 s after the run's own sync): one failed check counted as "2 in a row", four incidents opened and
    // subscribers were emailed about services that had already answered again. A record written before this
    // rule carries no check: what it reads first it may already have counted, so it only takes over the mark.
    // Results older than the ones already counted change nothing.
    // THE CHECK AT THE MARK, READ FROM ITS OWN FILE (tenth Codex review): a mark stored before verdicts came from
    // history/<slug>.yml may carry a verdict read from a lagging summary.json. When that check's own file
    // contradicts the stored streak, the streak restarts at that check (counted once, as 1), and a recovery ends a
    // content hold, before any newer check is counted on top of it.
    if (opts.check && s.check === opts.check && (failing ? s.up > 0 : s.down > 0)) {
      if (failing) { s.up = 0; s.down = beforeResolved ? 0 : 1 } else { s.down = 0; s.up = 1 }
      if (!failing && s.held) { s.lastHeld = { since: s.held.since, until: now }; delete s.held }
    }
    // A catch-up check (opts.replay, an older one in a batch) that is already counted is not judged again at all.
    if (opts.check && (s.check > opts.check || (opts.replay && s.check >= opts.check))) continue
    // (a verdict that contradicts such a record's streak was certainly not counted yet)
    const contradicts = failing ? s.up > 0 : s.down > 0
    const counts = !opts.check || (s.check ? opts.check > s.check : !known || contradicts)
    if (opts.check) s.check = opts.check
    if (failing) s.up = 0; else s.down = 0
    if (counts && !beforeResolved) { if (failing) s.down += 1; else s.up += 1 }
    // ...and is not judged either: it starts no hold and posts nothing (ninth Codex review)
    if (beforeResolved) continue
    // A CATCH-UP CHECK ONLY COUNTS (17.12.2026, third Codex review of status-mitchind#32): it moves the streaks
    // and nothing else - no colour, no incident action, no hold, no timer. Only the latest check of a batch is
    // judged in full, at the clock, against the incident as Statuspage shows it now.
    // (a recovery still ends a content hold, so a new failure starts a new one)
    if (opts.replay) { if (!failing && s.held) { s.lastHeld = { since: s.held.since, until: now }; delete s.held } continue }

    // what the service should show: red only after OPEN_AFTER failures, green on the first good check
    let wantComponent = s.component
    if (failing && s.down >= OPEN_AFTER) wantComponent = COMPONENT[verdict]
    if (!failing) wantComponent = 'operational'

    const inc = s.incident
    // The content hold: only before an incident exists, only while no other service fails.
    const alone = failingSlugs.length === 1
    if (failing && !inc && opts.content?.[slug] && alone) {
      s.held = s.held || { since: now }
      if (minutes(now, s.held.since) < CONTENT_HOLD_MIN) {
        actions.push({ type: 'hold', slug, since: s.held.since })
        continue // nothing public: the colour stays, no incident, no email
      }
    }
    if (!failing && s.held) { s.lastHeld = { since: s.held.since, until: now }; delete s.held }

    if (failing && s.down >= OPEN_AFTER) {
      if (!inc) {
        if (s.held) { s.lastHeld = { since: s.held.since, until: now, opened: true }; delete s.held }
        const recent = s.lastResolved && minutes(now, s.lastResolved.at) < REOPEN_WINDOW_MIN
        actions.push({ type: recent ? 'reopen' : 'open', slug, kind: verdict, id: recent ? s.lastResolved.id : undefined, component: wantComponent, notify: true })
        s.incident = { id: recent ? s.lastResolved.id : null, status: 'investigating', kind: verdict, lastPostAt: now }
        s.lastResolved = null
      } else if (inc.status === 'monitoring') {
        // it failed again while we were watching: back to investigating, no second email
        actions.push({ type: 'relapse', slug, kind: verdict, id: inc.id, component: wantComponent, notify: false })
        inc.status = 'investigating'; inc.lastPostAt = now
      } else if (minutes(now, inc.lastPostAt) >= SILENCE_MIN) {
        actions.push({ type: 'still', slug, id: inc.id, notify: false })
        inc.lastPostAt = now
      }
    }
    if (!failing && inc) {
      if (s.up >= RESOLVE_AFTER) {
        actions.push({ type: 'resolve', slug, id: inc.id, component: 'operational', notify: true })
        s.lastResolved = { id: inc.id, at: now }
        s.incident = null
      } else if (inc.status !== 'monitoring') {
        actions.push({ type: 'monitoring', slug, id: inc.id, component: 'operational', notify: false })
        inc.status = 'monitoring'; inc.lastPostAt = now
      }
    }
    // a colour change that no incident action carries (e.g. recovery after a single blip never opened one)
    if (wantComponent !== s.component && !actions.some((a) => a.slug === slug && a.component)) {
      actions.push({ type: 'component', slug, component: wantComponent })
    }
    s.component = wantComponent
  }
  return { state: next, actions }
}

export const VERDICTS = Object.keys(COMPONENT)

/**
 * Pure: which of a batch of checks are used (17.12.2026, Codex on status-mitchind#32).
 *   - a mapped service's record written before check marks existed cannot tell which older checks it already
 *     counted, so while one exists only the latest check is used (as before); after that run all have a mark;
 *   - the older checks are catch-up (replay): they only count (decide). The latest is judged in full at `now`.
 * @param {object} state       the stored state
 * @param {number[]} ats       check end times, epoch seconds
 * @param {string} now         ISO time of this run
 * @param {object} components  statuspage.json components: only mapped services decide (retired ones are ignored)
 * @returns {Array<{check: number|undefined, at: string, replay: boolean}>}
 */
export function plan(state, ats, now, components) {
  const sorted = [...new Set((ats || []).filter(Boolean))].sort((a, b) => a - b)
  if (!sorted.length) return [{ check: undefined, at: now, replay: false }]
  const legacy = Object.entries(state || {}).some(([slug, s]) => (!components || components[slug]) && !s.check)
  const used = legacy ? sorted.slice(-1) : sorted
  return used.map((check, i) => ({ check, at: now, replay: i < used.length - 1 }))
}

/**
 * Pure: a streak is never carried across checks nobody saw (17.12.2026, Codex on status-mitchind#32). Before a
 * batch: a mapped service whose stored mark is older than the batch's first check and not in the list (the
 * history between them was not read: too many pages, or the state could not be read when listing) starts its
 * streaks again. Within a batch: a catch-up snapshot with no verdict for a service does the same.
 * A record without a mark, when plan() discarded older checks it read (sixth Codex review: a recovery among them
 * was lost and a held content failure opened at once), starts again too: its streaks and hold go, and its mark
 * moves to the newest discarded check, so the latest check counts once on a clean streak.
 * Starting again only ever delays a change of state by a few checks; it never opens or closes anything.
 * @param {number[]} [read]  every check read, including the ones plan() discarded
 * @returns {object} a new state
 */
export function breakGaps(state, ats, components, read) {
  const next = structuredClone(state || {})
  const listed = new Set((ats || []).filter(Boolean))
  const first = Math.min(...listed)
  const skipped = (read || []).filter((c) => c && c < first)
  const lastSkipped = skipped.length ? Math.max(...skipped) : 0
  for (const [slug, s] of Object.entries(next)) {
    if (components && !components[slug]) continue
    if (s.check && s.check < first && !listed.has(s.check)) { s.down = 0; s.up = 0; delete s.held }
    else if (!s.check && lastSkipped) { s.down = 0; s.up = 0; delete s.held; s.check = lastSkipped }
  }
  return next
}

/**
 * Pure: a snapshot that names no verdict for a tracked, mapped service breaks that service's streaks, if the
 * snapshot is newer than what the service already counted, and moves its mark on (so catch-up never keeps
 * reaching back for a service that has no results).
 */
export function breakMissing(state, verdicts, components, check) {
  const next = structuredClone(state || {})
  for (const [slug, s] of Object.entries(next)) {
    if (components && !components[slug]) continue
    if (verdicts[slug] || !check || (s.check && s.check >= check)) continue
    s.down = 0; s.up = 0; s.check = check; delete s.held // a new failure gets its own hold
  }
  return next
}

/**
 * Pure: the verdict of ONE check per mapped service (17.12.2026, Codex on status-mitchind#32). The check itself
 * writes history/<slug>.yml ("status: up"); summary.json is rewritten by another workflow and can lag behind it
 * (status-mitchind commit 2b9d5007: website.yml up, summary.json down). Read from summary.json, an earlier failure could be
 * stamped with a newer check's time and counted twice. summary.json is only used for a service whose own file
 * names no status.
 * @param {Array<{slug: string, status: string}>} summary   history/summary.json
 * @param {object} own         { [slug]: status from history/<slug>.yml, or null }
 * @param {object} components  statuspage.json components: { [slug]: componentId }
 */
export function pickVerdicts(summary, own, components) {
  const listed = Object.fromEntries((summary || []).map((s) => [s.slug, s.status]))
  // only services with a component id decide, as everywhere else (seventh Codex review)
  return Object.fromEntries(Object.entries(components || {}).filter(([, id]) => id).map(([slug]) => [slug, own?.[slug] || listed[slug]]).filter(([, v]) => v))
}

/**
 * Pure: what is kept for a service whose public action failed: the incident as it was, so the action is
 * tried again, and the checks as counted, so the retry needs no further check.
 */
export function undoAction(before, after) {
  if (!before) return undefined
  return { ...structuredClone(before), down: after.down, up: after.up, ...(after.check && { check: after.check }) }
}
