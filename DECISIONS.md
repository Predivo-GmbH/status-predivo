# Decisions
## 2026-12-13 - one Uptime result counts once

- Chosen: a check is the first attempt of an Uptime CI run that succeeded, marked by the end of its last step (runner clock, the clock of Upptime's commits); every sync compares the recent runs and the triggering one by that end, reads history/ as of it and counts it once (scripts/last-check.mjs).
- Alternatives, rejected in review: the run id or GitHub's listing order as the order of checks (that is creation order); GitHub's run end time (a faster runner clock could cut off the run's last commits); the latest attempt of a run (a re-run changes it between syncs); counting only the sync Uptime CI triggers, with a safety net (a delayed sync reads the next run's result); a minimum time between counts (runs are 7-10 minutes apart, too close to tell apart).
- Accepted: a re-run of an Uptime CI run is never a check of its own; the next scheduled check, minutes later, is.
- Known and unchanged: a sync reads only the latest finished check, as before; if two finish before a sync starts, the older one is not counted and an incident opens or closes one check later.
- Not changed: a check that times out takes 5 minutes per service, so one Uptime run of a full outage lasts about 20 minutes.
- Accepted limit: if the last 50 pages of Uptime CI runs (more than 400 runs in a row) hold no successful check, the sync stops with an error instead of acting on unconfirmed results. A fallback that kept acting without a check drew new review findings on each attempt and was removed.

## 2026-12-17 Codex's two findings on the 13.12 "one check counts once" code: every check in order, verdict from the check's own file
Chosen: (P1) last-check.mjs lists every successful check the runs it reads hold, oldest first (ats); the workflow pins a copy of history/ per check under checks/<end>/ and incident-sync runs decide() once per check in that order, saving state once and stopping at the first failed action. (P2) the verdict of a check is read from history/<slug>.yml, which the check itself commits; summary.json is written seconds later by the summary step and only fills in for a service whose own file names no status. Found by Codex on status-mitchind#32, which ported this repo's #100; the same change is made here and in status-mitchind.
Alternatives: (P1) process only the triggering run's check (rejected: the concurrency group drops queued syncs, so a check can still be skipped); one incident-sync run per check in the workflow (rejected: a Statuspage reconcile and a state write per check). (P2) keep summary.json and refuse when it disagrees with the yml (rejected: a disagreement is normal for a few seconds after every status change).
Whose: technical, settled.

## 2026-12-17 Second Codex review (status-mitchind#32): how a batch of checks is replayed
Chosen: (a) while any stored record has no check mark (state written before this change), only the latest check of a batch is used, as before; (b) an older check in a batch is judged at its own end time and skipped entirely if already counted, only the latest one at the clock (so a hold, the 60-minute silence or the reopen window never fires on a past result); (c) last-check reads the stored state and pages back until the oldest mark of a mapped service is covered (bounded by 50 pages), dropping checks older than the mark; (d) every snapshot of a batch is read and validated before anything is published, and progress is saved if decide() still throws mid-batch.
Alternatives: (a) treat the oldest listed check as the migration point (rejected by Codex: replays recoveries against an open incident); (c) refuse to carry a streak across a gap instead of paging back (rejected: needs a notion of "gap" the runs list cannot give reliably).
Whose: technical, settled.
