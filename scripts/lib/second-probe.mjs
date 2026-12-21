// THE SECOND PROBE (18.12.2026 in status-mitchind #60, ported here 20.12.2026). Upptime checks from one GitHub
// runner. On 17 to 20.12.2026 runners in some networks got no answer at all from our one web host (HTTP 0, curl
// timeout on every attempt; the mail server on the same address: tcp-ping timeout) while the sign-in service in
// the same run, and the office, got normal answers: four public incidents at a time (website, client portal,
// contact form, email), each emailed to subscribers, each later explained as the check's fault.
// So a failure in which the service gave NO answer is asked again from the runner of the sync job, a separate
// machine. If that probe gets the service's normal answer, the failure was the first runner's route, not the
// service, and it does not count towards an incident (decide.mjs, opts.unconfirmed). If it gets no normal answer
// either, the failure stands and counts as before, so a real outage still opens an incident.
// Only a no-answer failure is asked again: a service that answered with an error code did answer.
//
// statuspage.json `second_probe: { <slug>: { url, codes?, text? } }`:
//   https://...       one GET; normal = one of `codes` (default 200) with `text` in the body when one is set
//   tls://host:port   the mail server (Upptime's tcp-ping): normal = the TLS handshake succeeds with a valid
//                     certificate for host, and the server's first words contain `text` when one is set
//                     (e.g. "220", the mail server's greeting)
import tls from 'node:tls'

export const SECOND_PROBE_TIMEOUT_MS = 20000

/**
 * Pure: should this failure be asked again? Only a failing verdict of a service with a second probe configured
 * (statuspage.json `second_probe`) whose check recorded no HTTP answer (code 0 or none).
 */
export function wantsSecondProbe(slug, verdict, code, cfg) {
  return verdict !== 'up' && !!cfg?.second_probe?.[slug]?.url && !(Number(code) > 0)
}

/** Pure: "tls://host:port" -> { host, port }, anything else -> null. */
export function tlsTarget(url) {
  const m = /^tls:\/\/([a-z0-9.-]+):(\d{1,5})$/i.exec(String(url || ''))
  if (!m) return null
  const port = Number(m[2])
  return port > 0 && port < 65536 ? { host: m[1], port } : null
}

/**
 * Ask the service once from this runner. true = it gave its normal answer; false = anything else, including no
 * answer within the time limit. Never throws: a probe that cannot run confirms the failure, so the first verdict
 * stands.
 */
export async function secondProbe(probe, { fetchImpl = fetch, connectImpl = tls.connect, timeoutMs = SECOND_PROBE_TIMEOUT_MS } = {}) {
  try {
    const target = tlsTarget(probe.url)
    if (target) return await tlsProbe(target, probe.text, connectImpl, timeoutMs)
    if (!/^https?:\/\//i.test(String(probe.url || ''))) return false
    // an answer slower than Upptime's own limit (statuspage.json max_ms = .upptimerc.yml maxResponseTime) is no
    // normal answer: both runners then saw a problem (codex review of #422)
    const maxMs = Number(probe.max_ms) > 0 ? Number(probe.max_ms) : Infinity
    const started = Date.now()
    const r = await fetchImpl(probe.url, {
      signal: AbortSignal.timeout(Math.min(timeoutMs, maxMs)), redirect: 'follow',
      headers: { 'User-Agent': 'Predivo-GmbH status second probe', 'Cache-Control': 'no-cache' },
    })
    const body = await r.text()
    if (Date.now() - started > maxMs) return false
    const codes = Array.isArray(probe.codes) && probe.codes.length ? probe.codes.map(Number) : [200]
    return codes.includes(r.status) && (!probe.text || body.includes(probe.text))
  } catch {
    return false
  }
}

/** One TLS connection: resolves true only on a verified handshake (and the greeting word, when one is set). */
function tlsProbe({ host, port }, text, connectImpl, timeoutMs) {
  return new Promise((resolve) => {
    let done = false
    let socket = null
    const finish = (ok) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { socket?.destroy() } catch { /* already closed */ }
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    let seen = ''
    try {
      socket = connectImpl({ host, port, servername: host, rejectUnauthorized: true }, () => {
        if (!text) finish(socket.authorized !== false)
      })
    } catch {
      finish(false)
      return
    }
    // the greeting is a reply CODE: the first reply must start with it, followed by a space, a dash or the line end
    // (codex review of #422: "421 ... 192.0.2.220" is a refusal, not a greeting). It may arrive in pieces.
    socket.on('data', (chunk) => {
      seen = (seen + String(chunk)).slice(0, 2048)
      if (!text) return
      if (seen.length > text.length) {
        finish(seen.startsWith(text) && /[ \-\r\n]/.test(seen[text.length]) && socket.authorized !== false)
      } else if (!text.startsWith(seen)) finish(false)
    })
    socket.on('error', () => finish(false))
    socket.on('close', () => finish(false))
  })
}
