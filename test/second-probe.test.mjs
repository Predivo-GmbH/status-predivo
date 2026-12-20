// THE SECOND PROBE (18.12.2026): a check that got no answer at all is asked again from the sync job's runner;
// when that runner gets the site's normal answer, the failure was the first runner's route and does not count.
// Run: node --test test/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import { decide, OPEN_AFTER, undoAction } from '../scripts/lib/decide.mjs'
import { wantsSecondProbe, secondProbe, tlsTarget } from '../scripts/lib/second-probe.mjs'

const T0 = Date.parse('2026-12-18T13:37:00Z')
const at = (min) => new Date(T0 + min * 60000).toISOString()
const check = (min) => T0 + min * 60000
// steps: [minute, website verdict, second probe answered?]
const run = (steps, start = {}) => {
  let state = start; const log = []
  for (const [min, v, answered] of steps) {
    const r = decide(state, { website: v, signin: 'up' }, at(min), { check: check(min), unconfirmed: answered ? { website: true } : {} })
    state = r.state; log.push(...r.actions.map((a) => ({ min, ...a })))
  }
  return { state, log }
}
const opens = (log) => log.filter((a) => a.type === 'open' || a.type === 'reopen')
const pub = (log) => log.filter((a) => a.type !== 'unconfirmed')

test('18.12.2026 13:37-13:48: three no-answer checks the second probe contradicts open nothing', () => {
  const { state, log } = run([[0, 'down', true], [7, 'down', true], [11, 'down', true]])
  assert.equal(opens(log).length, 0, 'no public incident, no email')
  assert.deepEqual(pub(log), [], 'nothing public at all, not even a colour')
  assert.equal(state.website.down, 0)
  assert.equal(state.website.component, 'operational')
  assert.equal(state.website.check, check(11), 'each check is marked as read')
})

test('a real outage: the second probe gets no answer either, so the incident opens as before', () => {
  const { log } = run([[0, 'down', false], [5, 'down', false]])
  assert.equal(OPEN_AFTER, 2)
  assert.deepEqual(opens(log).map((a) => [a.min, a.type, a.notify]), [[5, 'open', true]])
})

test('a contradicted check ends a failure streak: two confirmed failures must again be in a row', () => {
  const { log } = run([[0, 'down', false], [5, 'down', true], [10, 'down', false], [15, 'down', false]])
  assert.deepEqual(opens(log).map((a) => a.min), [15])
})

test('reading a counted check again with a contradicting probe changes nothing', () => {
  const first = run([[0, 'down', false]])
  const again = decide(first.state, { website: 'down', signin: 'up' }, at(1), { check: check(0), unconfirmed: { website: true } })
  assert.equal(again.state.website.down, 1, 'the count of that check stays')
  assert.deepEqual(pub(again.actions), [])
})

test('an open incident is left as it is: no step towards monitoring or resolving, no relapse', () => {
  const opened = run([[0, 'down', false], [5, 'down', false]])
  const id = 'inc1'; opened.state.website.incident.id = id
  const { state, log } = run([[10, 'down', true], [15, 'down', true], [20, 'down', true], [25, 'down', true]], opened.state)
  assert.deepEqual(pub(log), [])
  assert.equal(state.website.incident.id, id)
  assert.equal(state.website.incident.status, 'investigating')
})

test('a good check is never affected, and the flag only works on a failure', () => {
  const r = decide({}, { website: 'up' }, at(0), { check: check(0), unconfirmed: { website: true } })
  assert.equal(r.state.website.up, 1)
  assert.ok(!r.actions.some((a) => a.type === 'unconfirmed'))
})

test('a contradicted website failure does not end the content hold of another service', () => {
  const r = decide({}, { website: 'down', signin: 'down' }, at(0), { check: check(0), content: { signin: true }, unconfirmed: { website: true } })
  assert.ok(r.actions.some((a) => a.type === 'hold' && a.slug === 'signin'), JSON.stringify(r.actions))
  assert.ok(r.state.signin.held)
})

test('a contradicted failure ends a content hold: a new missing-word failure gets its full hold again', () => {
  let s = decide({}, { website: 'down', signin: 'up' }, at(0), { check: check(0), content: { website: true } }).state
  assert.equal(s.website.held.since, at(0))
  s = decide(s, { website: 'down', signin: 'up' }, at(20), { check: check(20), unconfirmed: { website: true } }).state
  assert.ok(!s.website.held, 'the hold ended')
  assert.deepEqual(s.website.lastHeld, { since: at(0), until: at(20) })
  const log = []
  for (const m of [25, 30, 50]) {
    const r = decide(s, { website: 'down', signin: 'up' }, at(m), { check: check(m), content: { website: true } })
    s = r.state; log.push(...r.actions.map((a) => ({ m, ...a })))
  }
  assert.equal(opens(log).length, 0, 'still inside the new 30-minute hold')
  assert.equal(s.website.held.since, at(25))
})

test('the hourly re-read of a contradicted check keeps it contradicted, whatever its own probe answers', () => {
  const opened = run([[0, 'down', false], [5, 'down', false]])
  opened.state.website.incident.id = 'inc1'
  let { state } = run([[10, 'up'], [15, 'up'], [20, 'down', true]], opened.state)
  assert.equal(state.website.up, 2)
  const again = decide(state, { website: 'down', signin: 'up' }, at(21), { check: check(20), unconfirmed: {} })
  assert.deepEqual(pub(again.actions), [], 'nothing public')
  assert.equal(again.state.website.up, 2, 'the recovery streak stays')
  const next = decide(again.state, { website: 'up', signin: 'up' }, at(25), { check: check(25) })
  assert.ok(next.actions.some((a) => a.type === 'resolve'), JSON.stringify(next.actions))
})

test('the hourly re-read of a counted failure stays counted, even if its own probe now gets an answer', () => {
  const first = run([[0, 'down', false]])
  const again = decide(first.state, { website: 'down', signin: 'up' }, at(1), { check: check(0), unconfirmed: { website: true } })
  assert.equal(again.state.website.down, 1)
  assert.ok(!again.actions.some((a) => a.type === 'unconfirmed'))
})

test('a re-read keeps the contradiction for another service\'s content hold too', () => {
  // signin held since 0; at 5 only the website is read (no answer, contradicted); the same check read again with a
  // failing probe, now with signin's missing-word failure counting: the website must not end signin's hold
  let s = decide({}, { website: 'up', signin: 'down' }, at(0), { check: check(0), content: { signin: true } }).state
  s = decide(s, { website: 'down' }, at(5), { check: check(5), unconfirmed: { website: true } }).state
  const again = decide(s, { website: 'down', signin: 'down' }, at(6), { check: check(5), content: { signin: true }, unconfirmed: {} })
  assert.equal(opens(again.actions).length, 0, JSON.stringify(again.actions))
  assert.ok(again.state.signin.held, 'signin stays held')
})

test('an older contradicted check read again after newer ones still does not end another service\'s hold', () => {
  // Codex round 3: signin hold at check 1, website-only contradicted at 5, website-only good at 10, reread of 5
  let s = decide({}, { website: 'up', signin: 'down' }, at(1), { check: check(1), content: { signin: true } }).state
  s = decide(s, { website: 'down' }, at(5), { check: check(5), unconfirmed: { website: true } }).state
  s = decide(s, { website: 'up' }, at(10), { check: check(10) }).state
  s = decide(s, { website: 'down' }, at(12), { check: check(12), unconfirmed: { website: true } }).state
  const again = decide(s, { website: 'down', signin: 'down' }, at(13), { check: check(5), content: { signin: true }, unconfirmed: {} })
  assert.equal(opens(again.actions).length, 0, JSON.stringify(again.actions))
  assert.ok(again.state.signin.held, 'signin stays held')
  assert.deepEqual(again.state.website.unconfirmed, [check(5), check(12)])
})

test('an older check read for the first time after a newer one: its contradicted failure does not end a hold', () => {
  // Codex round 4: signin hold at check 1, website-only good at 3, then check 2 with a contradicted website failure
  let s = decide({}, { website: 'up', signin: 'down' }, at(1), { check: check(1), content: { signin: true } }).state
  s = decide(s, { website: 'up' }, at(3), { check: check(3) }).state
  const r = decide(s, { website: 'down', signin: 'down' }, at(12), { check: check(2), content: { signin: true }, unconfirmed: { website: true } })
  assert.equal(opens(r.actions).length, 0, JSON.stringify(r.actions))
  assert.ok(r.state.signin.held, 'signin stays held')
})

test('a contradiction first seen on an older check read out of order is kept for its re-read', () => {
  // Codex round 5: signin hold at 1, website-only good at 3, website-only check 2 contradicted, re-read of 2 with both
  let s = decide({}, { website: 'up', signin: 'down' }, at(1), { check: check(1), content: { signin: true } }).state
  s = decide(s, { website: 'up' }, at(3), { check: check(3) }).state
  s = decide(s, { website: 'down' }, at(4), { check: check(2), unconfirmed: { website: true } }).state
  assert.deepEqual(s.website.unconfirmed, [check(2)])
  assert.equal(s.website.check, check(3), 'the check mark is not rewound')
  assert.equal(s.website.up, 2, 'the streak is untouched (good at 1 and 3)')
  const r = decide(s, { website: 'down', signin: 'down' }, at(12), { check: check(2), content: { signin: true }, unconfirmed: {} })
  assert.equal(opens(r.actions).length, 0, JSON.stringify(r.actions))
  assert.ok(r.state.signin.held)
})

test('only a failure with NO answer of a service with a second probe is asked again', () => {
  const cfg = { second_probe: { website: { url: 'https://mitchind.ch/' } } }
  assert.equal(wantsSecondProbe('website', 'down', null, cfg), true, 'no code recorded')
  assert.equal(wantsSecondProbe('website', 'down', 0, cfg), true, 'HTTP 0')
  assert.equal(wantsSecondProbe('website', 'down', 503, cfg), false, 'an error code is an answer')
  assert.equal(wantsSecondProbe('website', 'down', 200, cfg), false, 'a content failure is an answer')
  assert.equal(wantsSecondProbe('website', 'up', null, cfg), false)
  assert.equal(wantsSecondProbe('signin', 'down', null, cfg), false, 'no second probe configured')
  assert.equal(wantsSecondProbe('website', 'down', null, {}), false)
})

test('secondProbe: only the normal code with the check word counts as an answer; it never throws', async () => {
  const probe = { url: 'https://mitchind.ch/', codes: [200], text: 'mitchind' }
  const fake = (status, body) => async () => ({ status, text: async () => body })
  assert.equal(await secondProbe(probe, { fetchImpl: fake(200, '<title>mitchind</title>') }), true)
  assert.equal(await secondProbe(probe, { fetchImpl: fake(200, 'parked domain') }), false, 'a host page without our word')
  assert.equal(await secondProbe(probe, { fetchImpl: fake(503, 'mitchind') }), false)
  assert.equal(await secondProbe(probe, { fetchImpl: async () => { throw new Error('timeout') } }), false)
  assert.equal(await secondProbe({ url: 'https://x/' }, { fetchImpl: fake(200, '') }), true, 'default: 200, no word')
})

test('statuspage.json: the website second probe asks the same URL for the same word as Upptime', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  const rc = fs.readFileSync(new URL('../.upptimerc.yml', import.meta.url), 'utf8')
  const p = cfg.second_probe?.website
  assert.ok(p, 'statuspage.json has second_probe.website')
  const site = rc.split(/\n\s*-\s+name:/).find((b) => /\n\s*slug:\s*website\s*\n/.test(b))
  assert.ok(site, '.upptimerc.yml lists the website')
  assert.equal(p.url, (site.match(/\n\s*url:\s*(\S+)/) || [])[1])
  assert.equal(p.text, (site.match(/__dangerous__body_down_if_text_missing:\s*"([^"]+)"/) || [])[1])
  for (const slug of Object.keys(cfg.second_probe)) assert.ok(cfg.components[slug], `${slug} is a component`)
})

test('incident-sync hands the second probe result to the rules', () => {
  const src = fs.readFileSync(new URL('../scripts/incident-sync.mjs', import.meta.url), 'utf8')
  assert.match(src, /wantsSecondProbe\(slug, v, lastCode\(slug\), cfg\)/)
  assert.match(src, /decide\(state, verdicts, now, \{ content, check, unconfirmed \}\)/)
  assert.ok(src.indexOf('await secondProbe(') < src.indexOf('await loadState()'), 'the probe waits before state, Statuspage and the clock are read')
})

// ---- status-predivo (20.12.2026): every service on the shared web host, and the mail server over TLS ----------

test('statuspage.json: every second probe asks what Upptime asks (same URL or host and port, same codes, same word)', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  const rc = fs.readFileSync(new URL('../.upptimerc.yml', import.meta.url), 'utf8')
  // the four services on the one web-host address that went silent to GitHub runners on 17-20.12.2026
  assert.deepEqual(Object.keys(cfg.second_probe).sort(), ['client-portal', 'contact-form', 'email', 'website'])
  for (const [slug, p] of Object.entries(cfg.second_probe)) {
    const site = rc.split(/\n\s*-\s+name:/).find((b) => new RegExp('\\n\\s*slug:\\s*' + slug + '\\s*\\n').test(b))
    assert.ok(site, '.upptimerc.yml lists ' + slug)
    const url = (site.match(/\n\s*url:\s*(\S+)/) || [])[1]
    if (/\n\s*check:\s*tcp-ping/.test(site)) {
      const port = (site.match(/\n\s*port:\s*(\d+)/) || [])[1]
      assert.deepEqual(tlsTarget(p.url), { host: url, port: Number(port) }, slug + ': same host and port')
    } else {
      assert.equal(p.url, url, slug + ': same URL')
      assert.equal(p.text, (site.match(/__dangerous__body_down_if_text_missing:\s*"([^"]+)"/) || [])[1], slug + ': same word')
      const codes = [...site.matchAll(/\n\s*-\s*(\d{3})\s*(?=\n)/g)].map((m) => Number(m[1]))
      assert.deepEqual(p.codes, codes.length ? codes : [200], slug + ': same codes')
    }
  }
})

test('tlsTarget: only tls://host:port is a mail-server probe', () => {
  assert.deepEqual(tlsTarget('tls://mail.predivo.ch:465'), { host: 'mail.predivo.ch', port: 465 })
  for (const u of ['https://predivo.ch', 'tls://mail.predivo.ch', 'tls://mail.predivo.ch:0', 'tls://mail.predivo.ch:70000', 'tls://a b:465', '', undefined]) {
    assert.equal(tlsTarget(u), null, String(u))
  }
})

/** A fake tls.connect: script decides what the fake server does after the handshake. */
function fakeConnect(script) {
  return (opts, onSecure) => {
    const handlers = {}
    const sock = {
      opts, authorized: script.authorized !== false, destroyed: false,
      on(ev, fn) { handlers[ev] = fn; return sock },
      destroy() { sock.destroyed = true },
    }
    setTimeout(() => {
      if (script.error) return handlers.error?.(new Error(script.error))
      if (script.silent) return
      onSecure()
      for (const d of script.data || []) handlers.data?.(Buffer.from(d))
      if (script.close) handlers.close?.()
    }, 1)
    return sock
  }
}

test('secondProbe over TLS: a verified handshake with the greeting word is the normal answer', async () => {
  const probe = { url: 'tls://mail.predivo.ch:465', text: '220' }
  let seen = null
  const ok = await secondProbe(probe, { connectImpl: (o, cb) => { seen = o; return fakeConnect({ data: ['220 mail ESMTP\r\n'] })(o, cb) } })
  assert.equal(ok, true)
  assert.deepEqual([seen.host, seen.port, seen.servername, seen.rejectUnauthorized], ['mail.predivo.ch', 465, 'mail.predivo.ch', true])
  // the greeting may arrive in pieces
  assert.equal(await secondProbe(probe, { connectImpl: fakeConnect({ data: ['2', '20 hi'] }) }), true)
  // no word configured: the verified handshake alone is the answer
  assert.equal(await secondProbe({ url: 'tls://mail.predivo.ch:465' }, { connectImpl: fakeConnect({}) }), true)
})

test('secondProbe over TLS: no answer, an error, a closed line, a wrong greeting or a bad certificate is no answer', async () => {
  const probe = { url: 'tls://mail.predivo.ch:465', text: '220' }
  assert.equal(await secondProbe(probe, { connectImpl: fakeConnect({ silent: true }), timeoutMs: 30 }), false)
  assert.equal(await secondProbe(probe, { connectImpl: fakeConnect({ error: 'ECONNREFUSED' }) }), false)
  assert.equal(await secondProbe(probe, { connectImpl: fakeConnect({ close: true }) }), false)
  assert.equal(await secondProbe(probe, { connectImpl: fakeConnect({ data: ['554 go away'], close: true }) }), false)
  assert.equal(await secondProbe(probe, { connectImpl: fakeConnect({ authorized: false, data: ['220 hi'] }) }), false)
  assert.equal(await secondProbe(probe, { connectImpl: () => { throw new Error('boom') } }), false)
  // a URL that is neither https nor tls is never fetched
  let fetched = false
  assert.equal(await secondProbe({ url: 'ftp://predivo.ch' }, { fetchImpl: async () => { fetched = true } }), false)
  assert.equal(fetched, false)
})

test('codex #422: the greeting must be the first reply code, not three digits anywhere in a refusal', async () => {
  const probe = { url: 'tls://mail.predivo.ch:465', text: '220' }
  const ask = (data) => secondProbe(probe, { connectImpl: fakeConnect({ data, close: true }), timeoutMs: 200 })
  assert.equal(await ask(['421 4.7.0 Too many connections from 192.0.2.220\r\n']), false)
  assert.equal(await ask(['2200 odd\r\n']), false)
  assert.equal(await ask(['220']), false) // the line closed before the code was complete
  assert.equal(await ask(['220-first line\r\n']), true)
  assert.equal(await ask(['22', '0 ', 'mail ESMTP']), true)
  assert.equal(await ask(['220\r\n']), true)
})

test('codex #422: re-reading a check whose website failure was counted keeps it failing for another service\'s retry', () => {
  const C = 1000
  // first read of check C counted a website failure and a sign-in content failure past its hold; the sign-in
  // open failed on Statuspage, so undoAction kept its counts for a retry on the re-read of the same check
  const state = {
    website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null, check: C },
    'client-portal-signin': { down: 2, up: 0, component: 'operational', incident: null, lastResolved: null, check: C },
  }
  const verdicts = { website: 'down', 'client-portal-signin': 'down' }
  const opts = { check: C, content: { 'client-portal-signin': true }, unconfirmed: { website: true } }
  const { actions } = decide(state, verdicts, '2026-12-20T04:00:00.000Z', opts)
  assert.ok(actions.some((a) => a.type === 'open' && a.slug === 'client-portal-signin'), JSON.stringify(actions))
  assert.ok(!actions.some((a) => a.type === 'hold'), JSON.stringify(actions))
})

test('codex #422 round 2: an answer slower than the configured limit is no normal answer', async () => {
  const probe = { url: 'https://predivo.ch/de', codes: [200], text: 'Predivo', max_ms: 40 }
  const slow = async () => { await new Promise((r) => setTimeout(r, 80)); return { status: 200, text: async () => 'Predivo' } }
  const fast = async () => ({ status: 200, text: async () => 'Predivo' })
  assert.equal(await secondProbe(probe, { fetchImpl: slow }), false)
  assert.equal(await secondProbe(probe, { fetchImpl: fast }), true)
  // the limit is also handed to the request itself
  let signal = null
  await secondProbe(probe, { fetchImpl: async (u, o) => { signal = o.signal; return { status: 200, text: async () => 'Predivo' } } })
  assert.ok(signal)
  // statuspage.json carries Upptime's maxResponseTime for every https probe
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  const rc = fs.readFileSync(new URL('../.upptimerc.yml', import.meta.url), 'utf8')
  for (const [slug, p] of Object.entries(cfg.second_probe)) {
    if (!/^https:/.test(p.url)) continue
    const site = rc.split(/\n\s*-\s+name:/).find((b) => new RegExp('\\n\\s*slug:\\s*' + slug + '\\s*\\n').test(b))
    assert.equal(p.max_ms, Number((site.match(/\n\s*maxResponseTime:\s*(\d+)/) || [])[1]), slug + ': same time limit')
  }
})

test('codex #422 round 2: an older check re-read after a newer one keeps its counted failure for another service\'s retry', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 20, 4, m)).toISOString()
  const signin = 'client-portal-signin'
  const r1 = decide({}, { website: 'down', [signin]: 'down' }, t(0), { check: 1, content: { [signin]: true } })
  const r2 = decide(r1.state, { website: 'down', [signin]: 'down' }, t(6), { check: 2, content: { [signin]: true } })
  assert.ok(r2.actions.some((a) => a.type === 'open' && a.slug === signin), JSON.stringify(r2.actions))
  // the sign-in open failed on Statuspage: its record goes back, its counts stay
  const s2 = { ...r2.state, [signin]: undoAction(r1.state[signin], r2.state[signin]) }
  const r3 = decide(s2, { website: 'up' }, t(12), { check: 3 })
  // check 2 read again (out of order); the website probe now answers
  const r4 = decide(r3.state, { website: 'down', [signin]: 'down' }, t(13), { check: 2, content: { [signin]: true }, unconfirmed: { website: true } })
  assert.ok(r4.actions.some((a) => a.type === 'open' && a.slug === signin), JSON.stringify(r4.actions))
  assert.ok(!r4.actions.some((a) => a.type === 'hold'), JSON.stringify(r4.actions))
})

test('codex #422 round 3: repeated out-of-order re-reads of a counted check never turn it into a contradicted one', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 20, 4, m)).toISOString()
  const signin = 'client-portal-signin'
  const r1 = decide({}, { website: 'down', [signin]: 'down' }, t(0), { check: 1, content: { [signin]: true } })
  const r2 = decide(r1.state, { website: 'down', [signin]: 'down' }, t(6), { check: 2, content: { [signin]: true } })
  let st = { ...r2.state, [signin]: undoAction(r1.state[signin], r2.state[signin]) }
  st = decide(st, { website: 'up' }, t(12), { check: 3 }).state
  const reread = { website: 'down', [signin]: 'down' }
  const opts = { check: 2, content: { [signin]: true }, unconfirmed: { website: true } }
  for (let i = 0; i < 3; i++) {
    const before = st
    const r = decide(st, reread, t(13 + i), opts)
    assert.ok(r.actions.some((a) => a.type === 'open' && a.slug === signin), 'round ' + i + ': ' + JSON.stringify(r.actions))
    assert.ok(!r.actions.some((a) => a.type === 'hold'), 'round ' + i + ': ' + JSON.stringify(r.actions))
    assert.ok(!(r.state.website.unconfirmed || []).includes(2), 'round ' + i + ': a counted check was recorded as contradicted')
    // the open failed again: the sign-in record goes back, its counts stay
    st = { ...r.state, [signin]: undoAction(before[signin], r.state[signin]) }
  }
})

test('codex #422 round 4: a legacy counted failure (no s.counted yet) stays counted after a newer check moves the mark', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 20, 4, m)).toISOString()
  const signin = 'client-portal-signin'
  // records written before this change: no s.counted; check 2 counted a website failure, the sign-in open failed
  const legacy = {
    website: { down: 2, up: 0, component: 'major_outage', incident: { id: 'w', status: 'investigating', kind: 'down', lastPostAt: t(6) }, lastResolved: null, check: 2 },
    [signin]: { down: 2, up: 0, component: 'operational', incident: null, lastResolved: null, check: 2 },
  }
  const r3 = decide(legacy, { website: 'up' }, t(12), { check: 3 })
  assert.deepEqual(r3.state.website.counted, [2])
  const r4 = decide(r3.state, { website: 'down', [signin]: 'down' }, t(13), { check: 2, content: { [signin]: true }, unconfirmed: { website: true } })
  assert.ok(r4.actions.some((a) => a.type === 'open' && a.slug === signin), JSON.stringify(r4.actions))
  assert.ok(!(r4.state.website.unconfirmed || []).includes(2))
})

test('codex #422 round 4: an older check first read with a confirmed failure keeps it for another service\'s retry', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 20, 4, m)).toISOString()
  const signin = 'client-portal-signin'
  const r1 = decide({}, { website: 'down', [signin]: 'down' }, t(0), { check: 1, content: { [signin]: true } })
  const r3 = decide(r1.state, { website: 'up' }, t(12), { check: 3 })
  // check 2 arrives late: both fail, no second probe answer; the sign-in open fails on Statuspage
  const r2 = decide(r3.state, { website: 'down', [signin]: 'down' }, t(13), { check: 2, content: { [signin]: true } })
  assert.ok(r2.actions.some((a) => a.type === 'open' && a.slug === signin), JSON.stringify(r2.actions))
  assert.equal(r2.state.website.up, r3.state.website.up, 'the website\'s newer streak is not touched')
  const st = { ...r2.state, [signin]: undoAction(r3.state[signin], r2.state[signin]) }
  // check 2 read again, the website probe now answers: still an open, not a fresh hold
  const r2b = decide(st, { website: 'down', [signin]: 'down' }, t(14), { check: 2, content: { [signin]: true }, unconfirmed: { website: true } })
  assert.ok(r2b.actions.some((a) => a.type === 'open' && a.slug === signin), JSON.stringify(r2b.actions))
  assert.ok(!r2b.actions.some((a) => a.type === 'hold'), JSON.stringify(r2b.actions))
})

test('codex #422 round 5: a record with no check mark gets one decision for its first read and an identical re-read', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 20, 4, m)).toISOString()
  const signin = 'client-portal-signin'
  const legacy = {
    website: { down: 1, up: 0, component: 'operational', incident: null, lastResolved: null },
    [signin]: { down: 0, up: 3, component: 'operational', incident: null, lastResolved: null },
  }
  const verdicts = { website: 'down', [signin]: 'down' }
  const opts = { check: 7, content: { [signin]: true }, unconfirmed: { website: true } }
  const first = decide(legacy, verdicts, t(0), opts)
  const again = decide(first.state, verdicts, t(1), opts)
  const kinds = (r) => r.actions.filter((a) => a.slug === signin).map((a) => a.type).join(',')
  assert.equal(kinds(again), kinds(first), JSON.stringify({ first: first.actions, again: again.actions }))
  assert.ok(!again.actions.some((a) => a.type === 'open' || a.notify), JSON.stringify(again.actions))
})
