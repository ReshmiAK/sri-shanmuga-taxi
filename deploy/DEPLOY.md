# Deploying the server

This puts the backend, the database and the office web panel on one small server in India, behind
https. The phone apps then talk to that server. Allow an afternoon, plus a few days of waiting for the
SMS registration (step 0).

These steps were written for **Ubuntu 22.04 or 24.04** on a small VPS. They have not been run on a real
server yet: do the first pass on a throwaway server, or read each command before you run it.

## 0. Things to start now, because they take days

| What | Why it matters |
|---|---|
| **MSG91 account and DLT registration** (your sender ID and an OTP template) | Without SMS, nobody can sign in. Indian SMS needs DLT approval, which takes a few days. |
| **A domain name**, for example `taxi.yourdomain.in` | The apps need an `https://` address. |
| **Firebase**: add the driver Android app, download the new `google-services.json` | Push alerts for ride offers. See the main README. |
| **Google Play Developer account** | Needed to publish. Start the identity checks early. |

## 1. Get a server

- A VPS in an Indian region (for example Mumbai or Bangalore) with **2 GB RAM**, 1 or 2 CPU cores and
  20 GB or more of disk. This is enough for a small fleet; the server runs as one process.
- Point a DNS **A record** for your domain (for example `taxi.yourdomain.in`) at the server's IP address.

## 2. Secure it

```bash
# as root, once
adduser deploy                      # a normal user to run the app
usermod -aG sudo deploy
# copy your SSH key to that user, then switch to it and turn off password logins:
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl restart ssh

sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable
sudo apt update && sudo apt -y upgrade
sudo apt -y install unattended-upgrades
```

## 3. Install the software

```bash
sudo apt -y install git nginx postgresql postgresql-contrib certbot python3-certbot-nginx curl

# Node.js 20 (LTS)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt -y install nodejs
sudo npm install -g pm2
node -v && psql --version           # Node 20 or newer, PostgreSQL 14 or newer
```

## 4. Create the database

Choose a long random password and keep it for step 5.

```bash
sudo -u postgres psql <<'SQL'
CREATE USER taxi_app WITH PASSWORD 'PUT-A-LONG-RANDOM-PASSWORD-HERE';
CREATE DATABASE taxi OWNER taxi_app;
SQL
```

## 5. Install the app

```bash
sudo mkdir -p /opt/shanmuga-taxi && sudo chown deploy:deploy /opt/shanmuga-taxi
git clone https://github.com/ReshmiAK/sri-shanmuga-taxi.git /opt/shanmuga-taxi
cd /opt/shanmuga-taxi/backend
npm ci --omit=dev

cp .env.production.example .env
nano .env                           # fill in every line marked CHANGE (see the notes in that file)
chmod 600 .env
```

Also set `CONTACT_EMAIL`, `CONTACT_PHONE` and `CONTACT_ADDRESS` in that file: the public privacy page (`/privacy/`, which Google Play requires) shows them, and they are not stored anywhere in the code.

Make the secrets:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # use this as JWT_SECRET
```

Put the Firebase service-account key somewhere only the app can read it:

```bash
sudo mkdir -p /etc/shanmuga && sudo chown deploy:deploy /etc/shanmuga && chmod 700 /etc/shanmuga
# copy the key you downloaded from Firebase to /etc/shanmuga/firebase.json, then:
chmod 600 /etc/shanmuga/firebase.json
```

Create the tables, the starter fare rates and the first admin:

```bash
npm run migrate          # prints "Admin ready" and "Database ready"
npm run check-push       # checks the Firebase key (the apps' own file is checked at build time)
```

> The first admin is created from `ADMIN_PHONE` and `ADMIN_PASSWORD`. **`migrate` sets the admin's password
> from `.env` every time it runs.** After the first run, either leave it as it is, or delete the
> `ADMIN_PASSWORD` line so it is never reset by accident.

## 6. Keep it running

```bash
cd /opt/shanmuga-taxi
pm2 start deploy/ecosystem.config.js
pm2 save
pm2 startup                         # run the command it prints, so the app starts after a reboot
pm2 install pm2-logrotate           # keeps the logs from filling the disk
curl http://127.0.0.1:4000/health   # {"ok":true}
```

Run **one** copy only. Ride offers are tracked in memory, so a second process would split them.

## 7. https with nginx

```bash
sudo cp /opt/shanmuga-taxi/deploy/nginx-shanmuga.conf /etc/nginx/sites-available/shanmuga
sudo sed -i 's/YOUR_DOMAIN/taxi.yourdomain.in/g' /etc/nginx/sites-available/shanmuga     # your domain
sudo ln -s /etc/nginx/sites-available/shanmuga /etc/nginx/sites-enabled/shanmuga
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d taxi.yourdomain.in      # free certificate; says yes to the redirect to https
```

The certificate renews itself. Check with `sudo certbot renew --dry-run`.

## 8. Check it works

- `https://taxi.yourdomain.in/health` shows `{"ok":true}`.
- `https://taxi.yourdomain.in/admin/` shows the office login. Sign in as the admin and change nothing yet.
- Open the admin's **Live view**: it should say it is connected, with no "Live updates disconnected" message.
  (That message means the websocket is not getting through nginx.)
- Add one dispatcher in the **Dispatchers** tab and sign in as them in a private window.
- Ask for an OTP from a real phone number. The SMS should arrive within a few seconds.

## 9. Backups

The database also holds every driver's documents, so one backup covers everything.

```bash
chmod +x /opt/shanmuga-taxi/deploy/*.sh
sudo mkdir -p /var/backups/shanmuga-taxi && sudo chown deploy:deploy /var/backups/shanmuga-taxi
/opt/shanmuga-taxi/deploy/backup-db.sh          # try it once
crontab -e
#   30 2 * * *  /opt/shanmuga-taxi/deploy/backup-db.sh >> /var/log/shanmuga-backup.log 2>&1
```

A backup on the same server dies with the server. **Copy the backups off it** (for example `rclone` to
Google Drive or another cloud, or `scp` to your office PC), and **try restoring one** on a spare machine:

```bash
gunzip -c taxi-2026-12-01-0230.sql.gz | psql "postgres://taxi_app:PASSWORD@localhost:5432/taxi_restore_test"
```

## 10. Updating later

```bash
/opt/shanmuga-taxi/deploy/update.sh      # backs up, pulls, installs, migrates, restarts, checks health
```

## 11. Watching it

- `pm2 status`, `pm2 logs shanmuga-taxi-api`, and `pm2 monit`.
- A free uptime monitor (for example UptimeRobot) pinging `https://taxi.yourdomain.in/health` every 5 minutes,
  emailing or texting you when it fails.
- Disk space: `df -h`. Database size: it grows with ride history and driver documents.

## 12. Connect the phone apps

In `mobile-customer/eas.json` and `mobile-driver/eas.json`, set `EXPO_PUBLIC_API_URL` in the `production`
profile to `https://taxi.yourdomain.in`. A store build refuses to start if it is missing or not https.
See the main README for the Firebase file and `eas build`.

## Before you tell drivers it is live

- [ ] `OTP_DEV_MODE=false` and a real SMS arrives.
- [ ] The admin password is strong, and not the test one.
- [ ] `https://…/health` works from your phone's mobile data, not only from Wi-Fi.
- [ ] A backup ran and you restored it once.
- [ ] The uptime monitor is on.
- [ ] Real fare rates are set in the **Fares** tab.
- [ ] The test drivers, test rides and test customers are gone (a fresh database never had them).
- [ ] You can sign in as admin and as a dispatcher, and a dispatcher cannot open the admin tabs.

## Good to know

- **Maps cost and limits.** With no key the server uses straight-line distance (10 to 20 percent off on winding
  roads), and place search uses OpenStreetMap's free service, which is for light use only. For real use, set
  `GOOGLE_MAPS_API_KEY` (billed per request, restrict it to your server's IP) or host your own routing and search.
- **One server.** This setup handles a small fleet on one machine. If you grow a lot, the first thing to change is
  moving the ride-offer tracking out of memory so that more than one process can run.
- **Never commit `.env` or the Firebase key.** Both are already ignored by git.
