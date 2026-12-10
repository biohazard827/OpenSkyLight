# OpenSkyLight

An open-source, fully standalone family calendar display — a [Skylight Calendar](https://myskylight.com) alternative with no subscription, no cloud account, and no Home Assistant. One Electron app owns the whole touchscreen: calendar, family member color coding, Google sync, weather, chores, rewards, lists, meals, news, live cameras, and a photo screensaver.

## What it looks like

The customizable home screen — a big clock and a 3-day weather glance in the
header, with drag-and-drop tiles for today's events, the week ahead, meals,
chores progress, and star balances:

![Home screen](docs/screenshots/home.png)

At sunset it switches itself to a warm dark palette (here with a live news tile
swapped in):

![Home screen in dark mode](docs/screenshots/home-dark.png)

| Week view with the meal strip | Touch-first event editor |
| --- | --- |
| ![Week view](docs/screenshots/week.png) | ![Event editor](docs/screenshots/editor.png) |

| Month view | Chore board with star rewards | Family lists |
| --- | --- | --- |
| ![Month view](docs/screenshots/month.png) | ![Chores](docs/screenshots/chores.png) | ![Lists](docs/screenshots/lists.png) |

The phone companion app (pair by QR, served by the display itself — no cloud):

| Lists on your phone | Chores on your phone |
| --- | --- |
| ![Companion lists](docs/screenshots/companion-lists.png) | ![Companion chores](docs/screenshots/companion-chores.png) |

Every screenshot is generated from a clean install by `node scripts/shot-readme.mjs`,
which seeds demo data through the app's real IPC layer — so they stay honest.

## Status

**All planned milestones (M0 – M6) complete**, plus auto-update and a customizable home screen:

- **Customizable Home screen** (the default view): a 12×6 tile dashboard you
  arrange yourself — drag, resize, add, and remove tiles in a PIN-gated edit
  mode with snap-to-grid ghosts. Eleven tile types: today's events, this-week
  agenda, weather, chores progress, star balances, any list, today's meals,
  clock, cycling photos, news headlines, live cameras, BirdNET-Go bird
  detections (clock and weather
  tiles are off by default — the header already shows both). Tapping a tile
  jumps to its tab.
- **Bird detections (BirdNET-Go)**: point a tile at your
  [BirdNET-Go](https://github.com/tphakala/birdnet-go) instance on the LAN and
  see the latest birds it heard — species, confidence, and a photo — refreshing
  every ~20 seconds. Photos are proxied through the kiosk so the sandbox stays
  intact; paste the dashboard URL and the app trims it to the right address.
- **IP camera tiles (RTSP)**: add any camera's rtsp:// URL and watch it live on
  the home screen (~1s latency). The bundled ffmpeg remuxes the camera's H.264
  stream without transcoding (near-zero CPU) to a token-guarded localhost
  WebSocket; camera URLs (which contain credentials) are encrypted with the OS
  keystore (DPAPI on Windows, the system keyring on Linux) and never leave the
  main process. Cameras must provide an H.264 stream (set the
  camera substream to H.264 if tiles show "unavailable").

- Week / Day / Month / Agenda (List) views, touch-first with ≥48px targets
- Family member profiles with per-person colors and filter chips
- Local calendars with full event create/edit/delete from the screen
- Recurring events (daily/weekly/monthly/yearly, weekday picker, end date) with
  Google-style **this / this-and-following / all** edit and delete scopes
- **Two-way Google Calendar sync**: loopback OAuth with PKCE (your own free
  Google Cloud credentials), incremental pull with sync tokens (60s polling),
  push of local edits with If-Match etags and last-writer-wins conflict
  resolution, person assignments round-tripped via extended properties
- **ICS feed subscriptions** (read-only, conditional GET, 30-minute refresh). Link a feed to a family member in Settings → Calendars to colour its events by that person; an event that appears in several linked feeds is shown once with everyone's colours
- **Weather header** via Open-Meteo (no API key): current conditions plus the
  next two days right in the header (on wide displays), tap for the full 5-day
  forecast; city search and °F/°C in settings
- **Parental PIN lock** (scrypt-hashed, enforced in the main process): settings,
  calendar/people management, and sync configuration sit behind a 4–8 digit PIN
- **Chores & routines**: per-child daily/weekly/one-time chores grouped into
  morning/evening routines on a per-person chore board with big tap-to-check
  circles; parents manage definitions behind the PIN
- **Star rewards**: completed chores earn stars (append-only ledger, balance is
  always the sum); kids redeem rewards from the board, parents approve pending
  redemptions in settings
- **Custom lists** (groceries, to-dos, anything): color-coded cards with
  tap-to-check items, clear-done, shared by the whole family
- **Phone companion app**: scan a QR code to pair, then edit lists, meals, and
  chores from any phone on your Wi-Fi — served by the display itself, no cloud
  (see "Companion app" below)
- **Meal planning**: breakfast/lunch/dinner/snack per day, edited from a tap on
  the meal strip in the Week and Day views
- **Photo screensaver**: point it at a folder of family photos; after the
  configured idle time it crossfades through them with a clock overlay (photos
  are served through a sandbox-safe custom protocol, never direct file access)
- **Sleep schedule**: the screen goes dark on a nightly window (overnight
  ranges supported), the display power-save blocker is released so the OS can
  power the panel down, and a tap wakes it for five minutes
- Launch-on-startup toggle, single-instance lock, crash auto-relaunch
- Built-in on-screen keyboard (no reliance on the Windows touch keyboard)
- Warm "paper planner" visual design (Fraunces + Nunito, linen + ember palette)
- **Dark mode that follows the sun**: by default the display switches to a warm
  dark palette at sunset and back at sunrise — sun times computed locally from
  your weather location (no network), falling back to 7pm–7am without one.
  Settings → General → Appearance also offers always-Light / always-Dark.

### Companion app (phones)

Phones on your home Wi-Fi can edit **lists, meals, and chores** (and see a
read-only week agenda) without walking to the display:

1. On the display: Settings → General → **Companion app** → enable
2. Tap **Pair a phone** and scan the QR code with the phone's camera
3. On the phone, use the browser's **Add to Home Screen** — it installs like an
   app with its own icon

How it works and what to know:

- The display itself serves the app on your network (default port 8420) — no
  cloud, no accounts; everything stays in your house. Each QR scan pairs one
  device; **Unpair all devices** in settings revokes every phone at once.
- Pairing lives behind the parental PIN, and a paired phone gets parent-level
  editing of lists/meals/chores only — it can never reach settings, sync
  credentials, or cameras.
- If a phone can't connect, allow OpenSkyLight through **Windows Firewall**
  (Private networks) on the kiosk machine, or on Linux run
  `sudo ufw allow 8420/tcp`.
- Away-from-home access: run [Tailscale](https://tailscale.com) on the kiosk
  and your phone and it works from anywhere, unchanged. (Traffic on your LAN is
  plain HTTP — fine for a home network, which is the threat model here.)

### Connecting Google Calendar

1. Create a free Google Cloud project, enable the **Google Calendar API**
2. Configure an OAuth consent screen (External, add yourself as a test user)
3. Create an OAuth client of type **Desktop app**
4. In the app: Settings → Calendars → paste the client ID + secret → Save & connect
5. Sign in via the browser window that opens, then choose which calendars to sync

### Photos and screensaver

Settings → General → **Photos** feeds both the Photo tile and the screensaver. Add as many sources as you like (several folders and several links per service); photos from all of them are combined into one pool and **shuffled** (toggle off to keep source order). A source that fails shows its own error and doesn't affect the others. Source types:

- **Folder** – any folder on the device (a mounted network share works too).
- **OneDrive** – paste a personal OneDrive folder link shared with "Anyone with the link" (both the older and the newer `1drv.ms/f/c/…` links work).
- **Google Drive** – paste a folder link shared with "Anyone with the link". No API key is needed.

Shared folders are read-only and re-checked every 30 minutes. By default photos are **streamed** over the internet and nothing is stored on the device; the app keeps a small in-memory cache of recent photos and keeps cycling them if the connection drops. Turn on **Keep copies on this device** to download them for fully offline use (refused with a message if the copies would take more than half of the free disk space).

**Photo quality** – *Fit to screen* (default) sizes each photo to the display's pixel resolution, so a 4000 px phone photo is not held at full size; *Original* keeps full-size files. HEIC photos in Google Drive are converted automatically (OneDrive HEIC photos are skipped).

The screensaver starts after the idle time you set; set it to **0** to never start it (the Photo tile still works).
### Cameras

Settings → **Cameras** adds cameras, then add a *Camera* tile on the home screen to view one.

- **TP-Link Kasa** (KC4xx/EC7x and similar without RTSP): enter the camera's IP and the email and password of the Kasa account it is registered to. The app reads the camera's local HTTPS stream (port 19443); the camera must be reachable on the network (use a VPN for remote sites). Credentials are stored encrypted and only sent to the camera.
- **RTSP**: any H.264 `rtsp://user:pass@host/stream` URL.

Video is passed through without transcoding; audio is not played.

### Text & UI size

Settings → General → **Text & UI size** scales the whole interface (Small, Medium, Large) — handy on high-resolution or distant displays. It applies instantly and is remembered.

### Meals from calendar feeds

Any ICS feed (Cozi, Apple, Outlook, …) can fill the Meals section. Start an
event's title with a meal tag and the text after it becomes that day's meal:

| Event title | Result |
|---|---|
| `BREAKFAST: Oatmeal` | Breakfast slot |
| `LUNCH: Soup and sandwiches` | Lunch slot |
| `DINNER: Tacos` | Dinner slot |
| `SNACK: Apples` | Snack slot |

Tags are case-insensitive and the event's time of day doesn't matter. Tagged
events don't appear on the calendar. If several feeds contain the same meal it
is imported once, a meal you typed in by hand is never overwritten, and a meal
that is removed from its feed is removed on the next sync. Recurring events
are left as regular calendar events.

### Ideas for later

Recipe storage, drag-to-reorder lists, portrait-layout pass, hard panel
power-off via the Win32 API, AI imports (Magic Import-style), companion
mobile/web access.

## Releases and auto-update

Installed apps check GitHub Releases every 6 hours (and shortly after boot).
Updates download in the background, show a "Restart now" pill on the display,
and install themselves silently at 03:30 if nobody taps it.

To ship a release:

```bash
npm version patch        # or minor/major — bumps package.json and creates the tag
git push --follow-tags
```

The `Release` GitHub Action builds the installer on a Windows runner, runs the
test suite, and publishes the release; every kiosk picks it up automatically.

## Kiosk setup (Windows)

1. `npm run dist`, then run the installer from `dist/` on the kiosk machine
2. In the app: Settings → General → enable **Launch on startup**
3. Windows Settings: set power options so the OS never sleeps (the app manages
   display dimming through its own sleep schedule), enable auto-login
4. The installed app runs fullscreen kiosk by default; launch with
   `OpenSkyLight.exe --windowed` if you ever need a window

## Kiosk setup (Linux)

Tested on Linux Mint 22 (Ubuntu 24.04 base) on an X11 session.

1. `npm run dist -- --publish never`, then on the kiosk:
   `sudo apt install ./dist/openskylight_<version>_amd64.deb`
2. In the app: Settings → General → enable **Launch on startup** (writes
   `~/.config/autostart/openskylight.desktop`)
3. In the desktop settings: enable auto-login, and turn off the desktop's own
   screensaver, screen lock, and suspend (including on lid close)
4. Panel power-off during the sleep schedule uses `xset dpms` (package
   `x11-xserver-utils`, usually preinstalled). On Wayland, or without `xset`,
   the app falls back to a black screen
5. Optional: `sudo apt install fonts-noto-color-emoji` for emoji, and
   `sudo ufw allow 8420/tcp` if the firewall is on (for the companion app)
6. Without a system keyring (gnome-keyring or KWallet), Google sign-ins and
   camera URLs are stored unencrypted in `~/.config/openskylight`; Settings
   shows a warning when that is the case
7. The installed app runs fullscreen kiosk by default; launch with
   `openskylight --windowed` if you ever need a window

## Kiosk setup (Raspberry Pi)

Tested on a Raspberry Pi 5 (64-bit Raspberry Pi OS, Debian 13, aarch64) with
Node 20.

1. Build on the Pi itself (no prebuilt arm64 release is published).
   electron-builder's bundled `fpm` is x86-only and fails on ARM with
   `Exec format error`, so use the system one:
   ```bash
   sudo apt install ruby ruby-dev build-essential rpm libarchive-tools
   sudo gem install fpm --no-document
   npm install
   USE_SYSTEM_FPM=true npm run dist -- --publish never
   sudo apt install ./dist/openskylight_*_arm64.deb
   ```
   Run these from the project folder. The `./` matters: without it `apt`
   looks for a repository package and reports "Unable to locate package".
   The build targets the host architecture, so it produces an `arm64` package
   on a Pi and an `amd64` one on an x86 machine.
2. Enable desktop auto-login (`sudo raspi-config` → System Options → Boot /
   Auto Login → Desktop Autologin), then in the app: Settings → General →
   enable **Launch on startup** (writes `~/.config/autostart/openskylight.desktop`)
3. Turn off screen blanking (`raspi-config` → Display Options → Screen
   Blanking) and any screensaver or screen lock, so the OS doesn't fight the
   app's sleep schedule
4. Panel power-off during the sleep schedule uses `xset dpms`, which only
   works on X11. Raspberry Pi OS runs Wayland (labwc) by default, where the
   app falls back to a black screen. For real panel sleep, switch to X11 in
   `raspi-config` → Advanced Options → Wayland, and make sure
   `x11-xserver-utils` is installed
5. Optional: `sudo apt install fonts-noto-color-emoji` for emoji. For the
   companion app, ufw isn't installed by default on Raspberry Pi OS and is
   inactive after install, so the port is already open unless you enable it:
   `sudo apt install ufw && sudo ufw allow 8420/tcp && sudo ufw enable`
   (allow SSH first with `sudo ufw allow ssh` if you connect remotely)
6. Without a system keyring (gnome-keyring or KWallet), Google sign-ins and
   camera URLs are stored unencrypted in `~/.config/openskylight`; Settings
   shows a warning when that is the case
7. The installed app runs fullscreen kiosk by default; launch with
   `openskylight --windowed` if you ever need a window

## Development

```bash
npm install        # also rebuilds better-sqlite3 for Electron
npm run dev        # windowed dev mode with hot reload
npm run dev -- --kiosk   # fullscreen kiosk in dev
npm run dev:companion    # companion web app with hot reload (proxies /api to a running kiosk)
npm test           # unit tests (run inside Electron's Node for the native module)
npm run typecheck
node scripts/e2e-smoke.mjs   # launches the built app and creates an event end-to-end
npm run dist       # NSIS installer + portable exe (Windows), .deb (Linux)
```

Production builds run fullscreen kiosk by default; pass `--windowed` to opt out.
Data lives in SQLite at `%APPDATA%/openskylight/openskylight.db` on Windows and
`~/.config/openskylight/openskylight.db` on Linux.

## Architecture

- **Electron + React 19 + TypeScript**, bundled with electron-vite
- **SQLite (better-sqlite3 + Drizzle)** in the main process is the single source of truth
- Renderer is fully sandboxed; all access goes through a **typed IPC contract**
  (`src/shared/ipc/contract.ts`) with zod validation at the main-process boundary
- Recurrence is stored as RRULE masters + exception rows and expanded at query
  time in `src/shared/recurrence/expand.ts` (rrule + Luxon, DST-safe, heavily unit-tested)
- State: TanStack Query over IPC + Zustand for view state
