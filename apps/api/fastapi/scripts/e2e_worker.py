"""The browser-journeys stack's worker: the real one without the WIS2 transfer job.

The eRegister journey runs that transfer itself (``scripts/e2e_wis2.py drain``) so it
can check what is true before and after it. The worker's own run, twice a minute, would
sometimes send the file first (#4632). Every other job stays, on its real schedule.

    arq scripts.e2e_worker.WorkerSettings   (scripts/verification/e2e-api.sh serve)
"""

from src.worker.main import WorkerSettings as RealWorker

TRANSFER = "cron:send_wis2_publications"

_jobs = [job for job in RealWorker.cron_jobs if job.name != TRANSFER]
if len(_jobs) != len(RealWorker.cron_jobs) - 1:
    raise SystemExit(f"e2e_worker.py expected one {TRANSFER} job; was it renamed?")

# A dict, not a subclass: arq reads only the attributes a class sets itself.
WorkerSettings = {**vars(RealWorker), "cron_jobs": _jobs}
