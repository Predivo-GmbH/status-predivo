// THE RULES of the self-healing status page, as one pure function (no network, no clock of its own),
// so every case is tested offline. incident-sync.mjs feeds it the latest Upptime verdicts and the
// stored state, then carries out the actions it returns.
//
// Rules (Playbook docs/PLAN-self-healing-status-page-2026-10-01.md, section 3A; Roger 2026-10-01):
//   - a service counts as failing only after 2 failed checks in a row (one blip does nothing);
//     a check that got no answer at all counts only if a second probe from another runner gets none either
//     (18.12.2026, second-probe.mjs);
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
 *                            { unconfirmed: { [slug]: true } } - this run's failure of slug got no answer, but the
 *                            second probe got the normal one (see second-probe.mjs): it does not count
 * @returns {{ state: object, actions: object[] }}
 */
export function decide(state, verdicts, now, opts = {}) {
  const next = structuredClone(state || {})
  const actions = []
  // a failure the second probe contradicted is no failure, also for another service's content hold ("alone").
  // The service's own counting takes the first read's decision (isUnconfirmed); for "alone" a failure is left out
  // when that decision OR this run's probe contradicts it: either way the site answered, and leaving it out only
  // keeps another service's hold, it never opens anything (also for an older check read out of order).
  const unconfirmedNow = Object.fromEntries(Object.entries(verdicts).map(([k, v]) => [k, isUnconfirmed(state?.[k], v, k, opts)]))
  // ...except a failure the first read of that check already COUNTED (s.counted, the last counted failing checks;
  // also when newer checks were counted since): a later probe answer must not take it out of "alone", or the retry of
  // another service's failed public action turns into a fresh hold (codex review of #422, rounds 1 and 2). A record
  // from before s.counted existed knows only its latest check.
  const countedFailure = (k) => !!opts.check && (
    (Array.isArray(state?.[k]?.counted) && state[k].counted.includes(opts.check)) ||
    (!Array.isArray(state?.[k]?.counted) && state?.[k]?.check === opts.check && state[k].down > 0 &&
      !(Array.isArray(state[k].unconfirmed) && state[k].unconfirmed.includes(opts.check))))
  const failingSlugs = Object.entries(verdicts).filter(([k, v]) => v !== 'up' && !unconfirmedNow[k] && (!opts.unconfirmed?.[k] || countedFailure(k))).map(([k]) => k)
  for (const [slug, verdict] of Object.entries(verdicts)) {
    const known = !!next[slug]
    if (!COMPONENT[verdict]) throw new Error(`unknown verdict "${verdict}" for ${slug}`)
    const s = next[slug] || (next[slug] = { down: 0, up: 0, component: 'operational', incident: null, lastResolved: null })
    const failing = verdict !== 'up'
    // ONE CHECK COUNTS ONCE (13.12.2026). Several syncs can read the same Upptime result (the hourly schedule
    // 20 s after the run's own sync): one failed check counted as "2 in a row", four incidents opened and
    // subscribers were emailed about services that had already answered again. A record written before this
    // rule carries no check: what it reads first it may already have counted, so it only takes over the mark.
    // Results older than the ones already counted change nothing.
    // (an older check read out of order still keeps a contradiction it shows for the first time, for later re-reads)
    // A record from before s.counted existed: its latest check, if it was a counted failure, is seeded before the mark
    // moves on, so a later re-read of that check still finds it counted (codex review of #422, round 4).
    // Every record read with a check carries the list from then on (an empty one for a record with no mark), so a
    // re-read never falls back to the legacy guess in countedFailure (codex review of #422, round 5).
    if (opts.check && !Array.isArray(s.counted)) {
      s.counted = s.check && s.down > 0 && !(Array.isArray(s.unconfirmed) && s.unconfirmed.includes(s.check)) ? [s.check] : []
    }
    if (opts.check && s.check > opts.check) {
      // The first read of an older check decides, also for another service's "alone": a contradiction is kept in
      // s.unconfirmed, a confirmed failure in s.counted (the newer streak is not touched); a check already in either
      // list keeps its first decision (codex review of #422, rounds 3 and 4).
      const decided = (Array.isArray(s.counted) && s.counted.includes(opts.check)) ||
        (Array.isArray(s.unconfirmed) && s.unconfirmed.includes(opts.check))
      if (failing && !decided) {
        if (opts.unconfirmed?.[slug]) s.unconfirmed = keepUnconfirmed(s.unconfirmed, opts.check)
        else s.counted = keepUnconfirmed(s.counted, opts.check)
      }
      continue
    }
    // (a verdict that contradicts such a record's streak was certainly not counted yet)
    const contradicts = failing ? s.up > 0 : s.down > 0
    const counts = !opts.check || (s.check ? opts.check > s.check : !known || contradicts)
    if (opts.check) s.check = opts.check
    // A failure this read does not count (a record with no mark) but this run's probe contradicts: it was left out of
    // "alone" above, so the contradiction is kept for a re-read of the same check (codex review of #422, round 5).
    if (!counts && failing && opts.check && opts.unconfirmed?.[slug] && !s.counted.includes(opts.check)) {
      s.unconfirmed = keepUnconfirmed(s.unconfirmed, opts.check)
    }
    // A FAILURE THE SECOND PROBE CONTRADICTS IS NO FAILURE (20.12.2026, port of status-mitchind #60;
    // scripts/lib/second-probe.mjs). The first runner got no answer, the sync job's runner got the service's normal
    // answer: the fault was that runner's route. The check is marked as read, a failure streak ends (the service
    // answered), and nothing public happens: no incident, no colour, no email, and an incident already open is left
    // as it is (no step towards resolving). The second probe also saw the check word, so a content hold ends as on a
    // good check. The FIRST read of a check decides: the hourly re-read may probe again and get another answer, and
    // must not turn the same check into a counted failure (s.unconfirmed holds the last contradicted checks).
    if (unconfirmedNow[slug]) {
      if (counts) {
        s.down = 0
        if (opts.check) s.unconfirmed = keepUnconfirmed(s.unconfirmed, opts.check)
        if (s.held) { s.lastHeld = { since: s.held.since, until: now }; delete s.held }
      }
      actions.push({ type: 'unconfirmed', slug })
      continue
    }
    if (failing) s.up = 0; else s.down = 0
    if (counts) { if (failing) s.down += 1; else s.up += 1 }
    if (counts && failing && opts.check) s.counted = keepUnconfirmed(s.counted, opts.check)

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

/**
 * Pure: is this result of a service a failure the second probe contradicted? s = the service's stored state before
 * this run. A check read for the first time takes this run's probe (opts.unconfirmed); a check read again keeps
 * what its first read decided (s.unconfirmed), whatever the probe answers now. Mirrors the counting in decide().
 */
export function isUnconfirmed(s, verdict, slug, opts = {}) {
  if (verdict === 'up') return false
  // a check read before keeps its first decision, also when newer checks have been counted since
  // (a check whose failure was counted stays counted, whatever was recorded later)
  const stored = !!opts.check && Array.isArray(s?.unconfirmed) && s.unconfirmed.includes(opts.check) &&
    !(Array.isArray(s?.counted) && s.counted.includes(opts.check))
  if (opts.check && s?.check > opts.check) return stored
  const counts = !opts.check || (s?.check ? opts.check > s.check : !s || s.up > 0)
  return counts ? !!opts.unconfirmed?.[slug] : stored
}

/** How many contradicted checks a service keeps (the hourly re-read reaches back one check, rarely more). */
export const UNCONFIRMED_KEPT = 10
const keepUnconfirmed = (list, check) => [...new Set([...(Array.isArray(list) ? list : []), check])].sort((a, b) => a - b).slice(-UNCONFIRMED_KEPT)

/**
 * Pure: what is kept for a service whose public action failed: the incident as it was, so the action is
 * tried again, and the checks as counted, so the retry needs no further check.
 */
export function undoAction(before, after) {
  if (!before) return undefined
  // how each check was counted (counted / contradicted) belongs to the checks, so it is kept like the counts
  return {
    ...structuredClone(before), down: after.down, up: after.up, ...(after.check && { check: after.check }),
    ...(after.counted && { counted: structuredClone(after.counted) }), ...(after.unconfirmed && { unconfirmed: structuredClone(after.unconfirmed) }),
  }
}
