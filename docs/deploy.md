# Deploying Altera Facies on a server

One server runs the whole system with Docker Compose (`infra/docker-compose.yml`):

| Service | What it is | Reachable from |
| --- | --- | --- |
| `caddy` | HTTPS for every host name (automatic certificates), HTTP→HTTPS, HSTS | the internet (80, 443 TCP, 443 UDP) |
| `web` | the clinic app (`app.<base>`) | Caddy |
| `portal` | the patient portal (`paciente.<base>`) | Caddy |
| `site` | the pre-marketing site (`site.<base>`) | Caddy |
| `api` | the API, under `/v1` on the app and portal hosts (`/v1/public/*` on the site host) | Caddy |
| `worker` | background jobs (e-mail, push, scans, 3D, speech, payments) | internal |
| `speech` | speech-to-text (Whisper on CPU, HMAC-signed calls from the worker) | internal |
| `face-engine` | the 3D engine; started only once the licensed FLAME file is installed | internal |
| `clamav` | malware scan of every upload before it is served | internal |
| `postgres`, `valkey`, `minio` | database, queues and cache, encrypted object storage | internal |
| `mailpit` | **test servers only**: the mailbox that catches every e-mail (`mail.<base>`) | Caddy, with a login |

Every long-running service has a health check, and every application service answers `/health` (alive) and
`/ready` (its dependencies answer) on the internal network. Caddy never exposes `/ready` or `/metrics`.

`SERVER_ROLE` in `infra/.env` is `test` or `production`. A **test server**:

- adds `X-Robots-Tag: noindex, nofollow, noarchive` to every response on every host name;
- sends every e-mail to Mailpit (the deploy refuses any other `SMTP_URL`), never to real inboxes;
- has the demo-data command, and a self-signed document seal generated on the server (synthetic data only).

Production servers are set up by Build 6B; the scripts already refuse test-only tools there.

## 0. What you need

- A fresh **Ubuntu 24.04 LTS** server: 8 vCPU and 16 GB RAM recommended (everything also fits in 4 vCPU / 8 GB),
  80 GB SSD or more, with your SSH key for `root`.
- Host names pointing at the server. Either:
  - a **DuckDNS** name, e.g. `alterateste.duckdns.org`: set its IP to the server's at <https://www.duckdns.org>.
    DuckDNS also answers every sub-name, so `app.`, `paciente.`, `site.` and `mail.alterateste.duckdns.org` all
    work with nothing else to do; or
  - four host names of your own (app, portal, site, mailbox), each with an `A` record (and `AAAA` if the server
    has IPv6) to the server.
- An e-mail address for the certificate authority (expiry notices).
- Read access to the GitHub repository: a fine-grained personal access token with **Contents: read-only** on this
  repository only (GitHub → Settings → Developer settings → Fine-grained tokens).

## 1. Set up the server (three commands)

From your computer:

```bash
ssh root@<server IP>
```

On the server (git asks for your GitHub user name, then the token as the password):

```bash
git clone https://github.com/patrick31214/altera-facies.git /root/altera-facies
```

```bash
/root/altera-facies/infra/scripts/setup.sh alterateste.duckdns.org you@example.com
```

With four host names of your own instead of a DuckDNS name:

```bash
/root/altera-facies/infra/scripts/setup.sh --app-host app.example.com --portal-host paciente.example.com --site-host site.example.com --mail-host mail.example.com --email you@example.com
```

`setup.sh` is safe to run again: every step checks before it changes anything. It:

1. installs security updates and turns on automatic security upgrades;
2. turns on the firewall (22, 80 and 443 TCP, 443 UDP) and fail2ban for SSH;
3. switches SSH to keys only (password logins off; root keeps its key);
4. adds a 4 GB swap file when there is none;
5. installs Docker Engine and the Compose plugin from Docker's official repository, with log rotation;
6. creates the `deploy` user, which owns the system in `/srv/altera` (the clone above is copied there) and runs
   every script;
7. writes `/srv/altera/infra/.env` with **every secret generated on the server** (never printed, readable only
   by `deploy` and `root`), sized from the server's RAM and CPUs;
8. schedules the daily backup (03:17 UTC, 7 days kept);
9. checks that every host name points at this server **before** asking for certificates. If one does not, it
   says exactly what to fix and stops; fix the DNS, wait a minute and run the same command again;
10. runs the first deploy (the first build of the images takes 20 to 40 minutes).

At the end it prints what to keep — never the secrets themselves:

- where the keys are and the command that shows them once (`infra/scripts/show-keys.sh`). Copy them into your
  password manager: without `ENCRYPTION_KEKS`, `BLIND_INDEX_KEY` and `SECRET_KEY` neither the data nor the backups
  can be read;
- on a test server, the Mailpit login (shown only this once; `show-keys.sh` shows it again);
- the next step: creating the Founder.

## 2. Create the Founder (once)

```bash
/srv/altera/infra/scripts/founder-bootstrap.sh
```

It asks for e-mail, name and password (the password is not echoed). The Founder is unique and permanent: running
it again is refused. Sign in at `https://app.<base>/entrar`; two-step verification (an authenticator app or a
passkey, with recovery codes) is set up at the first sign-in and cannot be skipped.

## 3. Demo data (test servers only)

```bash
/srv/altera/infra/scripts/demo-data.sh
```

Loads the synthetic demo clinics. Every demo account gets a **fresh random password and its own 2FA key**, shown
once and saved in `/root/altera-demo-accounts.txt` (readable only by root). The public development credentials
never work on a server. The command is refused unless `SERVER_ROLE=test`.

## 4. The 3D engine (FLAME 2023 Open)

Without the licensed head model the whole system runs and the engine is simply not started. The Founder's status
(`/founder/motor-3d`) names the missing file (`flame2023_Open.pkl`), and every 3D action answers with a clear
message linking to that status; nothing is processed or charged.

1. Register (free) at <https://flame.is.tue.mpg.de> and download **FLAME 2023 Open** (CC-BY-4.0). Other FLAME
   releases are not licensed for commercial use and are refused.
2. Copy the zip to the server (`scp FLAME2023Open.zip root@<server IP>:/root/`) and run:

```bash
/srv/altera/infra/scripts/install-flame.sh /root/FLAME2023Open.zip
```

It extracts only `flame2023_Open.pkl`, has the engine verify it, pins its SHA-256 in `infra/.env` and starts the
engine. From then on every deploy starts it.

## 5. Updating

```bash
/srv/altera/infra/scripts/update.sh
```

Pulls the newest code of the checked-out branch (git asks for the token again) and deploys it. To deploy a
specific tag or commit instead: `infra/scripts/deploy.sh <ref>`.

Every deploy (`infra/scripts/deploy.sh`):

1. builds the images **one at a time** (a small server never builds several in parallel);
2. **backs up** the database and the files before touching them (a failed backup stops the deploy);
3. applies the new migrations (applied ones are checksum-verified and never edited);
4. starts every service and **waits until all of them are healthy** (it fails, with the logs of the unhealthy
   ones, if they are not);
5. prints the addresses (and, without FLAME, the file the 3D engine is waiting for).

## 6. Backups and restore

- `infra/scripts/backup.sh` writes `infra/backups/<UTC stamp>/` with the database (`postgres.dump`, verified), the
  object storage (`objects/`) and `SHA256SUMS`. Cron runs it every day; backups older than `BACKUP_KEEP_DAYS` (7)
  are removed. Log: `/var/log/altera/backup.log`.
- Copy `infra/backups/` off the server as well (e.g. `rclone` to object storage in another region), together with
  the keys from `show-keys.sh` kept in your password manager: a backup is unreadable without them.
- Restore (asks you to type the host name to confirm; `--yes` skips that, for scripts):

```bash
/srv/altera/infra/scripts/restore.sh /srv/altera/infra/backups/<STAMP>
```

It verifies the checksums, takes a safety backup of the current state, stops the application, recreates the
database from the dump, restores the bucket exactly, applies any newer migrations and starts everything again,
waiting until it is healthy. CI proves it on every push: it backs up a running stack, destroys every container
and volume, deploys from scratch, restores, compares the data and signs the Founder in again.

## 7. Test mailbox (test servers only)

`https://mail.<base>` shows every e-mail the platform sent (invitations, password resets, notices), behind the
login printed by `setup.sh`. Nothing leaves the server.

## 8. Checking the server

- `docker compose --project-directory /srv/altera/infra ps` (as `deploy`): every service `healthy`.
- `https://app.<base>/health` answers `ok`; `https://app.<base>/entrar`, `https://paciente.<base>/entrar` and
  `https://site.<base>/` open with a valid certificate.
- On a test server every response has `X-Robots-Tag: noindex, nofollow, noarchive` (`curl -sI https://site.<base>/`).

## 9. Rotating encryption keys

1. Add the new key-encryption key to `ENCRYPTION_KEKS` (`old:<key>,new:<key>`), set `ENCRYPTION_ACTIVE_KEK=new`
   and deploy: data keys are re-wrapped on start.
2. Once every service runs with the new key, remove the old one from `ENCRYPTION_KEKS` and deploy again.

## How CI proves all of this

The `stack` job of `.github/workflows/ci.yml` runs the same scripts as a server: `write-env.sh` (secrets generated
on the runner, `SERVER_ROLE=test`), `deploy.sh` (every production image built), with Caddy's internal certificate
authority instead of Let's Encrypt and the four host names in `/etc/hosts`. Through Caddy it then checks
(`infra/ci/smoke.mjs`) every host name with TLS, noindex and HSTS, `/health` and `/ready` of every service, the
Founder's creation and sign-in with forced 2FA, uploads scanned by ClamAV (EICAR refused, a clean file served byte for
byte), a push subscription,
a short pt-BR transcription by `speech`, the missing-FLAME status and the 3D actions' answer, the portal and the
site, an e-mail arriving in Mailpit, the demo-data command (and its refusal outside test servers), and backup and
restore into a fresh stack (same rows, same files, the Founder and the clean file back).
