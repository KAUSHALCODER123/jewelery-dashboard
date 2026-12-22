# Parivar cloud

The whole ERP in a browser, for many shops on one server. It runs the desktop app's own code (`electron/`) on the server, so a bill, a report or a tax figure is worked out by the same lines in both.

- **Each shop is a separate database file.** A signed-in session is tied to one shop, and the process that answers it opens only that shop's file. No query can reach another shop.
- **Many devices, one shop.** Tablets, counter and office can work at once. A change made on one appears on the others by itself.

## Put it online

You need a server with Docker (2 GB of memory is plenty to start) and a web address pointing at it.

```sh
cd cloud
printf 'DOMAIN=erp.example.com\nAPP_SECRET=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --build
```

Keep a copy of `.env`. Without `APP_SECRET`, saved WhatsApp tokens can't be read.

Run **one** app container. Two on the same data would each keep their own idea of what is current.

## Shops

```sh
docker compose exec app node admin.cjs add surat-1 "Surat Jewellers"      # prints the owner's password once
docker compose exec app node admin.cjs password surat-1                   # owner forgot it
docker compose exec app node admin.cjs stop surat-1                       # sign everyone out, refuse new sign-ins
docker compose exec app node admin.cjs start surat-1
docker compose exec app node admin.cjs list
```

To bring over a shop from the desktop app, take a backup there (Settings → Data & Backup), then:

```sh
docker compose cp backup.db app:/tmp/backup.db
docker compose exec app node admin.cjs add surat-1 "Surat Jewellers" --import /tmp/backup.db
```

The owner signs in with the shop code, `admin` and that password, and adds each salesman under Settings → Users.

## Printing from tablets

The printer button in the top bar decides where a device's bills come out:

| Device | Choose |
|---|---|
| Salesman's tablet | **Send to the counter** |
| Computer with the printer | **This is the counter computer**, and leave the page open |
| Anything with its own printer | **Print on this device** |

Two counter computers can't both print the same bill. If the counter is off, bills wait and print when it is back.

A browser asks before each print. To print without asking, start Chrome on the counter computer with `--kiosk-printing`; it uses the default printer.

## Backups

The server takes a copy of each shop in use every day, on the **same disk**. Also turn on your provider's disk snapshots, or copy the `shops` volume elsewhere every night. Owners can download their own backup from Settings.

## Desktop only

Google Drive backup, the Wi-Fi mobile view, raw label printers and sending straight to Tally need a program on the shop's own network. In the cloud, labels print through the browser, Tally files download, and WhatsApp opens with the message written but without the PDF attached.

## Work on it

```sh
npm ci --prefix cloud
npm run test:cloud                                 # build, then the server tests
node cloud/test/browser.cjs shots                  # two tablets and a counter in real windows
npm run test:flows:web             # 143 checks: buying, selling, returns, orders, reports, restore, clicked through in the hosted app
APP_SECRET=dev INSECURE_HTTP=1 npm --prefix cloud start   # http://localhost:8080

node cloud/bench/seed.cjs big 12000                # a shop with 12,000 bills
node cloud/bench/reads.cjs big --sql               # how long each screen's questions take
node cloud/bench/writes.cjs big-copy               # how long each save takes; it writes, so use a copy
```

| Setting | |
|---|---|
| `APP_SECRET` | Required |
| `DATA_DIR` | Where shops are kept; `cloud/data` if not set |
| `PORT` | 8080 |
| `TRUST_PROXY=1` | Behind a proxy, take the visitor's address from it |
| `INSECURE_HTTP=1` | Allow sign-in without HTTPS, for local work only |
| `MAX_OPEN_SHOPS` | Shops kept open at once; 200 |
