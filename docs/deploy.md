# First deploy on a fresh Ubuntu server

This deploys the whole stack (PostgreSQL 17, Valkey, MinIO, API, worker, web, Caddy with automatic
HTTPS) on **one test server**. Production goes to servers in Brazil, decided before launch.

## 0. What you need

- An Ubuntu 24.04 LTS server with at least 4 vCPU, 8 GB RAM and 80 GB SSD, reachable on ports 22, 80 and 443.
- A domain name for the app, e.g. `app.example.com`, and access to its DNS.
- An SMTP account for outgoing e-mail (invitations, password resets, security notices).

## 1. DNS

Create an `A` record (and `AAAA` if the server has IPv6) for the domain pointing to the server. Wait
until `dig +short app.example.com` returns the server's address. Caddy needs this to obtain certificates.

## 2. Prepare the server (as root)

```bash
apt-get update && apt-get -y upgrade && apt-get install -y ca-certificates curl git ufw unattended-upgrades
```

```bash
adduser --disabled-password --gecos "" deploy && usermod -aG sudo deploy
```

```bash
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh
```

```bash
ufw default deny incoming && ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable
```

Disable SSH password logins: set `PasswordAuthentication no` and `PermitRootLogin no` in
`/etc/ssh/sshd_config`, then:

```bash
systemctl restart ssh
```

## 3. Install Docker Engine (official repository)

```bash
install -m 0755 -d /etc/apt/keyrings && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc && chmod a+r /etc/apt/keyrings/docker.asc
```

```bash
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
```

```bash
apt-get update && apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin && usermod -aG docker deploy
```

## 4. Get the code (as `deploy`)

```bash
sudo -iu deploy
```

```bash
git clone https://github.com/<owner>/<repo>.git ~/app && cd ~/app
```

## 5. Configure secrets

```bash
cp infra/.env.example infra/.env && chmod 600 infra/.env
```

Edit `infra/.env`: set `DOMAIN`, `ACME_EMAIL`, `SMTP_URL`, `MAIL_FROM`, and replace every
`REPLACE_ME` with a fresh secret. Generate each one with:

```bash
openssl rand -base64 32
```

For `ENCRYPTION_KEKS` keep the id prefix: `ENCRYPTION_KEKS=kek-2026-01:<base64 key>`. **Store a copy
of `ENCRYPTION_KEKS`, `BLIND_INDEX_KEY` and `SECRET_KEY` in a password manager outside the server:
without the key-encryption keys, encrypted data and backups cannot be read.**

## 6. Deploy

```bash
infra/scripts/deploy.sh
```

This builds the images, starts PostgreSQL/Valkey/MinIO, takes a backup, applies the migrations, starts
the API, worker, web and Caddy, and waits until `/ready` answers. The first run takes several
minutes (image builds and the first certificate).

## 7. Create the Founder (once)

```bash
infra/scripts/founder-bootstrap.sh
```

It asks for the e-mail, name and password (not echoed). Running it again is refused: the Founder is
unique and permanent. Open `https://<DOMAIN>/entrar`, sign in, and set up two-step verification
(authenticator app or passkey); save the recovery codes outside the server.

## 8. Check

```bash
curl -fsS https://app.example.com/health
```

```bash
docker compose -f infra/docker-compose.yml --env-file infra/.env ps
```

All services should be `running`/`healthy` (`migrate` and `minio-init` exit after finishing).

## 9. Backups

Schedule a daily backup (as `deploy`), keeping 14 days on the server:

```bash
(crontab -l 2>/dev/null; echo "17 3 * * * cd ~/app && infra/scripts/backup.sh >> ~/backup.log 2>&1") | crontab -
```

Copy `infra/backups/` off the server every day (e.g. with `rclone` to object storage in another
region). Practise a restore on a separate server before relying on it:

```bash
infra/scripts/restore.sh infra/backups/<STAMP>
```

## 10. Updating

```bash
cd ~/app && git pull && infra/scripts/deploy.sh
```

or deploy a tag: `infra/scripts/deploy.sh v1.2.0`. Every deploy backs up first and applies only new
migrations (applied ones are checksum-verified and never edited).

## Rotating encryption keys

1. Add the new key-encryption key to `ENCRYPTION_KEKS` (`old:<key>,new:<key>`), set
   `ENCRYPTION_ACTIVE_KEK=new`, deploy: data keys are re-wrapped on start.
2. Once every service runs with the new key, remove the old one from `ENCRYPTION_KEKS` and deploy again.
