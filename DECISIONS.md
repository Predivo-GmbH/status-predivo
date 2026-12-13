# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: every sync asks when the last successful Uptime CI run ended, reads history/ as of that moment, and counts that check once.
- Alternatives, rejected in review: the run id alone (not bound to the files read); counting only the sync Uptime CI triggers, with a safety net (a delayed sync reads the next run's result; more guards on guards); a minimum time between counts (runs are 7-10 minutes apart, too close to tell apart).
- Known and unchanged: a sync reads only the latest finished check, as before; if two finish before a sync starts, the older one is not counted and an incident opens or closes one check later.
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
