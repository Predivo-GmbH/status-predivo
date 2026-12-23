// THE CHECK'S OWN FILE WINS (23.12.2026). Upptime writes two records of a check:
//   - history/<slug>.yml ("status: up", "code: 200"), in the same commit as the check itself;
//   - history/summary.json, rebuilt at the end of the run from GitHub's list of commits to each history file,
//     read while that same run is still pushing - and rebuilt again only on the NEXT status change.
// On 23.12.2026 at 13:47 UTC the website came back: history/website.yml said "up, 200" at 13:47:16, but the
// summary written at 13:47:42 still said "website: down". The sync took the verdict from summary.json and the
// code from history/website.yml, read "down with code 200" (a content failure, decide.mjs) and held a working
// website for 30 minutes; at the end of the hold it would have opened a public incident and emailed subscribers
// about an outage that had ended. So the status in history/<slug>.yml is the verdict, and summary.json is only
// the fallback for a service whose history file cannot be read or carries no known status.
export const VERDICTS = new Set(['up', 'down', 'degraded'])

/** Pure: "status: <x>" from the text of a history/<slug>.yml, or null. */
export function historyStatus(text) {
  const m = String(text || '').match(/^status:\s*([a-z]+)\s*$/m)
  return m && VERDICTS.has(m[1]) ? m[1] : null
}

/**
 * Pure: { slug: verdict } for the services the page maps.
 * @param {Array<{slug: string, status: string}>} summary   history/summary.json
 * @param {object} components                               statuspage.json components ({ slug: componentId })
 * @param {(slug: string) => string|null} readHistory       the text of history/<slug>.yml, or null
 */
export function verdictsFrom(summary, components, readHistory) {
  return Object.fromEntries(summary.filter((s) => components[s.slug]).map((s) => {
    let own = null
    try { own = historyStatus(readHistory(s.slug)) } catch { own = null }
    return [s.slug, own || s.status]
  }))
}
