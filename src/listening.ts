import {
  ApiError,
  api,
  defaults,
  load,
  playbackScope,
  randomID,
  type Track,
} from "./model";
import type { Playback } from "./player";

export type Origin =
  | "home"
  | "album"
  | "artist"
  | "playlist"
  | "smartPlaylist"
  | "search"
  | "favorites"
  | "report"
  | "library"
  | "recent"
  | "folder"
  | "genre"
  | "queue"
  | "unknown";
export type Trigger = "manual" | "next" | "previous" | "auto" | "repeat";
export type EndReason =
  | "completed"
  | "skipped"
  | "selected"
  | "stopped"
  | "timer"
  | "error"
  | "unknown";

type Session = {
  track: Pick<Track, "id" | "duration">;
  server: string;
  revision: number;
  session: string;
  runId: string;
  trigger: Trigger;
  origin: Origin;
  repeat: Playback["repeat"];
  shuffle: boolean;
  startedAt?: number;
  qualifiedAt?: number;
  seconds: number;
  seeked: boolean;
  lastSent?: number;
  counted: boolean;
};

const threshold = 30;
const storageKey = "harmonia.listening";
const retryDelays = [5000, 15000, 60000];

function temporary(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "TimeoutError") ||
    (error instanceof ApiError &&
      (error.status === 408 || error.status === 429 || error.status >= 500))
  );
}

// In-memory only. Pending reports must never follow a server or account change.
function connection() {
  const { api, token } = load("preferences", defaults);
  return JSON.stringify([api, token]);
}

export class Listening {
  private current?: Session;
  private suspended?: Session;
  private legacyServer?: string;
  private pending = new Map<string, () => Promise<boolean>>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private retrying = false;

  matchesConnection() {
    return !this.current || this.current.server === connection();
  }

  persist(state: Playback) {
    const s = this.current ?? this.suspended;
    const track = state.queue[state.index];
    try {
      const scope = playbackScope();
      if (
        !scope ||
        !s?.startedAt ||
        !s.seconds ||
        track?.id !== s.track.id ||
        s.server !== connection()
      ) {
        sessionStorage.removeItem(storageKey);
        return;
      }
      const {
        server: _server,
        revision: _revision,
        lastSent: _lastSent,
        ...pass
      } = s;
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          scope,
          index: state.index,
          position: state.position,
          revision: track.revision,
          pass,
        }),
      );
    } catch {
      // Storage may be unavailable in private browsing.
    }
  }

  restore(state: Playback) {
    try {
      const text = sessionStorage.getItem(storageKey);
      const track = state.queue[state.index];
      if (!text || !track) return;
      const saved = JSON.parse(text);
      const s = saved.pass;
      // New tabs may inherit a copy of the opener's session storage.
      const navigation = performance.getEntriesByType?.("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      if (
        (navigation && navigation.type !== "reload") ||
        !saved.scope ||
        saved.scope !== playbackScope() ||
        saved.index !== state.index ||
        saved.position !== state.position ||
        saved.revision !== track.revision ||
        s?.track?.id !== track.id ||
        !/^[a-f0-9]{32}$/.test(s.session) ||
        !/^[a-f0-9]{32}$/.test(s.runId) ||
        !Number.isFinite(s.seconds) ||
        s.seconds <= 0 ||
        !Number.isSafeInteger(s.startedAt)
      )
        return;
      this.suspended = {
        ...s,
        server: connection(),
        revision: 0,
        lastSent: undefined,
      };
    } catch {
      // A stale or corrupt snapshot must never prevent playback.
    }
  }

  begin(state: Playback, trigger: Trigger, runId?: string) {
    this.suspended = undefined;
    const { queue, index, position, shuffle, repeat, origin } = state;
    const { id, duration } = queue[index];
    const session = randomID();
    this.current = {
      track: { id, duration },
      server: connection(),
      revision: 0,
      session,
      runId: runId ?? session,
      trigger,
      origin,
      shuffle,
      repeat,
      seconds: 0,
      seeked: position > 0,
      counted: false,
    };
  }

  resume(state: Playback) {
    if (
      this.suspended?.track.id === state.queue[state.index].id &&
      this.suspended.server === connection()
    ) {
      this.current = this.suspended;
      this.current.lastSent = undefined;
      this.suspended = undefined;
    }
    if (!this.current) this.begin(state, "manual");
  }

  started(state: Playback) {
    const s = this.current;
    if (!s || s.startedAt !== undefined) return;
    s.startedAt = Date.now();
    s.shuffle = state.shuffle;
    s.repeat = state.repeat;
  }

  seek() {
    const s = this.current ?? this.suspended;
    if (s) s.seeked = true;
  }

  advance(seconds: number) {
    if (this.current && seconds > 0 && Number.isFinite(seconds))
      this.current.seconds += seconds;
  }

  finish(reason: EndReason, naturalEnd?: number) {
    const s = this.current;
    this.suspended = undefined;
    if (!s) return;
    // A natural finish includes any audio after the last progress callback.
    if (!s.seeked && naturalEnd !== undefined && Number.isFinite(naturalEnd))
      s.seconds = Math.max(s.seconds, naturalEnd);
    this.report(true, reason);
    if ((reason === "timer" || reason === "error") && s.seconds > 0)
      this.suspended = s;
    this.current = undefined;
    return s.runId;
  }

  report(force = false, endReason?: EndReason) {
    const s = this.current;
    if (!s?.startedAt || s.seconds <= 0) return;
    const { track, session, seconds, seeked } = s;
    const completed = endReason === "completed";
    const qualified =
      seconds >= threshold ||
      (completed &&
        !seeked &&
        track.duration > 0 &&
        track.duration < threshold &&
        seconds >= track.duration - 0.25);
    const justQualified = qualified && !s.qualifiedAt;
    if (
      !force &&
      !justQualified &&
      s.lastSent !== undefined &&
      seconds - s.lastSent < 60
    )
      return;
    s.lastSent = seconds;
    const now = Date.now();
    if (justQualified) s.qualifiedAt = now;
    const legacy = { session, seconds, completed, seeked };
    const body = {
      ...legacy,
      client: "web",
      runId: s.runId,
      trigger: s.trigger,
      origin: s.origin,
      repeat: s.repeat,
      shuffle: s.shuffle,
      startedAt: s.startedAt,
      qualifiedAt: s.qualifiedAt,
      endedAt: endReason ? now : undefined,
      endReason,
    };
    const revision = ++s.revision;
    this.pending.delete(session);
    const send = async () => {
      if (s.server !== connection() || s.revision !== revision) return true;
      try {
        const result = await this.post(
          `/tracks/${track.id}/played`,
          body,
          qualified && !s.counted ? legacy : undefined,
          AbortSignal.timeout?.(15000),
        );
        if (
          qualified &&
          !s.counted &&
          (result?.counted ?? result?.ok) &&
          s.server === connection()
        ) {
          s.counted = true;
          window.dispatchEvent(new Event("harmonia:library"));
        }
        if (result && !this.retrying && s.server === connection())
          void this.retry();
        return true;
      } catch (error) {
        // Keep only the newest cumulative snapshot while offline.
        if (
          s.revision !== revision ||
          s.server !== connection() ||
          !temporary(error)
        )
          return true;
        this.pending.set(session, send);
        const oldest = this.pending.keys().next().value;
        if (oldest && this.pending.size > 50) this.pending.delete(oldest);
        this.scheduleRetry();
        return false;
      }
    };
    void send();
  }

  private scheduleRetry() {
    if (
      this.retryTimer !== undefined ||
      this.retrying ||
      !this.pending.size ||
      this.retries >= retryDelays.length
    )
      return;
    this.retryTimer = setTimeout(
      () => void this.retry(false),
      retryDelays[this.retries],
    );
  }

  // Only one retry in flight. Stop at the first transient failure so a server
  // coming back up never receives the entire backlog at once.
  async retry(reconnected = true) {
    if (this.retrying) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (reconnected) this.retries = 0;
    this.retrying = true;
    try {
      for (const [session, send] of Array.from(this.pending)) {
        if (send !== this.pending.get(session)) continue;
        this.pending.delete(session);
        if (!(await send())) {
          this.retries++;
          break;
        }
      }
    } finally {
      this.retrying = false;
      if (!this.pending.size) this.retries = 0;
      this.scheduleRetry();
    }
  }

  // Older servers reject unknown JSON fields before applying a command.
  // Probe once per server and only send qualified plays to those versions.
  async post(
    path: string,
    body: object,
    legacy?: object,
    signal?: AbortSignal,
  ) {
    const server = connection();
    const send = (payload: object) =>
      api<{ ok: boolean; counted?: boolean }>(
        path,
        "POST",
        payload,
        signal,
        path !== "/remote",
      );
    if (this.legacyServer !== server) {
      try {
        return await send(body);
      } catch (error) {
        if (
          !(
            error instanceof ApiError &&
            error.status === 400 &&
            error.message.startsWith("json: unknown field ")
          )
        )
          throw error;
        this.legacyServer = server;
      }
    }
    if (legacy && server === connection()) return send(legacy);
  }
}
