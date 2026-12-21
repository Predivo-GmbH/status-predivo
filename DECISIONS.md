# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: a check is the first attempt of an Uptime CI run that succeeded, marked by the end of its last step (runner clock, the clock of Upptime's commits); every sync compares the recent runs and the triggering one by that end, reads history/ as of it and counts it once (scripts/last-check.mjs).
- Alternatives, rejected in review: the run id or GitHub's listing order as the order of checks (that is creation order); GitHub's run end time (a faster runner clock could cut off the run's last commits); the latest attempt of a run (a re-run changes it between syncs); counting only the sync Uptime CI triggers, with a safety net (a delayed sync reads the next run's result); a minimum time between counts (runs are 7-10 minutes apart, too close to tell apart).
- Accepted: a re-run of an Uptime CI run is never a check of its own; the next scheduled check, minutes later, is.
- Known and unchanged: a sync reads only the latest finished check, as before; if two finish before a sync starts, the older one is not counted and an incident opens or closes one check later.
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
- Accepted limit: if the last 50 pages of Uptime CI runs (more than 400 runs in a row) hold no successful check, the sync stops with an error instead of acting on unconfirmed results. A fallback that kept acting without a check drew new review findings on each attempt and was removed.

## 2026-12-21 - one false-alarm entry for all four incidents of one route fault

- Chosen: the four Predivo incidents opened at 13:51 UTC (website 98qsmw2prpf7, client portal m4dvvfyxb1nv, contact form x6yv3ksmjpxn, email tdch0nzp5s5f) go into `false_alarms` in one change, from the board row of the website incident. All four come from the same Uptime CI run (50808256445), whose runner got HTTP 0 on every attempt to a host on one web server, while status-mitchind's runners got HTTP 200 from that same server in the same minutes.
- Alternatives: only the website incident here, with each sibling board row adding its own (four pull requests that change the same lines and conflict); waiting for every sibling row's look back first (the bars would keep counting a non-outage in the meantime).
- Known: the website incident's look back («Fehlalarm: …», Status update run 50818201765) is posted. The other three incidents' look backs belong to their own board rows. An entry in `false_alarms` only stops the bars from counting the minutes. It does not post or change any text.
