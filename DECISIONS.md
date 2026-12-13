# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: a check is a successful Uptime CI run, marked by the end of the last step of its first attempt (runner clock, the clock of Upptime's commits); every sync reads history/ as of that moment and counts that mark once. It compares the newest run listed with the run that triggered it.
- Alternatives, rejected in review: the run id as the mark (not the order of execution); GitHub's run end time (a faster runner clock could cut off the run's last commits); counting only the sync Uptime CI triggers, with a safety net (a delayed sync reads the next run's result; more guards on guards); a minimum time between counts (runs are 7-10 minutes apart, too close to tell apart).
- Accepted: while someone re-runs the newest Uptime CI run and it has not succeeded, syncs see the run before it, count nothing and retry nothing until the next check.
- Known and unchanged: a sync reads only the latest finished check, as before; if two finish before a sync starts, the older one is not counted and an incident opens or closes one check later.
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
