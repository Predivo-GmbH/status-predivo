# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: a check is the first attempt of an Uptime CI run that succeeded, marked by the end of its last step (runner clock, the clock of Upptime's commits); every sync compares the recent runs and the triggering one by that end, reads history/ as of it and counts it once (scripts/last-check.mjs).
- Alternatives, rejected in review: the run id or GitHub's listing order as the order of checks (that is creation order); GitHub's run end time (a faster runner clock could cut off the run's last commits); the latest attempt of a run (a re-run changes it between syncs); counting only the sync Uptime CI triggers, with a safety net (a delayed sync reads the next run's result); a minimum time between counts (runs are 7-10 minutes apart, too close to tell apart).
- Accepted: a re-run of an Uptime CI run is never a check of its own; the next scheduled check, minutes later, is.
- Known and unchanged: a sync reads only the latest finished check, as before; if two finish before a sync starts, the older one is not counted and an incident opens or closes one check later.
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
- Accepted limit: if the last 50 pages of Uptime CI runs (more than 400 runs in a row) hold no successful check, the sync stops with an error instead of acting on unconfirmed results. A fallback that kept acting without a check drew new review findings on each attempt and was removed.

## 2026-12-20 - a no-answer failure counts only if a second probe gets no answer either (port of status-mitchind #60)

- Why: on 17, 18, 19 and 20.12.2026 Uptime CI runners got no answer at all from our one web-host address (website, client portal, contact form and mail server; HTTP 0 / tcp-ping timeout) while the sign-in service in the same run answered and the office reached all four. Each wave opened four public incidents and emailed subscribers (four on 20.12.2026 alone).
- Chosen: status-mitchind #60's rule, unchanged (scripts/lib/decide.mjs isUnconfirmed / opts.unconfirmed, the sync asks before reading state), configured for the four services on that host. The mail server, checked by Upptime with tcp-ping on port 465, is asked with a TLS connection: normal answer = verified certificate for mail.predivo.ch plus the mail server's "220" greeting (stronger than Upptime's bare TCP connect, so a contradicted failure needs more proof, never less).
- Not given a second probe: client-portal-signin (another provider, not affected, and its check sends a request header this probe does not carry).
- Alternatives not taken: changing .upptimerc.yml timeouts (refused by Setup CI and does not help when the route is gone for 20 minutes); marking each incident a false alarm by hand afterwards (subscribers have already been emailed).
- Accepted limit: the second probe also runs on a GitHub runner; if both runners lose the route, the incident still opens, as before. Worst case it adds 4 x 20 s to a sync job whose limit is 10 minutes.
- Not ported from status-mitchind: its per-check replay (status-predivo #174 was closed); the rule works on the single check this repo reads.

## 2026-12-21 - one false-alarm entry for all four incidents of one route fault

- Chosen: the four Predivo incidents opened at 13:51 UTC (website 98qsmw2prpf7, client portal m4dvvfyxb1nv, contact form x6yv3ksmjpxn, email tdch0nzp5s5f) go into `false_alarms` in one change, from the board row of the website incident. All four come from the same Uptime CI run (50808256445), whose runner got HTTP 0 on every attempt to a host on one web server, while status-mitchind's runners got HTTP 200 from that same server in the same minutes.
- Alternatives: only the website incident here, with each sibling board row adding its own (four pull requests that change the same lines and conflict); waiting for every sibling row's look back first (the bars would keep counting a non-outage in the meantime).
- Known: the website incident's look back («Fehlalarm: …», Status update run 50818201765) is posted. The other three incidents' look backs belong to their own board rows. An entry in `false_alarms` only stops the bars from counting the minutes. It does not post or change any text.

## 2026-12-21 - the orphaned second-probe PR is carried by the 21.12 client-portal row (incident m4dvvfyxb1nv)

- Why: #422 (above) was never merged. Its board row closed on 20.12 when its alarm stopped, and its session ended before the merge. On 21.12 the same no-answer wave came three times (11:41, 12:45, 13:17 UTC). The third opened four public incidents, while status-mitchind's checker reached the same web server with HTTP 200 in the same minutes.
- Chosen: the same change, unchanged, as a new PR on current master owned by the client-portal row. That way a session that may merge its own reviewed PR holds it, and #422 gets a pointer.
- Alternatives not taken: pushing onto #422's branch (another session's PR); leaving #422 open and asking another session to adopt it (the waves keep emailing subscribers meanwhile); editing the probe logic again (five Codex rounds already shaped it).
- Also decided: the 21.12 client-portal review says «Fehlalarm» rather than «cause not proven», because this time a second runner measured the same server answering in the same minutes (rule 12 of status-page-standard.md). Its false_alarms entry rides in #555 with the other three incidents of that wave.

## 2026-12-23 - the check's own history file is the verdict, summary.json only the fallback

- Why: at 13:47 UTC Upptime wrote history/website.yml "up, 200" but its summary (built from GitHub's commit list while the same run was still pushing) kept "website: down". summary.json is rebuilt only on the next status change, so every sync read "down with code 200" (a content failure) and held a working website; at the end of the 30-minute hold it would have opened a public incident and emailed subscribers. Stopped this time by re-running Summary CI by hand (run 51351982387).
- Chosen: verdicts() takes the "status:" line of history/<slug>.yml, which the sync already pins to the check's moment together with summary.json; summary.json decides only when that file is unreadable or carries no known status (scripts/lib/verdict-source.mjs, test/verdict-source.test.mjs).
- Alternatives not taken: re-running Summary CI after every check (one more job per check, and it still races the push); making contentFailure() also require the history file to say "down" (fixes the hold but leaves the stale "down" verdict counting towards an incident and the colour); waiting for Upptime to fix its summary race upstream.
- Not done here: status-mitchind's verdicts() is a different, later version (it has an "own" mode) and was not changed or judged in this change; status-leaderanswers has no prober scripts.
