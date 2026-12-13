# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: the sync records the id of the Uptime CI run per service and skips a run it already counted (asked before the checkout).
- Alternatives: drop the hourly schedule (loses the safety net and a manual dispatch would still double count); compare the history commit (no commit when the status does not change).
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
