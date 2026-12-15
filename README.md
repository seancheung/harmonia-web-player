# Harmonia Web Player

A responsive private music player using TypeScript, React 18, TanStack Router, Tailwind CSS 4, **react-motion**, Floating UI and Lucide. Biome handles formatting and linting; there is no ESLint or Prettier configuration.

This is a standalone repository. It has its own package manifest, lockfile, CI, Dockerfile and build output. Do not create a parent workspace or run it as a monorepo package.

Repository: [seancheung/harmonia-web-player](https://github.com/seancheung/harmonia-web-player). Server: [seancheung/harmonia-server](https://github.com/seancheung/harmonia-server).

## Development

Requirements: Node.js 22.12 or newer and a running Harmonia server.

```sh
npm ci
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` to `http://127.0.0.1:8090`. On first use, open **Settings**, add a server-side music folder and update the library.

To connect to another server, enter its URL and optional shared token in **Settings → Server connection**. Add the player's origin to the server's `HARMONIA_ORIGIN`. Use HTTPS for both services when deployed over HTTPS; browsers reject mixed-content audio requests.

## Build and checks

```sh
npm run check
npm test
npm run build
npm run preview
```

`npm run format` applies Biome fixes. Unit tests cover filter groups and numeric boundaries, exact folder matching, stable missing-last sorting, ReplayGain fallback/peak limiting, and lyric timestamps.

The lockfile pins installed versions. `.npmrc` enables legacy peer resolution because the requested `react-motion@0.5.2` package declares peer ranges predating React 18. Its `Motion` spring is used for dialogs; React's development build may report its legacy lifecycle warning. This is the requested package, not a substitution with Motion/Framer Motion.

## Deploy from GHCR

```sh
docker pull ghcr.io/seancheung/harmonia-web-player:latest
docker run -d --name harmonia-web-player --restart unless-stopped \
  --network harmonia -p 8080:80 \
  -e API_UPSTREAM=http://harmonia-server:8090 \
  ghcr.io/seancheung/harmonia-web-player:latest
```

Start a server named `harmonia-server` on the `harmonia` Docker network before starting the player. Nginx resolves the upstream hostname at startup and forwards `/api/` to `API_UPSTREAM`, which defaults to `http://harmonia-server:8090`. Set it to the server origin reachable from the container, with no path or trailing slash. For a server running on the Docker Desktop host, use `http://host.docker.internal:8090`.

Open `http://localhost:8080` and leave **Settings → Server connection → Server URL** empty to use the proxy. Enter the shared token there if the server requires one. An explicit server URL uses a direct browser connection. If a gateway serves the player over HTTPS, include the player's public HTTPS origin in the server's `HARMONIA_ORIGIN`.

### Image tags and updates

The workflow publishes `ghcr.io/seancheung/harmonia-web-player` for Linux amd64 and arm64 after checks pass. Pushes to `main` update both `:main` and `:latest`; a stable release tag such as `v1.2.3` produces `:1.2.3` and also updates `:latest`. Prerelease tags do not update `:latest`. Use an existing version tag or digest for a pinned deployment. Images are available only after a successful publishing workflow.

To update, pull the chosen image and recreate the container with the same port mapping. The static player container needs no data volume: preferences remain in the browser, and library data resides on the server.

Public GHCR packages require no login. For private packages, run `docker login ghcr.io -u YOUR_GITHUB_USERNAME` and authenticate with a personal access token (classic) with `read:packages` scope. The repository owner must configure package visibility for public pulls. See the [GHCR authentication documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

For a source build, run `docker build -t harmonia-web-player .` and use `harmonia-web-player` instead of the GHCR image in the run command.

## Deploy both services with Docker Compose

Create a separate deployment directory containing the following `compose.yaml`. No source checkout or local image build is required.

```yaml
name: harmonia

services:
  server:
    image: ghcr.io/seancheung/harmonia-server:latest
    restart: unless-stopped
    ports:
      - "8090:8090"
    environment:
      HARMONIA_ORIGIN: "${HARMONIA_ORIGIN:-http://${HARMONIA_HOST:-localhost}:8080}"
      HARMONIA_TOKEN: "${HARMONIA_TOKEN:-}"
    volumes:
      - data:/data
      - cache:/cache
      - type: bind
        source: ${MUSIC_PATH:?Set MUSIC_PATH in .env}
        target: /music
        read_only: true
        bind:
          create_host_path: false

  web-player:
    image: ghcr.io/seancheung/harmonia-web-player:latest
    restart: unless-stopped
    depends_on:
      server:
        condition: service_healthy
    environment:
      API_UPSTREAM: http://server:8090
    ports:
      - "8080:80"

volumes:
  data:
  cache:
```

Create a `.env` file beside it:

```dotenv
MUSIC_PATH=/absolute/path/to/music
HARMONIA_ORIGIN=http://localhost:8080
HARMONIA_TOKEN=
```

Use an existing absolute music directory. On Windows with Docker Desktop, use a path such as `MUSIC_PATH=D:/Music`. The server runs as UID/GID 10001 and needs read access to the mounted music. The named `data` volume holds persistent library metadata and playback settings; the separate `cache` volume holds artwork, transcoding and waveform caches.

Set `HARMONIA_ORIGIN` to the address where users open the player, such as `http://192.168.1.20:8080` on a LAN or the public HTTPS origin behind a gateway. If authentication is enabled, enter the shared token in the player.

Start both containers:

```sh
docker compose pull
docker compose up -d
docker compose ps
```

1. Open `http://localhost:8080` (or `http://192.168.1.20:8080` for the LAN example).
2. In **Settings → Server connection**, leave the server URL empty and save. Clear any previously saved URL to switch to the proxy.
3. Add `/music` as a source and run **Update library**.

Compose starts the player after the server image's built-in health check succeeds on `/api/health`. The browser uses port 8080 for both the player and its API requests. Nginx reaches the Compose service at `http://server:8090`. Publishing port 8090 on the host is optional if all clients connect through the player.

If the server container gets a new IP address after it is recreated, run `docker compose restart web-player` so Nginx resolves the new address.

To update both services:

```sh
docker compose pull
docker compose up -d
```

To stop them, run `docker compose down`. Keep the deployment directory and project name unchanged so the same data volume is reused. Do not add `--volumes` unless you intend to delete the stored library data. Existing deployments with a different data volume must explicitly reuse that volume; this example does not migrate it.

For Remote Play on Linux, use the [server's host-network Compose example](https://github.com/seancheung/harmonia-server#deploy-both-services-with-docker-compose). Host networking gives the server access to LAN multicast discovery and receiver traffic. The player connects to it through the Docker host gateway.

## Features

- Albums, artists, genres, tracks, favorites, recent plays and source-relative folder navigation.
- Listening reports with period comparisons, calendar history, rankings, discovery lists and year highlights.
- Grid/list preferences, stable sorting, per-view 25/50/100 pagination, and full-result playback snapshots.
- The Favorites view shows the newest favorites first by default and keeps your saved sort order. Tracks and smart playlists support **Date favorited** in either direction, with tracks outside Favorites always last. Track details show the date, and the column picker lets you display it in the track list.
- Recursive all/any filter groups, full-text metadata comparisons and exact source/folder conditions.
- Ordinary and smart playlists, atomic batch additions, missing entries, cleanup and cross-page position moves.
- A persistent player with queue editing, random/repeat modes, progress, volume, lyrics and sleep timers.
- Browser Web Audio ReplayGain with album fallback, preamp and peak protection. The **Remote Play settings** section saves separate ReplayGain preferences on the server for all clients.
- Server conversion-rule selection and cache/source administration.
- Remote Play with AirPlay 1 and AirPlay 2 device discovery, one active output and two-step PIN pairing for compatible AirPlay 2 receivers.
- English/Simplified Chinese resources, light/dark/system themes and custom colors.

All Chinese source text lives in `src/i18n.ts`. Comments, identifiers and documentation use English.

## Playback report

Open **Playback report** next to **Recently played**. The default covers the last 30 days, including today. Choose the last 7 days, this or last month, this year, a prior year, or custom dates up to 3,660 days. Dates use the browser’s time zone. Comparisons use the preceding period of the same length when enough earlier records exist. Year views highlight the first recorded track, most played artist and busiest day.

Select a day to see individual plays, including repeats, newest first. Longer ranges show monthly totals. Select a month to browse its calendar. The report also shows listening streaks, time of day, weekdays, genres, release decades, first plays and all-time library coverage. Collaborations and multi-genre tracks count once per credited artist or genre.

Track, artist and album rankings include up to 20 entries each. The server ranks them by independent listens. Consecutive automatic repeats in single-track mode form one listen, while each qualifying play still contributes to play counts and history. Manually selecting the same track starts another independent listen. The ranking shows independent listens and total plays. The growth chart compares independent listens, while single-day repeats use actual plays.

New discoveries are tracks first recorded this period and heard on at least two days. Other lists show tracks played on at least three days and still outside favorites, rediscoveries after at least 90 days, increases over the prior period and single-day repeats. Select a track in a ranking or unfinished album to start playback there. Use the heart to favorite a track or the track menu to play it next or add it to the queue.

The report uses recorded plays from all devices connected to the server. A play counts after 30 seconds of actual listening, or after playing a shorter track through without seeking. Clearing **Recently played** keeps reports, play counts and favorites. The report requires `GET /api/playback-report`.

## Playback details

Queue snapshots are separate from live smart-list results. Playing outside the queue replaces it; selecting within it preserves it. Missing entries remain identifiable but do not play. The default failure policy skips a failed track without trying alternate formats or repeatedly attempting it during the same queue run.

The queue panel uses TanStack Virtual with measured rows and scrolls to the current item when opened. Playback ticks do not rerender the memoized queue list. Queue snapshots are written only when their reference changes, separately from periodic progress updates; redundant lyrics and raw tags are excluded from stored snapshots. Existing combined snapshots are migrated on the next save. Storage failures do not interrupt playback. Remote polling retains the queue until its server version changes and prevents overlapping status requests.

Web Audio decodes the current track and preloads the next. Adjacent prepared tracks are scheduled on the same audio clock without trimming silence or crossfading. Files over 100 MiB use an HTML media stream instead; those transitions are not guaranteed sample-accurate. Unsupported browser formats must be handled by a selected server conversion rule; the player does not silently choose a different encoding. The server completes a conversion before serving the result, which can increase initial preparation time.

Only current/next playback buffers are held; there is no offline cache or service worker. Pause releases audio resources while retaining queue and position. Browser restoration starts paused. A still-playing remote output is synchronized from the server instead of overwritten by stale browser storage.

iPhone and iPad playback uses a reusable HTML audio element connected through the ReplayGain audio graph, including for smaller files. Pausing retains that element and its source for resuming. Where supported, the player requests an Audio Session of type `playback` and supplies Media Session metadata, artwork, position and transport handlers for system controls. This mobile path does not guarantee sample-accurate gapless transitions. Silent-switch behavior, lock-screen controls and background track advancement still require verification on the target iOS/Safari version.

The browser reports cumulative audio advancement to the configured server on first progress, at the play threshold, after each additional minute, on pause and at the end. Each track start or repeat gets a new session ID. Pause and resume share a session, and neither pauses nor seek distance add listening time. Reports include start and end times, the playback trigger, end reason, repeat and shuffle settings, and the queue source category. Search text and playlist names are excluded. For Remote Play, the server records listening sessions directly.

Refreshing the same tab preserves the current session when the connection, track, queue index, track revision and position still match. The tab stores session progress and a random connection marker in session storage, with no credentials. Switching servers or credentials in any tab stops local playback and detaches the previous queue.

The browser keeps the latest failed update for up to 50 sessions in memory. Network errors, timeouts and HTTP 408, 429 and 5xx responses trigger sequential retries with delays of 5, 15 and 60 seconds. Reconnecting or successfully reporting another play also resumes retries. A page closing sends a best-effort final update. Closing it while offline discards unsent reports.

Lyric timestamps follow seeking. The server provides sidecar and embedded lyrics.

Sleep deadlines use wall-clock time, so pausing does not extend them. Finish-current-track takes priority over repeat, and manually choosing another track cancels an end-of-track timer. Browser sleep timers require the page to remain running. The server manages Remote Play timers independently.

## Project layout

```text
src/
  App.tsx          Routes, library views, playlist operations
  components.tsx   Shared controls, Floating UI dialogs/menus, filter editor
  context.tsx      Library fetching, preferences, localization context
  i18n.ts          English and Simplified Chinese resources
  model.ts         API types, filters, sorting, ReplayGain, lyric parsing
  player.ts        Audio engine, queue, timers, persistence, remote control
  player-ui.tsx    Transport, queue, lyrics, devices and sleep controls
  settings.tsx     Sources, conversion rules, cache and preferences
  styles.css      Responsive theme and layout
```

Library screens request only their own server-filtered and paginated data. No full music-library snapshot is downloaded, even at startup.

## Deployment validation

GitHub Actions runs `npm ci`, Biome, unit tests, production build and a Docker build entirely from this repository. CI uploads `dist` as an artifact. Pushes to `main` and `v*` tags also publish multi-platform images to `ghcr.io/seancheung/harmonia-web-player`; pull requests only build and test. Publishing an image does not deploy a running site.

Browser FLAC playback and the source/scan/browse flow can be checked against the server's Docker image without personal music. Testing Remote Play with AirPlay 1 or AirPlay 2 receivers and testing PIN pairing still require physical hardware. The native sender supports one output. Session changes are not gapless. Unavailable devices are reported explicitly.


### Native multi-value tags

The server preserves repeated Vorbis Comment fields in native FLAC and Ogg Vorbis/Opus files, and null-separated ID3v2.4 text values in MP3 files. The API returns arrays in `tagValues` and uses semicolon-separated text fields for grouping and search. Artist, album artist and genre values are split first at native boundaries, then at semicolons and any extra characters configured in server settings. A slash inside a native value is preserved unless `/` is configured.

Library scans preserve track IDs, favorites and play counts when refreshing metadata. Music files are not modified. Other tag formats continue to use ffprobe metadata; encrypted ID3 text frames or malformed native metadata produce a scan error and retain the previous library entry. Native metadata reads are bounded to 64 MiB.

### Waveform seek bar

Enable **Use waveform seek bar** at the end of client appearance settings to replace the regular seek bar with an audio waveform. It is off by default and saved in the current browser. The player keeps the regular bar while loading or if waveform generation is unavailable. Seeking and Remote Play remain supported.

Playlist refreshes use `GET /api/playlists?type=all|normal|smart`. The playlist browser requests `all`. The add-to-playlist picker requests `normal` while displaying cached choices immediately.


## Page cache and bounded playback

Startup fetches `/api/config` and the visible page. Home uses `/api/home`; collection lists, details, search, favorites and history use `/api/browse`. Pages are filtered and sorted on the server before pagination. Playlist pickers use `/api/playlists?type=normal`, without music data or full playlist membership.

Page metadata is persisted per server, token and complete query, limited to 120 entries and approximately 20 MB. Cached content appears immediately, followed by silent ETag revalidation. Failed refreshes retain cached data. Visible clients check `/api/library/version` every 30 seconds and revalidate on returning to the foreground and after mutations. Audio is streamed, not cached for offline playback.

Play all resolves the selection through `/api/queue/query`, capped at **500 tracks by the server**, and fetches metadata for those IDs only for browser playback. Remote Play submits the IDs directly to the server. Selecting a track preserves list order and starts at its index. The queue contains the first 500 playable tracks, or the 500 ending at the selection when it is beyond that range. Manual additions can exceed 500 tracks.

Track, album and artist artwork comes directly from their API `artwork` fields. Content-addressed `/api/artwork/:revision` URLs share browser cache entries across every reference to the same image. Clients do not request cover metadata per item or derive image URLs from track/album IDs.

## Remote Play

Open **Output** and choose a receiver under **Remote Play**. The server currently supports AirPlay 1 and AirPlay 2. Each device shows its protocol.

Remote Play keeps its own persistent repeat and shuffle modes. Selecting a receiver loads those modes and returning to the browser restores the local modes. Set the failure policy under **Remote Play settings**. Stop is the default. Skip tries the next track after a source or decoding failure and stops after all candidates fail. Receiver and transport errors always stop playback. The server manages conversion rules.

Opening or refreshing the playback device picker reads the current receiver list from the server. The current server output is marked even while the browser is playing locally. Selecting that output joins its shared queue at the current position. Selecting a different receiver switches the server output and keeps its queue, stopped at the beginning. The browser pauses and saves its own queue only after it reads the remote state successfully. Returning to local playback restores the browser queue, position, modes and timer, paused, and leaves the receiver playing. A temporary disconnect keeps the remote output selected until the browser can synchronize again. You can switch back to local playback while offline.

Remote Play is enabled by default. Set `HARMONIA_ENABLE_REMOTE_PLAY=false` on the server to turn it off. The server switches `HARMONIA_REMOTE_PLAY_TRACE` and `HARMONIA_REMOTE_PLAY_ARTWORK` control diagnostic logging and sending artwork to the receiver.

`GET /api/capabilities` reports availability, supported protocols and the output limit in `remotePlay`, `remotePlayProtocols` and `remotePlayMaxOutputs`. The player includes the queue origin in each `start` command sent to `POST /api/remote`. Audio info requests use `output=remote` from the `audioParameters.output` field in `GET /api/remote`.
