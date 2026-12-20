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
