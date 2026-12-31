# Put a backup back into the live database

**Status:** Never done on staging or production. Rehearsed on 24 December 2026 with invented data on a real PostgreSQL 17, without Docker ([what was tried](#what-was-tried)). The rehearsal with containers comes before the first real use.  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27  

This is the only order for putting a backup in the place of the live database. Other pages link
here. It holds for all seven databases together: main, wxwatch, weather products, eRegister,
janitorial, transport and CMS.

**How it works.** The backup never goes into the volume that holds the live data. It goes into a
**new** Docker volume, in a separate container without a network. That copy is checked. Then the
GitHub variable `CORE_PGDATA_VOLUME` gets the name of the new volume, and a normal deploy starts
everything on it. The way back is the old name in the same variable. Two scripts do the work:
`scripts/production/restore-live-send.sh` on your computer and
`scripts/production/restore-live.sh` on the server.

**Who does it.** Every step is the owner's. An agent may read this page with you and look at output
without personal data. It never runs a step, sets the variable, or sees the key or a dump.

## Before you start

- **Repair first, restore last.** A restore takes every database back to the time of the backup.
  What people entered after that is lost to the site, up to a day of it. It stays in the old volume.
  A wrong release, or one damaged table, is mostly better repaired where it is
  ([incident runbook](incident-runbook.md)).
- **The owner says yes**, in writing, to this backup (date and time) and to losing what came after it.
- **Tell the Met Office** that the site stops, and that forecasters use the outage procedure meanwhile.
- You need the offline medium with the key, a computer with Ubuntu and `age`, SSH to the server with
  `sudo`, and the GitHub environment settings.
- Point-in-time recovery must be off. While it is on the script refuses, and
  [its own page](pitr.md) has the state of that work.
- The db container must still be there, running or not, because its settings are used. If the whole
  server is lost, build it first ([deployment guide](../deployment.md)).

**If wrong data is being written this minute,** do steps 1 and 3 first, then step 2.

In the commands, `<server>` is what you give to `ssh` (for example `deploy@` and the address), and
`<account>` is the answer of the first command in step 1.
This page is for production. Staging holds nothing to rescue: its databases have other names and no
nightly backup.

## Step 1: Get the scripts on the server

```bash
ssh <server>
ps -o user:32= -C Runner.Listener | sort -u     # the account that runs the deploys
sudo -iu <account>
rm -rf ~/restore-live && git clone --depth 1 --branch main https://github.com/barrels-grenada/grenmet.git ~/restore-live
cd ~/restore-live && bash scripts/production/restore-live.sh status --environment production --confirm production
```

**Good:** the first command prints exactly one name. The last one prints one db container with
its volume, and `No restore is under way.` Write the name of the volume down: it is the way back.

**Not good:**

- No name: the runner is not running, so no deploy can run either. Start it first
  ([deployment guide](../deployment.md)). Several names: stop and ask.
- `belongs to an unfinished PostgreSQL upgrade`: finish or undo
  [that](postgres-18-upgrade.md#rollback) first.

Nothing has changed yet. Leave this window open: steps 3 to 6 are typed in it.

## Step 2: Decrypt the backup and send it (your computer, with the key)

1. Without the key: open <https://cloud.digitalocean.com/spaces>, **Buckets**, `grenmet-backups`,
   **Files**, `production`, year, month and day. Download the seven files of **one** run into a new,
   empty folder: `app_prod`, `wxwatch`, `wxproducts`, `eregister`, `janitorial`, `transport` and
   `gms_cms`, each ending in `.dump.age`. **All seven must be of the same run.** The names carry no run
   number, only the time (UTC) at which each dump began. A run makes them one after another, in the order
   `app_prod`, `wxwatch`, `wxproducts`, `janitorial`, `transport`, `eregister`, `gms_cms`, within 30 minutes.
   If two runs are close together, open the run in
   [Database Backup](https://github.com/barrels-grenada/grenmet/actions/workflows/backup-database.yml):
   its log names its seven files. Step 4 prints the time of each dump and refuses more than 30 minutes between them.
2. Get the script, and close everything else, as in steps 3 and 4 of the
   [manual decrypt test](restore-drill.md#encrypted-backups):

   ```bash
   git -C ~/grenmet fetch origin main && git -C ~/grenmet show origin/main:scripts/production/restore-live-send.sh > ~/restore-live-send.sh
   ```

3. Connect the medium. Ubuntu on Windows does not see it by itself. For drive `E:`:

   ```bash
   sudo mkdir -p /mnt/e && sudo mount -t drvfs -o ro E: /mnt/e
   ```

4. Send. The key is read from the medium and stays there. Each dump goes through SSH without being
   written on your computer:

   ```bash
   bash ~/restore-live-send.sh '/mnt/c/Users/<name>/Downloads/<folder>' '/mnt/e/<key file>' <server>
   ```

5. Take the medium out: `sudo umount /mnt/e`, then pull it.
6. On the server, in a **second** window (`ssh <server>`), hand the dumps to the account:

   ```bash
   account=$(ps -o user:32= -C Runner.Listener | sort -u)
   home=$(getent passwd "$account" | cut -d: -f6)
   sudo install -d -m 700 -o "$account" "$home/restore-dumps"
   sudo install -m 600 -o "$account" ~/live-restore-in/*.dump "$home/restore-dumps/" && rm -r ~/live-restore-in
   sudo ls -l "$home/restore-dumps"
   ```

**Good:** one line `7 files from <date>, hour <hour>`, then seven lines `sent ...` and
`SENT: seven dumps.` The last command lists seven files, none of them empty.

**Not good, or stopped halfway:** nothing live has changed. Do what the `FAILED` line says and run
the same line again. `no identity matched` means that this key does not open this backup: try the
other copy of the key. Never share the key or a dump to get help.

## Step 3: Stop the services

First open [Database Backup](https://github.com/barrels-grenada/grenmet/actions/workflows/backup-database.yml)
in GitHub Actions. If a run is queued or in progress, wait until it has finished.

The site is down from here. In the window of step 1:

```bash
bash scripts/production/restore-live.sh stop --environment production --confirm production
```

**Good:** `Stopped:` with the names of the services, among them `api` and `worker`, and
`Deploys and backups are refused from now on.` The database itself keeps running, untouched.
Step 4 uses the time the service stop first completed to count what might go out twice.

**Not good, or stopped halfway:** run the same command again; it goes on where it was. `A deploy or
a backup is running` means wait for it. To undo this step, use [back](#the-way-back).

## Step 4: Restore into a new volume and check it

```bash
bash scripts/production/restore-live.sh restore --environment production --confirm production --dumps ~/restore-dumps
```

The script makes the volume, a container without a network and the logins, restores all seven, and
checks them. Each table goes to the owner that it had, so there is no `--no-owner` here. The
restore itself runs as the administrator (`POSTGRES_USER`). These roles must own the databases,
otherwise the deploy stops with `Existing database owner differs`:

| Database | Owner, from the settings of the server |
| --- | --- |
| `app_prod` | `POSTGRES_USER` |
| `wxwatch` | `WXWATCH_DB_USER` |
| `wxproducts` | `WXPRODUCTS_DB_USER` |
| `eregister` | `EREGISTER_DB_USER` |
| `janitorial` | `JANITORIAL_DB_USER` |
| `transport` | `TRANSPORT_DB_USER` |
| `gms_cms` | `CMS_DB_USER` |

**Good:** the last lines start with `PASSED: seven databases`. That means: the seven dumps are of
one run and complete, every table has as many rows as its dump and the same owner, every database
says how far its migrations are, and the checks that a deploy makes on owners and rights
passed. The table above that line shows per database the rows in the copy (`rows`) and in the live
database (`rows now`, or `?` when that does not answer).

**Not good, or stopped halfway:** nothing uses the copy. Do what the `STOPPED` line says, then run
the same command again: it removes its unfinished copy and starts afresh. If it fails twice in the
same way, go [back](#the-way-back) and ask for help. A `WARNING` about roles without a login is no
reason to stop: such a login was made by hand (the one for
[monitoring](launch-monitoring-inputs.md)) and has to be made again afterwards.

## Step 5: Look at the copy, then decide

Look with the command that step 4 printed. Compare the table with what you expect: is the time of
the backup right, is what was damaged whole here?

**After an interrupted stop**, check delivery logs from `stop_started` through
`stop_resumed` in UTC. Use the operator log if the start time is unknown.
A worker may have stopped before the other services. The counts use `stop_time`,
so they may include items that fell due while the worker was already down.
For that interval, do not run the bulk updates below as written. Check mail,
eRegister transfers and social posts individually. Hold back only confirmed
deliveries and leave unsent items pending. If delivery is uncertain, pause
before the switch and ask the service owner. One exception: while eRegister sending has to stay off, the
WIS2 statement for that case below still runs.

**What would go out twice.** Step 4 prints what was waiting to be sent when the backup was made, and was
due before you stopped the site. Most of it went out a minute later, and would go out again after the deploy.
What fell due while the site was down was sent by nobody: it still goes out. Lines with 0 need
nothing, except the eRegister hours for WIS2 while sending has to stay off (see there). For every other line, also `could not be counted`, do this before step 6, in the copy, with the
command of step 4. That command knows the time of the stop, which the statements call `:'stop_time'`:

- **Mail:** the topics `email.send`, `email.deliver`, `events.notify`, `bookings.slot_opened` and
  `subscriptions.app_open`, `outbound_email` and `notification_delivery`. Hold it back, with these three
  together. Mail that is planned for later still goes out:

  ```sql
  UPDATE platform.outbox SET status = 'dead', last_error = 'held back at the restore', updated_at = now()
    WHERE status = 'pending' AND next_attempt_at <= :'stop_time'
    AND topic IN ('email.send', 'email.deliver', 'events.notify', 'bookings.slot_opened', 'subscriptions.app_open');
  UPDATE public.outbound_email SET status = 'skipped', last_error = 'held back at the restore', next_retry_at = NULL
    WHERE (status = 'pending' OR (status = 'failed' AND next_retry_at <= :'stop_time' AND attempts < 5))
    AND NOT EXISTS (SELECT FROM platform.outbox o
      WHERE o.topic = 'email.deliver' AND o.dedupe_key = outbound_email.id::text AND o.status = 'pending');
  UPDATE public.notification_delivery SET status = 'skipped', last_error = 'held back at the restore', next_retry_at = NULL, updated_at = now()
    WHERE status = 'pending' OR (status = 'failed' AND next_retry_at <= :'stop_time' AND attempts < 5);
  ```

- **Warnings** (`cap.job_event`): ask the forecaster on duty whether these warnings went out. If they did,
  or are over, hold them back. If not, leave them: they go out after the deploy.

  ```sql
  UPDATE cap.job_event SET status = 'SKIPPED', next_retry_at = NULL, updated_at = now()
    WHERE kind IN ('publish.email', 'publish.push', 'publish.webhooks', 'publish.wis2box')
    AND (status IN ('QUEUED', 'RUNNING') OR (status = 'FAILED' AND attempts < 5));
  ```

  If only some went out, look at the list first. Then run the statement above with one more line before the
  `;`, with the ids of those that did: `AND id IN ('<id>', '<id>')`.

  ```sql
  SELECT id, kind, status, (SELECT identifier FROM cap.alert WHERE alert.id = job_event.alert_id) AS alert,
      (SELECT headline FROM cap.info WHERE info.alert_id = job_event.alert_id ORDER BY sequence LIMIT 1) AS headline
    FROM cap.job_event
    WHERE kind IN ('publish.email', 'publish.push', 'publish.webhooks', 'publish.wis2box')
    AND (status IN ('QUEUED', 'RUNNING') OR (status = 'FAILED' AND attempts < 5)) ORDER BY 4, 2;
  ```

- **eRegister hours for WIS2** (`eregister_send`): ask the observer on duty whether one of these hours was
  corrected after the backup. If not, leave them: the same file goes out once more. If so, or if
  nobody knows, hold them back. The observer sends them again in step 8.
  During the [parallel run](eregister-78958-parallel-run-runbook.md), and after it until the GMS lead says that
  sending may start, no hour may go to WIS2. Then run the second statement instead of the first, also when
  step 4 showed 0: that count leaves out hours that are tried again later.

  ```sql
  UPDATE public.eregister_send SET status = 'failed', last_error = 'held back at the restore', next_retry_at = NULL, updated_at = now()
    WHERE target = 'wis2' AND status = 'queued' AND (next_retry_at IS NULL OR next_retry_at <= :'stop_time');
  ```

  Only while sending has to stay off:

  ```sql
  UPDATE public.eregister_send SET status = 'failed', last_error = 'held back at the restore', next_retry_at = NULL, updated_at = now()
    WHERE target = 'wis2' AND status = 'queued';
  ```

- **Social posts** (`content_distribution_delivery`, and the topics `social.post.…`): look at our
  Facebook and Instagram pages. If the posts are there, hold them back. If not, leave them.

  ```sql
  UPDATE public.content_distribution_delivery SET status = 'skipped', reason = 'held back at the restore', updated_at = now()
    WHERE platform <> 'whatsapp' AND (status = 'scheduled' OR (status = 'pending' AND publish_at <= :'stop_time'));
  ```

  If only some are there, take their ids from this list, and add the same line `AND id IN (...)` as for
  the warnings:

  ```sql
  SELECT id, platform, status, publish_at, title, url FROM public.content_distribution_delivery
    WHERE platform <> 'whatsapp' AND (status = 'scheduled' OR (status = 'pending' AND publish_at <= :'stop_time'))
    ORDER BY publish_at;
  ```

- **Any other topic** is not mail. Do not hold it back: it is work that the copy still has to do. Ask
  engineering before step 6 when its name has `refund`, `paid` or `webhook` in it: that is money, or a
  message to another company.

The owner says yes or no here. No: go [back](#the-way-back). Until the next step nothing has
been switched.

## Step 6: Switch

```bash
bash scripts/production/restore-live.sh switch --environment production --confirm production && rm -r ~/restore-dumps
```

It closes the copy, removes the old db **container** (its volume stays), and removes the
[record of finished migrations](release-runbook.md#make-the-next-deploy-run-the-migrations), so that
the deploy runs them. From now on `core.sh` refuses a deploy on any other volume than the new one.

**Good:** `The next deploy runs on <new volume>`, and `CORE_PGDATA_VOLUME = <new volume>`. Copy that name.

**Not good, or stopped halfway:** run the same command again. The site
stays down until the deploy.

## Step 7: Set the variable and deploy

1. GitHub, **Settings**, **Environments**, `production`, **Environment variables**: set
   `CORE_PGDATA_VOLUME` to the name from step 6. Write it exactly.
2. Run **Deploy** for the release that was live, with the inputs in
   [Rollback by digest](release-runbook.md#rollback--redeploy), step 2, and approve it.

If the enforced [backup gate](release-runbook.md#backup-gate) blocks the deploy,
check the reason in the run summary. The default backup age limit is 26 hours.
For an emergency deploy the owner approves, enter the reason in the
`backup_gate_override` input on **Deploy**. The run summary records the reason.

**Good:** the run is green. Its log says no `Unchanged prestart` and no `Unchanged cms-migrate`.

**An older release.** The check of the volume is only in releases from v1.29.0 on, because Deploy
uses the `core.sh` of the release that you choose. With an older one nothing stops a deploy on the
wrong volume. Then run `status` as in step 1 right after the deploy, and compare: the volume of the db container must
be the name from step 6. If it is not, people are writing into the wrong data: run `stop` (step 3) at
once and ask for help.

**Not good:**

- `A restore put the database of production on the volume ...`: the variable is wrong or missing.
  Nothing was changed. Correct it and deploy again.
- `The db container does not run on the restored volume`: no migration ran. Run
  `docker rm -f <db container>` on the server and deploy again. The data is in the volume, not in
  the container.
- `Unchanged prestart` or `Unchanged cms-migrate`: follow
  [make the next deploy run the migrations](release-runbook.md#make-the-next-deploy-run-the-migrations).
- Any other failure: repair and deploy again, or go [back](#the-way-back).

## Step 8: Check the live site before you say it is open

1. On the server, `status` as in step 1 names the new volume and does not say `That deploy has not run yet`.
2. `https://api.barrels.gd/api/v1/utils/ready/` answers 200.
3. **eRegister sending, before anybody approves an hour.** The switch of station 78958 is back as it was
   at the backup, so sending can be on again. A switch holder reads the **Sending** card on
   `/wxproducts/hourly` in GMS Admin. During the
   [parallel run](eregister-78958-parallel-run-runbook.md), and after it until the GMS lead says that
   sending may start, it has to say "off": if not, they press **Turn sending off** at once.
4. **Access that was taken away.** Accounts that were blocked, roles that were removed and sessions that were ended
   after the backup are valid again. Block, remove and end them again now, before you say that the site
   is open. Take them from the people who did it and from the messages about it. The old volume has them too.
5. Sign in to GMS Admin. Open a record that was damaged: it is whole.
6. **Warnings, with the forecaster on duty.** The site knows only what the backup knew. A warning
   that was cancelled after the backup is in force again: cancel it. A warning issued after it is
   gone: issue it again.
7. The observer types the eRegister hours after the backup in again, from paper. If sending is on, they
   also send again what was held back in step 5.
8. Run **Database Backup** by hand and wait for green.
9. Write down in the [practice record](run-it-alone.md#practice-record): date, backup used, how long
   the site was down.

**Keep the old volume for at least 14 days.** It is the way back, and the only place with what was
entered after the backup. Do not run `docker volume prune` or `docker system prune` meanwhile. Then, with the
owner's yes, on the server as `<account>`:

```bash
docker volume rm <old volume>
rm -r /var/backups/grenmet/pg-major-upgrade/live-restore-production-*
```

Leave `CORE_PGDATA_VOLUME` as it is. Never delete it: without it, a deploy means the volume from
before the restore (`core.sh` refuses that). The rollback of a later PostgreSQL upgrade therefore sets
it back to this name, whatever its page says about deleting. A later
[PostgreSQL upgrade](postgres-18-upgrade.md) moves to another volume and tells the deploys so by itself.
Never edit or delete `production.restored-volume` by hand.

## The way back

```bash
bash scripts/production/restore-live.sh back --environment production --confirm production
```

- **Before step 6:** the services start again on the old database, as before step 3. No deploy and no
  variable. Good is `Back: the services run on <old volume> as before.` If the services do not start
  twice in a row, or the db container is gone, it says `NEXT, by the owner: run the deploy`: do that and
  leave the variable as it is.
- **After step 6:** it refuses at first, whether the deploy of step 7 ran or not, because people may have
  entered data that the old volume does not have. If no deploy ran, nothing is lost. If one did, the owner must
  agree to leave that data behind. Then add `--accept-data-loss`. It prints the old name for
  `CORE_PGDATA_VOLUME`: do step 7 with that name, then step 8. The restored volume is kept.

Then clean up:

- The decrypted dumps, as `<account>`: `rm -rf ~/restore-dumps`.
- What a sending that was broken off left, in the login of `ssh <server>`: `rm -rf ~/live-restore-in`. These are
  decrypted too.
- The restored volume, if you gave it up. `back` names it when it stays. Keep it while somebody may
  still need it. Then, with the owner's yes, as `<account>`: `docker volume rm <restored volume>`. First check with
  `status` that the db container does not run on that name.

If it stops halfway, run it again. Not sure where you are: `status` changes nothing and says it.

## What this does not cover

- **One database only.** The main database records how far the others are, and records in one point to
  another, so the script takes all seven of one run. To repair a single table, restore into an isolated copy
  ([restore drill](restore-drill.md)) and carry over what is needed, with a reviewed script.
- **Files.** Uploads and the CMS media are not in these backups
  ([restore drill](restore-drill.md#cms-media-payload-uploads)). A file from after the backup stays, without its record.
- **Redis** keeps its queue. A job for a record that the backup does not have should fail and be
  given up; this was not tried.

## What was tried

| | 24 December 2026, cloud session | Rehearsal with containers |
| --- | --- | --- |
| Database | PostgreSQL 17.12, all migrations of `dev`, invented rows | `postgres:17` at the digest of production |
| Docker | A stand-in that starts real servers | Real, own project and volumes |
| Send with a throwaway key, a cut-off file, a wrong key | Yes, SSH was a stand-in | Throwaway-key transfer passed with a stand-in for SSH |
| Stop, restore, check, switch | Yes; restore and checks took 9 seconds with almost no data | All four passed; all seven databases passed the restore checks |
| Killed halfway in restore and in switch, then run again | Yes | Restore was killed, then retried successfully. Ctrl-C during stop and restore also passed |
| Way back, before the switch, halfway and after a deploy | Yes, the deploy was a stand-in | Passed before the switch and after the simulated deploy. Retrying after the database container was unavailable also passed |
| Live database that does not answer | Yes | No |
| Counts and statements of step 5 | Yes, on the test database with one row of each kind | All eight statements ran. Five updates matched no rows in the invented dataset |
| Way back that needs a deploy, and the volume name after a PostgreSQL upgrade | Only in the automatic tests | Rollback across a simulated deploy passed. The volume after a PostgreSQL upgrade remains unverified |
| Deploy workflow, GitHub variable, Payload CMS schema, PostgreSQL 18 image | **No** | **No** |

The rehearsal is `scripts/production/restore-live-rehearsal.sh`: 31 steps in three runs, among them one
killed halfway and the way back to the old volume. It keeps the whole output of each step.
The real Docker receipt reports 31 passing steps and 43 additional passing cases on
`e965f73c1cb2fa69ffee93cc7f1a22ef156227a4`, using invented data. Real SSH, the Deploy workflow,
the GitHub variable, the offline key and production data volume remain unverified.
[Container rehearsal receipt](https://github.com/barrels-grenada/grenmet/pull/4982#issuecomment-8045467304).
