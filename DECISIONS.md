# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: only the sync started by a successful Uptime CI run counts a check; any sync counts again after 30 uncounted minutes (lost triggers), and the triggered sync within 5 minutes of such a count counts nothing.
- Alternatives: remember the Uptime run id (rejected in review: the id is not bound to the files read, reruns keep it, the lookup can fail); drop the hourly schedule (loses the safety net); a minimum gap between counts (Uptime runs 7-10 minutes apart, too close to tell apart).
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
