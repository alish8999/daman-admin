# Admin Portal — Hosting & Deployment Reference

This documents the live, hosted setup for `daman-admin-backend` and `daman-admin-frontend`,
stood up 2026-09-14. See also `Docs/superpowers/specs/2026-08-29-admin-cloudflare-deploy-design.md`
(in the main `daman-backend` repo checkout) for the original design rationale — this file is the
concrete "what's actually running and how to operate it" reference; that spec is the "why".

## 1. Architecture at a glance

| Piece | Where | Notes |
|---|---|---|
| `daman-admin-backend` | Hetzner CX23 droplet, `162.55.51.189`, `systemd` service | Spring Boot + H2 file DB, behind a Cloudflare Tunnel |
| `daman-admin-frontend` | Cloudflare Pages, project `daman-admin` | Static build, deployed via `wrangler` CLI (not Git integration) |
| Public API domain | `https://admin-api.damansoft.com` | Routes through the Cloudflare Tunnel to the backend's `localhost:8083` |
| Public portal domain | `https://admin.damansoft.com` | Cloudflare Pages custom domain |
| Installer downloads | Cloudflare R2, bucket `daman-installers`, custom domain `https://dl.damansoft.com` | Replaced a Google Drive link on `daman-website` |
| Marketing site | GitHub Pages, `damansoft.com` (see `daman-website`'s own `CNAME` file) | Unrelated hosting method, just noting it deploys via git push, unlike the two above |

No inbound ports are open on the server except SSH — the Tunnel makes an outbound-only connection
to Cloudflare's edge, so the backend is never directly reachable from the internet.

## 2. The server

- Host: Hetzner Cloud, CX23 (4GB RAM / 2 vCPU), Ubuntu, Nuremberg region.
  (Nuremberg capacity was sold out for several plans at signup time — availability is
  per-location, not account-wide; if you ever need a second server, check multiple Hetzner
  locations before assuming a plan is unavailable everywhere.)
- Access: `root@162.55.51.189`, **SSH key auth** (set up 2026-09-14). The key pair is
  `~/.ssh/daman_admin_deploy` (ed25519, no passphrase) with the public half in the server's
  `~/.ssh/authorized_keys`, wired up by a `Host 162.55.51.189` stanza in `~/.ssh/config`
  (`User root`, `IdentityFile ~/.ssh/daman_admin_deploy`, `IdentitiesOnly yes`). Plain
  `scp`/`ssh root@162.55.51.189` from this machine picks that up automatically — **no password
  prompts any more**, which is also what makes a non-interactive deploy (the dashboard in §6.2,
  or a future CI pipeline) possible at all. Password auth is still enabled server-side as a
  fallback; the private key lives only on this dev machine, so treat it like the license key —
  losing the machine means re-adding a new public key via the Hetzner console.
- Firewall: Hetzner Cloud Firewall, inbound SSH only. `fail2ban` installed (password auth is
  still accepted server-side as a fallback, so brute-force protection still earns its keep).
- JDK 21 headless installed via `apt install openjdk-21-jre-headless`.

## 3. Backend (`daman-admin-backend`)

### 3.1 Where things live on the server

- Jar: `/root/daman-admin-backend.jar`
- License key pair: `/root/daman_admin/keys/` (`license-private.pem` / `license-public.pem`)
  — **note the real path is `~/daman_admin/keys/`, not `~/.daman/keys/`** (an earlier draft of
  the deploy spec had this wrong; verified against `LicenseKeyService.java`).
- H2 database: `/root/daman_admin/admin/admin_data.mv.db` (+ `.trace.db`, `.lock.db`)
- `systemd` unit: `/etc/systemd/system/daman-admin-backend.service`
- Log: `/var/log/daman-admin-backend.log`

### 3.2 Why the license key and database matter so much

The backend's `LicenseKeyService` **silently generates a brand-new RSA key pair** on first boot
if it doesn't find one at the path above. If that ever happens on this server instead of using
the real key, every license `.dat` signed afterward would use a different key than the
`license-public.pem` baked into every already-shipped client installer — meaning new licenses
would simply fail to validate on any existing customer's install. There is no way to fix that
after the fact except re-issuing every client's license.

**Before ever restarting a freshly-provisioned instance of this app, confirm the real key and
database are in place.** After any restart, always check the log for:
```
grep "License RSA key pair" /var/log/daman-admin-backend.log | tail -1
```
It must say **"loaded from"**, never "generated and saved to".

### 3.3 Deploying an update

Use the script — don't do this by hand:
```powershell
D:\Daman\src\daman-admin\deploy-admin-backend.ps1
```
It builds the jar (JDK 21 explicitly — IntelliJ's bundled JBR silently breaks Lombok), uploads it,
restarts the `systemd` service, and verifies both the license-key-loaded log line and a `200`
from the public health endpoint (retrying for ~18s since Spring Boot doesn't always finish
starting within a few seconds of a restart). Runs unattended — no password prompts, since both
the `scp` and the `ssh` step authenticate with the SSH key from §2.

A local dashboard for running this script (with live streamed output) is also available — see §6.2.

If you ever do this by hand instead, the three commands are:
```powershell
scp "D:\Daman\src\daman-admin\daman-admin-backend\target\daman-admin-backend-0.0.1-SNAPSHOT.jar" root@162.55.51.189:/root/daman-admin-backend.jar
ssh root@162.55.51.189 "systemctl restart daman-admin-backend"
```

### 3.4 The `scp -r` nested-folder trap (why the initial deploy briefly showed 0 clients)

If an `scp -r <local-folder> user@host:/remote/path` transfer fails partway (e.g. the source file
was locked by a still-running local process — always stop your local admin-backend before copying
its database), the failed attempt can still leave the **destination directory** created on the
remote side. Retrying the same command then copies your local folder **inside** that
already-existing directory instead of filling it — e.g. `/root/daman_admin/admin/admin/admin_data.mv.db`
one level deeper than the app expects, while the app boots against the shallower path, finds
nothing, and silently creates a fresh empty database there.

Symptom: everything looks fine (login works, no errors in the log, CORS fine) except the data is
just... empty. Always verify file sizes match on both ends (`ls -la` locally and remotely) after
any `scp -r`, especially after a first attempt failed.

## 4. Cloudflare Tunnel

- Tunnel name: `daman-admin`, ID `4f0ba07b-dfae-4929-bf81-3cefe14cdaaa`
- Config: `/etc/cloudflared/config.yml` — routes `admin-api.damansoft.com` → `http://localhost:8083`
- Runs as its own `systemd` service (installed via `cloudflared service install`, not the
  hand-written unit pattern used for the Java app)
- Credentials: `/root/.cloudflared/4f0ba07b-dfae-4929-bf81-3cefe14cdaaa.json`

### 4.1 Why the hostname is `admin-api.damansoft.com`, not `api.admin.damansoft.com`

Cloudflare's free Universal SSL certificate only covers **one** wildcard level (`*.damansoft.com`).
`api.admin.damansoft.com` is *two* levels below the apex, which that certificate doesn't cover —
the TLS handshake fails outright (`SEC_E_ILLEGAL_MESSAGE` / fatal TLS alert on Windows' schannel)
even though DNS resolves fine to real Cloudflare IPs. **Any new hostname added under this zone
must stay one level deep** unless Cloudflare's "Total TLS" (SSL/TLS → Edge Certificates) is turned
on for the zone first.

## 5. Frontend (`daman-admin-frontend`)

### 5.1 Deploying an update

```powershell
D:\Daman\src\daman-admin\deploy-admin-frontend.ps1
```
Builds in production mode, **verifies the built bundle actually contains `admin-api.damansoft.com`
and does NOT contain `localhost:8083`** before deploying (refuses to deploy otherwise — see §5.2
for why this check exists), then runs `wrangler pages deploy`. Reuses your cached `wrangler` OAuth
login from the first deploy; only re-prompts if that token has expired.

A local dashboard for running this script (with live streamed output) is also available — see §6.2.

Manual equivalent, if needed:
```powershell
cd D:\Daman\src\daman-admin\daman-admin-frontend
npx ng build --configuration production
npx wrangler pages deploy dist/daman-admin-frontend/browser --project-name=daman-admin
```

### 5.2 `environment.prod.ts` / `fileReplacements` — this didn't exist before this deploy

There was **no `environment.prod.ts`** and **no `fileReplacements` wired into `angular.json`**'s
production build config — meaning every previous "production" build still silently baked in
`http://localhost:8083`. Both are fixed now (`environment.prod.ts` has
`apiUrl: 'https://admin-api.damansoft.com'`), but if this project's environment files are ever
restructured, re-verify a production build actually contains the real API URL before trusting a
deploy — the deploy script's built-in check exists specifically because this bug shipped silently
once already.

### 5.3 Deployment method: direct CLI, not Git integration

Pushing to GitHub has **no effect** on what's live at `admin.damansoft.com` — this project deploys
via the `wrangler pages deploy` CLI command directly from a local build, not Cloudflare Pages' Git
integration. Push to GitHub for source-control hygiene, but a real deploy always needs the script
above run afterward.

(Cloudflare Pages *does* support Git integration as a simpler long-term option — connecting the
repo would make every push auto-deploy, no manual step needed. Not set up yet; worth doing if the
manual step becomes annoying.)

### 5.4 CORS

`daman-admin-backend`'s `CorsConfig.java` allows `https://admin.damansoft.com` in addition to the
local dev ports. If the frontend's domain ever changes, update `allowedOrigins` there too and
redeploy the backend.

## 6. Installer hosting (Cloudflare R2)

- Bucket: `daman-installers`
- Custom domain: `https://dl.damansoft.com` (one level under the apex — fine per §4.1's rule)

### 6.1 Shipping a new generic build

Use the script — it does the whole release end to end:
```powershell
D:\Daman\src\daman-admin\deploy-generic-release.ps1 -Version 1.0.4
```
It finds `Daman_1.0.4_generic.exe` / `32-Daman_1.0.4_generic.exe` in `clients-build/generic/`
(build these first via the admin portal's "Build Generic" button — see §8), uploads both to R2,
verifies each is actually live at `dl.damansoft.com` with a matching file size, rewrites the
four download links in `daman-website/index.html` (AR/EN × 64-bit/32-bit) to point at the new
filenames, and then **commits and pushes that change itself** (scoped to just `index.html`,
never a blanket `git add -A`) — that site deploys via GitHub Pages on push, unlike the two
Cloudflare-hosted pieces above, so this last step is what actually makes the new version live
on the public download page. If nothing changed (the website already referenced this exact
version), it skips the commit instead of creating an empty one.
A local dashboard for running it (with live streamed output) is also available — see §6.2.

**Every run ends by reconciling the website checkout with its remote and verifying what is
actually published** — `git fetch`, push anything the branch is ahead by, then compare
`HEAD:index.html`'s blob hash against the upstream branch's. This is not belt-and-braces: the
page is built from the *remote* branch, so a run whose `git push` fails leaves a commit that
exists only on this PC, and the file then already carries the new version, which used to send
every later run of that same version down the "nothing changed" path and print a green **Done**
while `damansoft.com` kept offering the previous build. That is exactly what happened to 1.7.0
on 2026-11-24: the installer went live on `dl.damansoft.com`, the bump commit was never pushed,
and the download page sat on 1.6.8 (the APK link, pushed a minute earlier by
`deploy-mobile-release.ps1`, did update — which is why the page looked half-stale). The same
run also asserts that the markers it rewrote are present afterwards, so a future restyle that
renames `.dl-version` or moves a download link fails the release loudly instead of silently
freezing the page on whatever version it was showing. Both scripts carry this check.

**Also uploads `latest.yml` + the 64-bit installer's `.blockmap`, and `latest-x86.yml` + the
32-bit installer's `.blockmap`, if present** (added 2026-09-26/27 for the Windows generic-build
auto-update feature — `daman-frontend`'s `package.json` `build.publish` is a `generic` provider
pointed at `https://dl.damansoft.com/`, and `BuildService.java`'s
`copyUpdateMetadataIfPresent()` copies these out of `dist-electron/` into `clients-build/generic/`
alongside the installer, before that directory gets wiped). These files are what the shipped
app's own update-checker reads to detect and download a newer version.

**Two separate channel files, one per architecture — this is load-bearing, not cosmetic.**
electron-updater has no built-in per-architecture channel file on Windows (confirmed in its own
source: *"due to historical reasons for windows we use channel name without platform
specifier"*) — every Windows install, 32-bit or 64-bit, would otherwise request the exact same
`latest.yml`. A real bug hit during live testing: the 32-bit build (which uses a separate
`electron-builder.win-x86.json` config) was silently overwriting the correct 64-bit `latest.yml`
with one referencing a filename that was never uploaded, breaking auto-update for *every*
architecture on every release, regardless of build order. Fixed by giving 32-bit installs their
own channel (`update-checker.js` sets `autoUpdater.channel = 'latest-x86'` when
`process.arch === 'ia32'`), which is why `electron-builder.win-x86.json` needs its own
`nsis.artifactName` and why this script uploads a distinct `latest-x86.yml` alongside the
64-bit `latest.yml` rather than sharing one file. Each uploads to the bucket root, unversioned
— every release overwrites its own architecture's previous file, never the other one's.

Missing any of these four metadata files only logs a warning and skips it — every older
already-built version, and anything built before this feature existed, has none of them, and
that's fine: those installs just don't get an update-check notification, nothing breaks.

**The Android app has its own update feed: `latest-android.json`** (added 2026-12-04).
`deploy-mobile-release.ps1 -Version X` uploads `Daman_X_generic.apk`, verifies it is live, then
writes and uploads `latest-android.json` to the bucket root (`version`, `url`, `file`, `size`,
`sha256`, `releaseDate`, `changelogText`, served `no-cache`). The phone till reads it on start,
every 6 hours and from its "check for updates" button, and offers the download when the version
there is newer than its own. The notes come from `Daman_X_generic.apk.notes.json`, which the
admin's Android build writes next to the APK (`BuildService.writeAndroidUpdateNotes()`); an APK
built before that change goes up with no notes, which is fine. A `-SkipWebsite` run leaves the
feed alone, so a tester build is never offered to every shop.

Manual equivalent, if needed:
```powershell
npx wrangler r2 object put daman-installers/<filename>.exe --file "<local path>" --remote
```
**The `--remote` flag is not optional.** Without it, `wrangler r2 object put` silently writes to
a local Miniflare-simulated bucket on your own machine — the command reports "Upload complete"
either way, but nothing actually reaches the real bucket. This bit us once already; the script
above guards against it by verifying the live file size afterward, not just trusting the CLI's
own success message. Going this manual route also means updating the four download links in
`daman-website/index.html` yourself, then committing and pushing the change.

- This replaced a Google Drive-hosted download — Drive isn't a great fit for large installers
  (virus-scan warnings past ~100MB, shared-link download quotas, no analytics, tied to a personal
  account).

### 6.2 Deploy Dashboard (optional, local convenience)

Instead of running the `.ps1` scripts by hand, `deploy-dashboard/` provides a local
browser UI that runs them with live streamed output:

```powershell
cd daman-admin\deploy-dashboard
npm start
```

Then open `http://127.0.0.1:5500/` in a browser. Each card runs the matching script and streams
its output live: Admin Backend, Admin Frontend, Generic Release (its version field is pre-filled
from the highest version already built in `clients-build/generic/`), and a **Hosted Store** group:

- **Create online client** - provisions one hosted store (see §10.2).
- **Hosted Store Backend (all stores)** - `deploy-store-backend.ps1`: builds `daman-backend`, ships
  the one shared `/root/daman-store.jar`, and restarts every store one at a time. It takes **no
  arguments** (no client code, no port: the provisioning endpoint owns the per-store units) but it
  does need an admin Bearer token — **paste it into the Create online client card's "Remote portal
  token" field first and this card reuses it** (see §10.3).
- **Hosted Store Frontend (shared)** - `deploy-store-frontend.ps1`: deploys the one shared
  `daman-store` Pages project.

The dashboard also has a hosted-store fleet table (suspend, resume, restart, remove) and the
release buttons split into Deploy & restart all / Deploy / Restart all: see §10.7.

The only hosted-store argument is the Pages project name, fixed in `deploy-dashboard/lib/slots.js`
and never taken from the request. The dashboard has to be restarted (`Ctrl+C`, `npm start`) to
pick up slot changes.

This is a thin wrapper: it spawns the same scripts documented above, unmodified, and adds no
new deploy logic of its own. It depends on the SSH key auth from §2 — a spawned script has no
terminal to type a password into, and its stdin is deliberately closed, so anything that did
prompt would fail fast rather than hang. It binds to `127.0.0.1` only, rejects cross-origin
requests to its `/api/*` endpoints (a deploy is a plain `GET`, so without that check any page
open in the same browser could trigger one), and has no auth of its own beyond that.

## 7. Connecting to the live database locally (IntelliJ / DataGrip)

The server's firewall only allows SSH, so any DB client needs an SSH tunnel — and H2's
`AUTO_SERVER` mode (used for the `admin_data` datasource) has a quirk worth knowing about.

### 7.1 The manual tunnel (works regardless of IDE)

IntelliJ's own built-in "Use SSH tunnel" checkbox has a driver-template bug specific to H2's
`tcp://` URL shape (it can't auto-detect host/port from it, even when a matching "Remote" URL
template already exists in the driver's config — throws "Host & port not found"). Simplest fix:
open the tunnel yourself and leave IntelliJ's own SSH tunnel option **unchecked**.

```powershell
ssh -L 43667:127.0.1.1:43667 root@162.55.51.189 -N
```
(No output, no prompt back — that's correct, it means it's just sitting there forwarding.
Leave the window open for as long as you want the connection to work.)

The port (`43667` above) is **not fixed** — H2's `AUTO_SERVER` mode picks a port dynamically each
time the app starts. Before connecting, always check the current port (and see §7.2 for the ID
you'll also need):
```bash
cat /root/daman_admin/admin/admin_data.lock.db
```
Look for `server=127.0.1.1:<port>`.

### 7.2 The critical part: the JDBC URL needs the lock file's `id`, not the file path

This is the one that cost the most time to figure out. `AUTO_SERVER` mode doesn't let a TCP client
connect using the actual file path (`root/daman_admin/admin/admin_data`) — it requires the
randomly-generated `id` from the same lock file, used as a one-time security key
(`org.h2.server.TcpServer.checkKeyAndGetDatabaseName` — confirmed by reading H2 2.4.240's own
source). Using the file path instead throws a **misleading** `Wrong user name or password`
error that has nothing to do with the actual `sa`/blank credentials being wrong.

```bash
cat /root/daman_admin/admin/admin_data.lock.db
```
```
#FileLock
hostName=ubuntu-4gb-nbg1-1
id=1a09f38f17262ebecd53dfd2056374b11acb41c2675      <-- use THIS as the "database" part of the URL
method=file
server=127.0.1.1:43667                              <-- use THIS port
```

Correct connection:
- **URL**: `jdbc:h2:tcp://localhost:<port from lock file>/<id from lock file>`
- **User**: `sa`, **Password**: (blank)

**This `id` (and the port) change every time the backend restarts.** There's no way to make this
a stable, one-time connection string — re-check the lock file after any redeploy or restart before
reconnecting.

### 7.3 Why not just switch this database to SQLite to avoid all this?

Considered and deliberately rejected. This is live production data (client records, signed
licenses, billing history) — migrating engines means an actual data migration, not a driver swap,
and this codebase has a well-documented history of SQLite-specific dialect bugs (stale CHECK
constraints on enum columns, Hibernate `getFloat()` precision truncation, etc. — see the main
`daman-backend` repo's `CLAUDE.md`) that admin-backend's own queries have never been tested
against. All of that risk to solve a local DB-browsing convenience problem, for a tool that
already works. Not worth it.

## 8. Building the generic installer itself

The "Build Generic" button in the admin portal (`BuildService`) still only works against your
**local** admin-backend/admin-frontend (`localhost:8083` / `:4201`), not the hosted
`admin.damansoft.com` instance — and that's fine, not a gap to fix. Two reasons:

1. It reads static, checked-in config (`client.config.generic.json`), never anything from the
   admin database — so it was never tied to *which* admin-backend instance you're using.
2. It needs the full local toolchain (Maven, JDK, Node, `electron-builder`) plus a checkout of
   `daman-backend`/`daman-frontend` — none of which has any reason to live on the tiny hosting
   box. The hosted instance is for remote client/license/billing management; building installers
   stays a local-machine operation.

Output lands in `D:\Daman\src\clients-build\generic\` as `Daman_<version>_generic.exe` /
`32-Daman_<version>_generic.exe` — feed that version into `deploy-generic-release.ps1` (§6.1) to
actually ship it.

The longer-term plan (not started — see §9) is a GitHub Actions release-tag workflow that builds
in CI instead, fully decoupling this from any admin-backend instance or local machine.

## 9. What's NOT done yet (tracked follow-ups)

- **Nightly H2 → R2 backup cron.** The server is currently a single point of failure — no
  redundancy at all if the disk fails or the instance is lost.
- **Offline backup of the license private key** (`/root/daman_admin/keys/license-private.pem`).
  Losing this means no new license can ever be signed again for the existing public key. Should
  live in a password manager or similar, not just on the one server.
- **GitHub Actions CI/CD.** Both deploy scripts are still manually triggered from a local machine
  (or from the dashboard in §6.2, which is still local). Cloudflare Pages' Git integration would be
  the easy win for the frontend specifically (§5.3); the backend now has what it was missing — SSH
  key auth is set up (§2), so a CI workflow would only need that private key as a repo secret.
- **Release-tag → R2 pipeline + public `/get/<token>` download page** — the longer-term pieces
  from the original deploy spec's §6–7, not started.

## 10. Hosted ("online") stores - runbook

Hosted stores are the online edition of the POS, sold alongside the desktop installer. Design
rationale: `Docs/superpowers/specs/2026-10-24-online-store-provisioning-design.md`. This section is
what to run and what to do when it breaks. `daman-backend` was **not** changed for this feature:
everything it needs per store is an existing property or JVM flag, so the POS-backend reference docs
(`Docs/ARCHITECTURE.md` etc.) are unaffected. The endpoints below belong to the *admin* backend.

### 10.1 How it fits together

- **One shared frontend.** A single Cloudflare Pages project, `daman-store`, serves every hosted
  customer. It is deployed once (Hosted Store Frontend card), not per customer. The frontend works
  out its API host at runtime, so one build serves all of them.
- **One shared jar.** `/root/daman-store.jar` runs every store.
- **Per store:** its own systemd unit `daman-store-<clientCode>`, its own port (from 8091 upward),
  and `-Duser.home=/root/stores/<clientCode>`. That flag is what isolates the store's `license.dat`,
  `machine-id.cache`, `clock.dat`, `active-client.json`, SQLite database and log. **Never remove
  it:** without it a second store's licence activation overwrites the first store's licence file,
  and the first store boots on the wrong licence after its next restart, with no error.
- **Per-store JWT secret** (`DAMAN_JWT_SECRET` in the unit). The backend's default secret ships
  inside every installer, which is a public download, and its JWT filter trusts role/permissions
  straight from the token claims with no database lookup. Without a per-store secret, anyone with
  the installer could mint an admin token accepted by every hosted store. The secret is kept in the
  registry row but the API deliberately cannot return it. It is inlined in the store's own unit,
  but that is deliberate and safe: the provisioner writes each unit `rw-------` (root-only;
  systemd reads units as root, so this costs nothing), unlike the systemd default of world-readable.
- **Backups:** the app's own existing scheduler, pointed at `/root/stores/<clientCode>/backups`
  (`daman.backup.dir`). No separate backup code. It writes one `daman_db_YYYY-MM-DD.zip` per day
  (it *checks* every `daman.backup.check-interval-hours`, default 6, but a day's file is only made
  once) and prunes beyond `daman.backup.retention-days` (default 14), so a store keeps about two
  weeks of history.
- **Registry:** each store is a `HostedInstance` row in the admin database (`GET /api/hosted-stores`):
  client code, subdomain, port, service name, hostnames, `status` (`PROVISIONING` | `ACTIVE` |
  `FAILED` | `SUSPENDED`) and `failedStage`. The response is `{stores, jarModifiedAt, totalMemoryMb,
  committedStores, heapMb}`; each store also carries live `liveStatus`, `staleness`
  (`current`/`stale`/`unknown`), `startedAt`, `backupAt` and `backupSizeBytes`.
- **viora is a partial exception:** its own Pages project and its legacy data directory
  `/root/.daman/viora`, but **since 2026-10-26 it runs the shared jar like every other store** and
  is restarted by a normal release. It was excluded before that (by service name), which made it
  the one store a release could not reach — and so the only one that never received a backend fix,
  which is how it spent weeks running the auto-backup defect that lost its data on 2026-10-25.
  - Its unit is the one hand-written unit on the box. It carries **no `-Duser.home`**, which is
    what keeps its data at `/root/.daman/viora` instead of `/root/stores/viora`, so it must never
    be re-rendered by `StoreUnitRenderer`. That is guarded by `viora` being a reserved client code
    (`SubdomainRules.RESERVED`), which provisioning refuses outright.
  - Its backups therefore land in `/root/.daman/viora/backups` (the default beside the DB file),
    not under `/root/stores/`, because its unit sets no `DAMAN_BACKUP_DIR` either.
  - `/root/daman-store-viora.jar` is kept on the box as the rollback target, not deleted.
  - Its registry row is the **oldest**, so viora is now the canary of every release: it is the
    first store restarted and the one a bad jar halts on.

### 10.2 Creating an online client

In the deploy dashboard, the **Create online client** card:

1. Paste the remote admin token (the Bearer token from an admin-portal login) to load the client list.
2. Pick the client (it must already exist in the admin panel).
3. Confirm or edit the suggested subdomain.
4. Set the licence expiry. **Blank = a perpetual licence.**
5. Click **Create**.

Notes:
- **The card answers immediately and then watches.** The POST comes back in under a second with a
  `PROVISIONING` row; the card says `Provisioning... (stage X)` and polls the registry every 5 s
  until that row reads `ACTIVE` or `FAILED`. Expect **about two minutes** of that — the Pages custom
  domain alone takes ~105 s to go from `pending` to `active`. The Create button stays disabled
  while it polls.
  - Why it is not one blocking request: the whole sequence takes 125-150 s, and
    `admin-api.damansoft.com` is reached through the Cloudflare tunnel, so the request crosses
    Cloudflare's edge — which **returns 524 after 100 s of origin silence**. Blocking reported a red
    "HTTP 524" card for every provision that in fact succeeded, and a second click then answered
    409, which looked like another failure.
  - If the card says it **stopped polling after 6 minutes**, the server has *not* stopped. Read the
    row (§10.5) before doing anything else.
  - Clicking Create again while a provision for that client is still running answers **409** and
    starts nothing — one run per client at a time, deliberately (two concurrent runs would mint two
    `ACTIVE` licence rows for the same store and wedge every later licence operation on it).
- The subdomain suggestion is legitimately **empty** when the client code has no usable ASCII letter
  or digit (e.g. an Arabic-only shop name). Nothing invents a hostname: type one (lowercase ASCII
  letters, digits, hyphens; one level deep only, see §4.1).
- Under the hood this is `POST /api/hosted-stores` with `{clientCode, subdomain, expiresAt}`,
  admin-token gated:
  - **202** with the `PROVISIONING` row — accepted; watch `GET /api/hosted-stores` for the outcome.
    A mid-sequence failure shows up there as a `FAILED` row with its `failedStage`, never as an
    error from this POST.
  - **400** — a refusal: the input is wrong and nothing was persisted.
  - **503** — this server cannot provision right now: no RAM headroom (§7 of the spec: the box holds
    about three stores) or `CLOUDFLARE_*` not configured. The request was fine; fix the server and
    resubmit unchanged.
  - **409** — the client already has an `ACTIVE` store (body is that row), or a provision for it is
    already running (body is an `error`).
- Stages, in order: `ALLOCATE`, `DATA_DIR`, `UNIT`, `START`, `INGRESS`, `API_DNS`, `FRONTEND_DNS`,
  `PAGES_ATTACH`, `PAGES_ACTIVE` (the ~105 s wait), `LICENCE`, `VERIFY`.
- `VERIFY` ends by fetching **`https://<sub>-api.damansoft.com/api/health`** — the store's own public
  URL, through Cloudflare, the way a customer reaches it. Everything before it probes `127.0.0.1`, so
  this is what makes `ACTIVE` mean "reachable" rather than "the JVM is up". A `FAILED` row at
  `VERIFY` whose message mentions the public URL means the store is running but its ingress rule or
  its DNS record is wrong — see §10.5.

### 10.3 Credentials the admin backend needs

- **Cloudflare API token** (`CLOUDFLARE_API_TOKEN`). Needs **Pages:Edit** on the account **and
  DNS:Edit** on `damansoft.com`. `cloudflared`'s `cert.pem` is not a substitute: it can create
  tunnel CNAMEs but not Pages ones. The backend also reads `CLOUDFLARE_ACCOUNT_ID`,
  `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_TUNNEL_ID` (see `application.yml`).
- **Where it lives:** *intended* home in production is a root-only `EnvironmentFile=` referenced by
  the admin backend's systemd unit. **This is not confirmed as set up:** §3.1 documents that unit
  and mentions no such file, so check the current unit first, and add it to §3.1 once it exists. The
  token must never be in a git-tracked file, nor inline in the admin unit file (units are
  world-readable by default). The dev-machine copy is `C:\Users\ASUS\.cloudflare\daman-provisioning.token`.
- **Rotate it** once provisioning is in real use: it passed through a chat transcript during design.
- **The all-stores release needs an admin Bearer token** — the restart route is token-gated. Get
  one by logging in at `admin.damansoft.com` (it is the *remote* portal's token; the local
  `:8083` one is not valid there) and paste it into the deploy dashboard's **Create online
  client** card. The **Hosted Store Backend** card reuses that same field: it `POST`s the token
  to `/api/deploy/store-backend/token`, which holds it in the dashboard's memory and hands it to
  the script in its *environment* — never on the command line, where any process on a Windows box
  can read it, and never in a URL. Nothing is written to disk and the token is gone when the
  dashboard stops.
  - Setting `DAMAN_ADMIN_TOKEN` before `npm start` still works and is the fallback for running
    `deploy-store-backend.ps1` by hand, but it is not the normal path: admin sessions live in the
    remote backend's memory, so they die whenever *it* restarts — including on the Admin Backend
    deploy this same dashboard runs, which logs every admin out. A token fixed at `npm start` goes
    stale; the pasted one does not need a dashboard restart to replace.
  - A stale token is caught by the script's own preflight (`GET /api/hosted-stores`), which fails
    with a clear 401 **before** anything is built, uploaded or restarted.

### 10.4 Releasing a new backend to every store

Run the **Hosted Store Backend (all stores)** card (or `deploy-store-backend.ps1`). It refuses to
ship anything but a generic build, checks the token against the server before changing anything,
builds, uploads `daman-store.jar.new`, copies the old jar to `/root/daman-store.jar.prev`, renames
the new one into place, then calls `POST /api/hosted-stores/restart-all` on the server.

The walk restarts `ACTIVE` stores one at a time in **id order** (the oldest paying customer is the
canary), polling `/api/health` after each (up to ~2 minutes per store), and **halts at the first
store that does not come back healthy**.

The route answers `{walked, skipped}`, and the script prints both: each restarted store, then each
row it passed over with the reason (`not ACTIVE (FAILED at stage ...)`, or viora running its own
jar). **Read the skipped list.** If `walked` is empty the script prints a loud warning instead of
"Release complete": the new jar is already in place but nothing was restarted, so every store is
still running the old jar from memory and will pick the new one up on its next unsupervised
restart. A store stuck at `FAILED` while its unit runs perfectly well looks exactly like this — fix
its row (§10.5), then re-run the release.

Read the guarantee honestly:

- It is **delayed and sequenced exposure, not containment.** The new jar is already on disk when the
  walk starts and every unit has `Restart=always`, so a store the walk never reached picks the new
  jar up by itself on its next restart.
- The health check only catches "does not boot". A jar that boots but misbehaves passes, and the
  walk carries on to every store.
- **There is no auto-rollback.** On a halt the script prints a one-line manual rollback. In essence:
  Run from the Windows dev machine; every line carries its own `ssh`, so each is safe to paste alone:
  ```bash
  ssh root@162.55.51.189 'mv -f /root/daman-store.jar.prev /root/daman-store.jar'
  ssh root@162.55.51.189 'systemctl restart daman-store-<clientCode>'      # the halted store
  ssh root@162.55.51.189 'journalctl -u daman-store-<clientCode> -n 100'   # why it failed
  ```
  Stores after the halted one were not restarted but will load the new jar on any restart, so roll
  back before then if the jar is really bad.
- **Trap:** re-running the deploy after a halt overwrites `.prev` with the already-bad jar, so the
  rollback above only works until the next deploy. Roll back (or copy `.prev` aside) *before*
  deploying again. The same holds for a **deploy-only** run, with no halt at all: every deploy
  overwrites `.prev`, so two in a row leave it holding a jar no store ever ran (§10.7).
- viora **is** part of this release (since 2026-10-26) and, being the oldest row, is restarted
  first. To roll viora alone back to its own jar:
  ```bash
  ssh root@162.55.51.189 "sed -i 's#-jar /root/daman-store.jar#-jar /root/daman-store-viora.jar#' /etc/systemd/system/daman-store-viora.service && systemctl daemon-reload && systemctl restart daman-store-viora"
  ```

### 10.5 A provision failed: reading the row and resuming

Provisioning writes the stage it is *about to* attempt into the registry row before running it, so
a `FAILED` row's `failedStage` is exactly where it stopped. Nothing is torn down automatically.

1. Look at the row: `GET /api/hosted-stores` (admin Bearer token). Find the client, read `status`
   and `failedStage`.
2. Fix the cause. Typical: `CLOUDFLARE_*` missing or the token lacking a permission (`API_DNS`,
   `FRONTEND_DNS`, `PAGES_*`); a service that will not start (`START`:
   `journalctl -u daman-store-<clientCode>`); a slow Pages domain (`PAGES_ACTIVE`: just re-run); the
   store running but unreachable at its own public URL (`VERIFY` — cloudflared did not pick up the
   new ingress rule, or the `<sub>-api` DNS record points somewhere else; the row's failure message
   names the checks). A re-run that hits a *refusal* (unknown client, bad subdomain) returns **400**,
   and one that hits **503** (no capacity, Cloudflare not configured) leaves the `FAILED` row exactly
   as it was: if `failedStage` has not moved and you got a 400 or a 503, nothing advanced.
3. **Re-run Create for the same client** (same card, or `POST /api/hosted-stores`). It resumes from
   `failedStage` rather than starting over, and answers **202** again.
   - A `PROVISIONING` row is *also* resumable the same way — that is what a run interrupted by an
     admin-backend restart leaves behind. The only thing that refuses a re-run is a provision for
     that client still running **right now** (409).
4. Re-running for a client that is already `ACTIVE` does nothing: it answers **409** with the
   existing row.

A 400 with an `error` message is a refusal before anything was created (e.g. missing subdomain):
nothing to clean up, fix the input and resubmit.

#### Abandoning a half-created store (a mistyped client, for instance)

`DELETE /api/hosted-stores/<clientCode>` (admin Bearer token) **forgets the registry row**:

```bash
ssh root@162.55.51.189 "curl -s -X DELETE -H 'Authorization: Bearer <admin-token>' \
  http://localhost:8083/api/hosted-stores/<clientCode>"
```

- It **refuses an `ACTIVE` or a `SUSPENDED` row** (409; the `SUSPENDED` refusal points at Remove). This route exists only for a store that never finished; a
  departed customer's store is **Remove**, a different operation (§10.7), not this. It also
  refuses while that client's provision is actually running (409).
- Why it exists: pick `acem` instead of `acme`, let it half-complete, and there was previously no
  way out — the resume refuses to rename a row, `existsBySubdomain` then blocks reusing `acme` on
  the correctly-named client, and the H2 console is disabled, so the only escape was an H2 shell
  over SSH.
- **It tears down no data or infrastructure** (the same stance as a failed provision), with one exception: it drops the cloudflared ingress rule for `<sub>-api.damansoft.com` (absent is fine, and it restarts cloudflared only when it removed one), because deleting the row frees its port and a surviving rule would route that hostname to the next store given the port. Still
  present after the delete, and yours to remove by hand if the store is really being abandoned:
  - the systemd unit `/etc/systemd/system/daman-store-<clientCode>.service` — and it has
    `Restart=always`, so **stop and disable it** or it keeps running and holding its port:
    `systemctl disable --now daman-store-<clientCode>` then `rm` the unit and `systemctl daemon-reload`;
  - the data directory `/root/stores/<clientCode>` (its SQLite database and backups);
  - both DNS records (`<sub>` and `<sub>-api`) in Cloudflare;
  - the `<sub>.damansoft.com` custom domain on the `daman-store` Pages project;
  - the minted licence row in the admin database (harmless: it is bound to a client code nothing
    serves any more).
- What the delete *does* free immediately: that client code, its subdomain and its port, so the
  correctly-named client can be provisioned. Note the port is only free in the **registry** — if the
  old unit is still running, the allocator's listening-port cross-check steps over it anyway.

### 10.6 Never SIGHUP cloudflared (incident, 2026-10-25)

Provisioning edits the shared `/etc/cloudflared/config.yml` and then has to make `cloudflared`
pick up the new rule. It used to do that with `systemctl kill -s HUP cloudflared`. **That does not
reload cloudflared — it stops it.** The journal from the first live provision:

```
cloudflared.service: Sent signal SIGHUP to main process 172707 (cloudflared) on client request.
cloudflared.service: Deactivated successfully.
```

Because that exit is *clean*, `Restart=on-failure` treated the unit as finished and never revived
it. The admin API and viora — a live paying store — were unreachable for about 4½ minutes
(Cloudflare `530`, `error code: 1033`) until the tunnel was started by hand. The same trap as
`daman-store-viora.service`, which was moved off `on-failure` for the same reason: a clean exit
systemd reads as success.

What to know:

- **Provisioning now runs `systemctl restart cloudflared`** and then polls `systemctl is-active`
  for ~30 s, failing the `INGRESS` stage loudly if the tunnel does not come back. A failed
  provision is resumable; a silently dead tunnel is not.
- **The restart briefly interrupts every hostname on the tunnel**, viora included, for a few
  seconds on each provision. That is a deliberate trade against a multi-minute outage. Provision
  outside trading hours if a few seconds matters.
- The earlier objection to restarting — that it would drop the tunnel carrying the provisioning
  request itself — no longer applies: Create answers `202` immediately and the stages run in the
  background, so nothing is in flight through the tunnel.
- **`cloudflared.service` should carry `Restart=always`**, so a mis-signal or a crash self-heals:

  ```
  ssh root@162.55.51.189 'mkdir -p /etc/systemd/system/cloudflared.service.d && \
    printf "[Service]\nRestart=always\nRestartSec=5\n" \
      > /etc/systemd/system/cloudflared.service.d/10-restart-always.conf && \
    systemctl daemon-reload && systemctl show -p Restart --value cloudflared'
  ```

  `daemon-reload` re-reads the unit without restarting the service, so this is safe to apply while
  stores are serving. **Not yet applied.**

If the tunnel is ever down: `systemctl start cloudflared`, confirm with `systemctl is-active
cloudflared` and `journalctl -u cloudflared -n 20` (look for `Registered tunnel connection`), then
re-run Create to resume the provision from `INGRESS`.

### 10.7 The fleet view: releases, suspend, remove

The deploy dashboard's hosted-store table (one row per registry row, refreshed every 10 s) is the
day-to-day control surface. It works through the *portal* token (last part of this section). §10.4
is still the reference for what a release guarantees; this is what the buttons do and what to do
when one goes wrong.

#### The four release actions, and which road each takes

| Button | What it runs | Road |
|---|---|---|
| **Deploy & restart all** | `deploy-store-backend.ps1`: build, upload, then the walk | script over SSH |
| **Deploy** (tagged "no restart") | `-NoRestart`: build and upload only | script over SSH |
| **Restart all** | `-RestartOnly`: no build, no upload, walk onto whatever jar is already on the box | script over SSH |
| per-store **Restart** | `POST /api/hosted-stores/<code>/restart` | API call through `admin-api.damansoft.com` |

The split is not arbitrary. `restart-all` is a synchronous walk with up to **120 s of health wait
per store** (40 polls x 3 s). Through the tunnel the request crosses Cloudflare's edge, which
**returns 524 after 100 s of origin silence**: a multi-store walk sent that way would report failure
while the walk carried on server-side (the same trap as §10.2). So the scripts `curl` the server's own
`localhost:8083` from *inside* the box over SSH, where there is no edge. A single-store restart waits
at most 75 s (25 polls x 3 s), under the edge's limit, so it can safely use the API; the dashboard's
proxy gives it 90 s.

All three script buttons need the portal token even when they upload nothing: the script's preflight
(`GET /api/hosted-stores`) runs in every mode, so a stale token fails before anything changes.
`-NoRestart` and `-RestartOnly` together are refused.

**Deploy without restart leaves a loaded gun.** The new jar is renamed into place at
`/root/daman-store.jar`, but every store keeps running the *old* jar from memory, and every unit has
`Restart=always`. Each store therefore loads the new jar at an unpredictable later moment (a crash,
a reboot, an in-app restore), one at a time, with no health-checked walk and no canary. Use it only
if you will press **Restart all** soon after, and then do.

**`.prev` is overwritten by every deploy, not only after a halt.** The `-NoRestart` warning says the
previous jar "is kept at `/root/daman-store.jar.prev` for a manual rollback". That is true for
exactly one deploy: step 4 runs `cp -p /root/daman-store.jar /root/daman-store.jar.prev` before every
rename. After two deploy-only runs in a row, `.prev` holds the *intermediate* jar that nothing ever
ran, while the stores are still running the one before it, so the §10.4 rollback would "restore" a
jar no store has ever been on. This is the same trap as a re-deploy after a halt, reached by a road
where nothing has failed yet. If you chain deploy-only runs, copy `.prev` aside first, or restart
between them.

#### Suspend and resume

**Suspend is a billing lever, not a restart.** It is `systemctl disable --now <unit>` **plus** the
registry status `SUSPENDED`. A plain stop is not enough: units are `enabled` with `Restart=always`,
so a stopped store comes back on the next reboot. Only an `ACTIVE` store can be suspended (409
otherwise); suspending a suspended store is a no-op.

Three independent guards stop a suspended store coming back, each covering a case the others do not:

1. the `disable`: no reboot and no `Restart=always` revives the unit;
2. the release walk skips every row that is not `ACTIVE` (it shows under `skipped`), and per-store
   **Restart** refuses a suspended store with 409 ("a restart would not hold");
3. `HostedStoreProvisioningService.prepare()` refuses a `SUSPENDED` row. This closed a real hole:
   a `SUSPENDED` row has no `failedStage`, so re-running **Create** against it resumed from
   `ALLOCATE`, re-ran the `UNIT` and `START` stages, and `START` is `enable --now`. Create would have
   quietly put a non-paying customer back online. Only **Resume** may do that now.

**Resume** is `enable --now`, then sets the row `ACTIVE`, then waits up to 75 s for `/api/health`. If
health does not confirm in time the row is **still `ACTIVE`** and the unit is left running; the call
answers **502 `UNHEALTHY`** and the list shows the live state. That is deliberate:
`SUSPENDED`-while-running is the one silent state, because the list would call it suspended and every
release would skip a store that is in fact serving. A cold boot can outlast 75 s, so a 502 usually
means "look again in a minute", not "roll back". Do not re-suspend to retry.

#### Remove: the one irreversible operation

Remove is the teardown for a **departed customer**. The API accepts only a `SUSPENDED` store (409
otherwise), so the backup is taken from a cleanly stopped database. The dashboard makes you type the
client code before it sends anything.

`POST /api/hosted-stores/<code>/remove` does six things, in this order:

1. `systemctl disable --now` the unit (a failure here is tolerated: on a re-run the unit may be gone already);
2. copy the database into the backup zip (below), **before anything is deleted**;
3. delete the unit file and `daemon-reload`;
4. drop the `<sub>-api` ingress rule from `/etc/cloudflared/config.yml` and restart cloudflared, only if the rule was there;
5. delete the data directory (`/root/stores/<code>`, or `/root/.daman/<code>` for a legacy store);
6. revoke the store's licence, then delete the registry row.

**Step 4 is not optional.** `HostedCapacity.nextFreePort()` reissues a freed port. A surviving
ingress rule would keep pointing the departed customer's `<sub>-api` hostname at that port, so the
next customer given it would be served under the old customer's name. (`forget()` drops the rule for
the same reason, §10.5.) The cloudflared restart briefly interrupts every hostname on the tunnel (§10.6).

Every refusal happens before anything is touched: the row is not `SUSPENDED`; its registered data
directory is not one of the two allowed locations; its API hostname is not `<subdomain>-api` for this
store; its data directory exists but holds no database at the expected path (that means the path was
derived wrongly, and deleting would leave no copy); or a provision for that client is running right
now. If a run dies partway, running Remove again finishes it: each step tolerates its target already
being gone.

**What it keeps: one backup, here.**

```
/root/removed-stores/<clientCode>-<yyyy-MM-dd>.zip
```

On the server: one zip, one entry named `daman_db.sqlite`, dated the day Remove ran. Nothing else is
kept (no logs, and none of the per-day zips from `<dataDir>/backups`). Two caveats: it sits on the same
disk as everything else, not off-box, and removing the same code twice on one day overwrites that
day's zip. Nothing in the admin code ever deletes it, so clear it out by hand once the retention you
promised the customer has passed.

**Restoring a removed store.** The zip is already in the format the app's own **Settings, Restore
from backup** upload wants (`POST /api/admin/database/restore` looks for an entry named
`daman_db.sqlite`), so it needs no repackaging.

1. Remove leaves the client record in the admin panel alone. Confirm it still exists.
2. **Create online client** for that client again. It gets a fresh unit, port and DNS, and a *new*
   licence (the old one was revoked). Subdomain and port may differ from before.
3. Fetch the zip: `scp root@162.55.51.189:/root/removed-stores/<code>-<date>.zip .`
4. Sign in to the recreated store as an admin and upload that zip under Settings, Restore from backup.
   The backend overwrites its database and exits, and `Restart=always` brings it back on the
   restored data.
5. Users and data live in that database, so the customer signs in with their old credentials.

Not yet exercised end to end against a real removed store: rehearse it on a throwaway client before
you need it.

#### Forget row is not Remove

| | Forget row (`DELETE /api/hosted-stores/<code>`, §10.5) | Remove (`POST .../remove`) |
|---|---|---|
| For | a mistyped or half-created store | a departed customer |
| Row status | `FAILED` / `PROVISIONING` (the API refuses `ACTIVE` and `SUSPENDED`) | `SUSPENDED` only |
| Touches | the registry row, plus the `<sub>-api` ingress rule | unit, data, ingress rule, licence, row |
| Backup | none (nothing to keep) | one zip, above |

They are on different rows in the table on purpose. After Forget, §10.5's leftover list is yours: the
unit, the data directory, both DNS records and the Pages custom domain. After Remove, the unit, data
and ingress rule are gone, but **both DNS records and the Pages custom domain for `<sub>` are still
yours to delete in Cloudflare**. The dashboard offers Forget only on `FAILED` rows, and the API also
refuses a `SUSPENDED` row (409 pointing at Remove), because deleting that row would leave a disabled
unit and the customer's data on disk with no backup and no row to remove it by.

A `FAILED` row shows **Retry provisioning**, which does not call any lifecycle route: it opens the
+ New store panel pre-filled with that row's client and subdomain, and pressing Create re-runs the
stage walk from `failedStage` (§10.5). The lifecycle `/resume` is only for `SUSPENDED` stores.

#### The two tokens

The dashboard's token strip holds two tokens that look alike and are not interchangeable:

- **Portal**: from a login at `admin.damansoft.com`. The fleet table, per-store actions, the three
  script release buttons and Create all use it.
- **Local**: from a login on the local admin portal (`:8083`). Used by Build Generic, versions and the
  changelog library. The remote backend does not know it.

Both are in-memory sessions that **die whenever their own backend restarts**, including on the Admin
Backend deploy this same dashboard runs, which logs you out of the portal. The strip shows each
token's state, and **only a 401 marks one expired**: a 5xx, a timeout or an unreachable backend says
nothing about the token and leaves it as it was. So "expired" means paste a fresh one; anything else
is a different problem.

---

## The fleet page and the local build agent (2026-10-31)

The deploy dashboard used to be one locally-bound Node app doing two unrelated jobs. It is now
split by what the work actually needs:

| | Where | Needs your machine? |
|---|---|---|
| Fleet, store lifecycle, create store, reset demo | `https://admin.damansoft.com/fleet` | No |
| Build and deploy (admin backend/frontend, store jar, generic release) | the local agent | **Yes** |

Both are **the same page**. It is served by the portal as static assets copied from
`deploy-dashboard/public` and `deploy-dashboard/lib` at build time, and by the agent at
`http://localhost:5500` as before. `api-base-core.js` decides which it is from `location.origin`
and routes accordingly: agent mode keeps every path, portal mode rewrites the `/api/remote/*`
proxy paths to `admin-api` directly.

### Why there is no token to paste any more

In the portal the fleet uses the session you logged in with — the page is the same origin as the
Angular app, so it reads `localStorage['admin-auth-token']` directly. **If you rename
`AuthService.storageKey`, rename it in `api-base-core.js` too**; nothing enforces that pairing.

The **local** token field stays. It authorises the local admin backend on `:8083`, a different
process with its own sessions, where the portal session is not valid. It appears only when the
agent is reachable, and only the installer-build and changelog cards need it.

### Starting the agent

`cd daman-admin/deploy-dashboard && npm start` — same as before. Without it, every card whose work
needs your machine greys out with *"Needs the local deploy agent"*, and the fleet is unaffected.

### When the build cards stay greyed even though the agent IS running

Two browser restrictions can block an `https://` page from reaching `http://localhost`, and both
look identical to "the agent is not running". That is deliberate — the remedy is the same — but
when debugging, these are the causes:

- **Private Network Access.** Chrome and Edge force the request into a preflight asking for
  permission to reach a local address, and may show a one-time prompt. The agent answers
  `Access-Control-Allow-Private-Network: true`; if you declined the prompt, reset the site's
  permissions and reload.
- **Mixed content.** Those browsers exempt `localhost` because it is a trustworthy origin, which
  is why this works at all. It is browser behaviour, not a standard guarantee.

**Fallback either way:** open `http://localhost:5500` directly. The agent still serves the full
page, builds included.

### The agent only answers the portal

It accepts requests from `https://admin.damansoft.com` and its own localhost origins, and nothing
else — **not** Cloudflare Pages preview URLs. An absent `Origin` is refused on any route that can
spawn a script, including `GET /api/deploy/<slot>/stream`, which is a GET that runs PowerShell.
Read-only routes still answer without one, so `curl` and scripts keep working.

That check is the whole reason it is safe for a web page to talk to a server on your machine:
without it, any site you happened to visit could POST a deploy to `localhost:5500`.
