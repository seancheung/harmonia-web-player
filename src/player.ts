import { errorMessage } from "./errors";
import {
  type EndReason,
  Listening,
  type Origin,
  type Trigger,
} from "./listening";
import {
  api,
  defaults,
  load,
  mediaURL,
  type Preferences,
  playbackScope,
  replayGain,
  save,
  type Track,
} from "./model";
import { type ShuffleHistory, ShufflePlayback } from "./shuffle-playback";
import {
  prefersMediaElement,
  SystemMedia,
  setPlaybackSession,
} from "./system-media";

export interface Playback {
  queue: Track[];
  origin: Origin;
  playedIds: string[];
  gainContext: "track" | "album";
  index: number;
  position: number;
  volume: number;
  volumeKnown?: boolean;
  shuffle: boolean;
  repeat: "off" | "all" | "single";
  playing: boolean;
  loading: boolean;
  error: string;
  mediaDiagnostics?: string;
  remote: boolean;
  audioParameters?: {
    ruleSet: string;
    gain: string;
    preamp: number;
    protect: boolean;
  };
  deadline: number;
  finish: boolean;
  waiting: boolean;
}
const initial: Playback = {
  queue: [],
  origin: "unknown",
  playedIds: [],
  gainContext: "track",
  index: 0,
  position: 0,
  volume: 0.75,
  shuffle: false,
  repeat: "off",
  playing: false,
  loading: false,
  error: "",
  remote: false,
  deadline: 0,
  finish: false,
  waiting: false,
};
interface RemoteStatus {
  configured: boolean;
  audioParameters?: Playback["audioParameters"];
  outputId?: string;
  player: {
    state?: string;
    item_progress_ms?: number;
    repeat?: Playback["repeat"];
    shuffle?: boolean;
    volume?: number | null;
  };
  queue?: Track[];
  queueVersion?: string;
  playedIds?: string[];
  gainContext?: Playback["gainContext"];
  index: number;
  deadline?: number;
  waiting?: boolean;
  finish?: boolean;
  error?: string;
}

function readPlayback(key: string, remote: boolean): Playback {
  const { scope, ...saved } = load<Partial<Playback> & { scope?: string }>(
    key,
    {},
  );
  if (scope && scope !== playbackScope()) return { ...initial };
  // Older versions stored whichever queue was visible in the local slot.
  if (!remote && saved.remote)
    return { ...initial, ...load("playback.localModes", {}) };
  return {
    ...initial,
    ...saved,
    remote,
    queue: load<Track[]>(`${key}.queue`, saved.queue ?? []),
    playing: false,
    loading: false,
    error: "",
  };
}

type RemoteCommand = {
  action: string;
  ids?: string[];
  index?: number;
  [key: string]: unknown;
};

// AudioBufferSource nodes schedule adjacent tracks on the same audio clock.
// Only the current and next decoded buffers are held in memory.
export class Player {
  private localState = readPlayback("playback", false);
  state: Playback = this.localState;
  private listeners = new Set<() => void>();
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private nextSource: AudioBufferSourceNode | null = null;
  private nextGain: GainNode | null = null;
  private currentBuffer: AudioBuffer | null = null;
  private nextBuffer: AudioBuffer | null = null;
  private nextIndex = -1;
  private audio: HTMLAudioElement | null = null;
  private audioNode: MediaElementAudioSourceNode | null = null;
  private mediaElement: HTMLAudioElement | null = null;
  private systemMedia: SystemMedia | null = null;
  private start = 0;
  private offset = 0;
  private generation = 0;
  private controller: AbortController | null = null;
  private preloadController: AbortController | null = null;
  private failed = new Set<string>();
  private shufflePlayback = new ShufflePlayback();
  private resetShuffle() {
    this.shufflePlayback = new ShufflePlayback();
    const track = this.state.queue[this.state.index];
    if (track) this.shufflePlayback.select(track.id);
    this.emit({ playedIds: this.shufflePlayback.playedIds });
  }
  private playableIDs() {
    return this.state.queue
      .filter((t) => !t.missing && !this.failed.has(t.id))
      .map((t) => t.id);
  }
  private advanceShuffle(index: number) {
    if (this.state.remote) return;
    if (this.state.shuffle) {
      this.shufflePlayback.advance(this.state.queue[index].id);
    } else {
      if (index === 0 && this.state.repeat === "all")
        this.shufflePlayback = new ShufflePlayback();
      this.shufflePlayback.select(this.state.queue[index].id);
    }
    this.emit({ playedIds: this.shufflePlayback.playedIds });
  }
  private listening = new Listening();
  private lastTick = performance.now();
  private lastSave = 0;
  private remoteTick = 0;
  private savedQueue: Track[] | null = null;
  private remoteVersion = "";
  private outputGeneration = 0;
  private choosingOutput = false;
  private commandRevision = 0;
  private commandPending = false;
  private commandTail: Promise<void> = Promise.resolve();
  private lastQueuedCommand: { action: string; superseded: boolean } | null =
    null;
  private submittedStart: RemoteCommand | null = null;
  private selectionLookup: AbortController | null = null;
  private lastRemoteError = "";
  private remoteSync: Promise<void> | null = null;
  constructor() {
    const history = load<ShuffleHistory | undefined>(
      "playback.shuffleHistory",
      undefined,
    );
    if (history && this.state.queue.length)
      this.shufflePlayback = new ShufflePlayback(history);
    else this.resetShuffle();
    this.localState = this.state;
    this.listening.restore(this.localState);
    const output = load<string | null | undefined>(
      "playback.remoteServer",
      undefined,
    );
    if (typeof output === "string" && output === this.prefs().api)
      this.state = readPlayback("playback.remote", true);
    else if (
      output === undefined &&
      load<Partial<Playback>>("playback", {}).remote
    )
      this.state = readPlayback("playback", true);
    if (typeof window === "undefined") return;
    this.systemMedia = new SystemMedia({
      play: () => {
        void this.play();
      },
      pause: () => this.pause(),
      stop: () => {
        if (!this.state.remote) this.finish("stopped");
        this.pause();
        this.seek(0);
      },
      nexttrack: () => this.next(),
      previoustrack: () => this.previous(),
      seek: (position) => this.seek(position),
      position: () => this.state.position,
    });
    setInterval(() => this.tick(), 200);
    window.addEventListener("offline", () => this.serverDisconnected());
    window.addEventListener("online", () => void this.listening.retry());
    window.addEventListener("storage", (event) => {
      if (event.key !== null && event.key !== "harmonia.preferences") return;
      try {
        const old = event.oldValue ? JSON.parse(event.oldValue) : defaults;
        const current = this.prefs();
        if (
          event.key !== null &&
          old.api === current.api &&
          old.token === current.token
        )
          return;
      } catch {
        /* Discard the old queue if the previous identity is unreadable. */
      }
      this.changingServer();
      window.dispatchEvent(new Event("harmonia:connection"));
    });
    window.addEventListener("pagehide", (event) => {
      if (!this.state.remote) {
        const position = this.sample();
        if (position !== undefined) this.emit({ position });
        this.listening.report(true, event.persisted ? undefined : "unknown");
        if (!event.persisted) {
          this.dispose();
          this.emit({ playing: false, loading: false });
        }
      }
      if (this.state.queue.length) this.persist();
    });
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.state;
  dismissError() {
    this.emit({ error: "", mediaDiagnostics: undefined });
  }
  private emit(patch: Partial<Playback> = {}) {
    this.state = { ...this.state, ...patch };
    this.systemMedia?.update(this.state);
    for (const fn of this.listeners) fn();
  }
  private prefs(): Preferences {
    return load("preferences", defaults);
  }
  private persist() {
    const { queue, ...progress } = this.state;
    const key = this.state.remote ? "playback.remote" : "playback";
    try {
      if (queue !== this.savedQueue) {
        // Lyrics are fetched separately; the library restores complete tags.
        save(
          `${key}.queue`,
          queue.map((track) => ({
            ...track,
            lyrics: "",
            tags: {},
          })),
        );
        this.savedQueue = queue;
      }
      if (!this.state.remote)
        save("playback.shuffleHistory", this.shufflePlayback.snapshot());
      save(key, {
        ...progress,
        scope: playbackScope(),
        playing: false,
        loading: false,
        error: "",
      });
      if (!this.state.remote) this.listening.persist(this.state);
    } catch {
      // Storage quota or privacy settings must not interrupt playback.
    }
  }
  private async setup() {
    setPlaybackSession();
    if (!this.context) {
      this.context = new AudioContext();
      this.gain = this.context.createGain();
      this.gain.connect(this.context.destination);
    }
    await this.context.resume();
    this.applyGain();
  }
  applyGain() {
    if (this.state.remote) return;
    const t = this.state.queue[this.state.index];
    const factor = t
      ? replayGain(t, this.prefs(), this.state.gainContext).factor
      : 1;
    if (this.gain) this.gain.gain.value = factor * this.state.volume;
    if (this.audio) this.audio.volume = 1;
    this.cancelNext();
    if (this.state.playing && this.currentBuffer) void this.preload();
  }
  private dispose(preserveMedia = false) {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
    this.cancelNext();
    if (this.source) {
      this.source.onended = null;
      try {
        this.source.stop();
      } catch {}
      this.source.disconnect();
      this.source = null;
    }
    if (this.audio) {
      this.audio.onpause = null;
      this.audio.onplaying = null;
      this.audio.ontimeupdate = null;
      this.audio.onseeked = null;
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.onloadedmetadata = null;
      this.audio.pause();
      if (!preserveMedia) {
        this.audio.removeAttribute("src");
        this.audio.load();
      }
      this.audio = null;
    }
    this.currentBuffer = null;
  }
  private cancelNext() {
    this.preloadController?.abort();
    this.preloadController = null;
    if (this.nextSource) {
      this.nextSource.onended = null;
      try {
        this.nextSource.stop();
      } catch {}
      this.nextSource.disconnect();
      this.nextSource = null;
    }
    this.nextGain?.disconnect();
    this.nextGain = null;
    this.nextBuffer = null;
    this.nextIndex = -1;
  }
  replace(
    tracks: Track[],
    index = 0,
    gainContext: "track" | "album" = "track",
    origin: Origin = "queue",
  ) {
    this.cancelLookup();
    const selected = tracks[index]?.id;
    const playable = tracks.filter((t) => !t.missing);
    const selectedIndex = Math.max(
      0,
      playable.findIndex((t) => t.id === selected),
    );
    const start = Math.max(0, selectedIndex - 499);
    const queue = playable.slice(start, start + 500);
    if (!queue.length) {
      this.emit({ error: "emptyPlaylist" });
      return;
    }
    const indexInQueue = selectedIndex - start;
    if (this.state.remote) {
      this.emit({ queue, index: indexInQueue, position: 0, gainContext });
      void this.startRemote(
        queue.map((t) => t.id),
        indexInQueue,
        gainContext,
        origin,
      );
      return;
    }
    this.finish("selected");
    this.failed.clear();
    this.cancelEndTimer();
    this.emit({
      queue,
      gainContext,
      origin,
      index: indexInQueue,
      position: 0,
    });
    this.resetShuffle();
    this.persist();
    void this.play("manual");
  }
  reconcile(tracks: Track[]) {
    const byID = new Map(tracks.map((t) => [t.id, t]));
    this.emit({
      queue: this.state.queue.map(
        (t) => byID.get(t.id) ?? { ...t, missing: true },
      ),
    });
    if (this.state.queue[this.state.index]?.missing)
      this.emit({ error: "missing" });
  }
  setFavorite(id: string, favorite: boolean) {
    this.emit({
      queue: this.state.queue.map((track) =>
        track.id === id ? { ...track, favorite } : track,
      ),
    });
    this.persist();
  }
  async play(trigger?: Trigger, runId?: string) {
    if (this.state.remote) {
      await this.remote({ action: "play" });
      return;
    }
    const t = this.state.queue[this.state.index];
    if (!t) return;
    if (t.duration > 0 && this.state.position >= t.duration - 0.01) {
      this.finish("selected");
      this.emit({ position: 0 });
      trigger = "manual";
    }
    const position = this.state.position;
    this.dispose(prefersMediaElement());
    const generation = this.generation;
    this.emit({ loading: true, error: "", mediaDiagnostics: undefined });
    if (trigger) this.listening.begin(this.state, trigger, runId);
    else this.listening.resume(this.state);
    try {
      if (t.missing) throw new Error("missing");
      const ready = this.setup();
      if (prefersMediaElement()) {
        await this.stream(t, position, generation, ready);
        return;
      }
      await ready;
      if (generation !== this.generation) return;
      this.controller = new AbortController();
      if (t.size > 100 * 1024 * 1024) {
        await this.stream(t, position, generation);
        return;
      }
      const res = await fetch(mediaURL(t), { signal: this.controller.signal });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "unsupported" }));
        throw new Error(body.error);
      }
      const bytes = await res.arrayBuffer();
      const context = this.context;
      const gain = this.gain;
      if (!context || !gain) return;
      const buffer = await context.decodeAudioData(bytes);
      if (generation !== this.generation) return;
      this.currentBuffer = buffer;
      this.offset = Math.min(position, Math.max(0, buffer.duration - 0.001));
      this.start = context.currentTime;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.onended = () => this.ended();
      this.source = source;
      source.start(0, this.offset);
      this.listening.started(this.state);
      this.lastTick = performance.now();
      this.emit({ playing: true, loading: false });
      void this.preload();
    } catch (e) {
      if (
        generation !== this.generation ||
        (e instanceof DOMException && e.name === "AbortError")
      )
        return;
      if (
        prefersMediaElement() &&
        e instanceof Error &&
        e.name === "NotSupportedError"
      ) {
        this.mediaFailure(t, e, this.audio?.error?.code);
      } else this.fail(e);
    }
  }
  private async stream(
    t: Track,
    position: number,
    generation: number,
    ready = Promise.resolve(),
  ) {
    if (!this.context || !this.gain) {
      await ready;
      return;
    }
    const audio = this.mediaElement ?? new Audio();
    this.mediaElement = audio;
    this.audio = audio;
    const url = mediaURL(t);
    audio.crossOrigin =
      new URL(url, window.location.href).origin === window.location.origin
        ? null
        : "anonymous";
    audio.preload = "auto";
    if (!this.audioNode) {
      this.audioNode = this.context.createMediaElementSource(audio);
      this.audioNode.connect(this.gain);
    }
    const sameSource = audio.getAttribute("src") === url;
    audio.onloadedmetadata = () => {
      if (generation === this.generation && position > 0)
        audio.currentTime = position;
    };
    if (sameSource && audio.readyState >= 1) audio.currentTime = position;
    audio.onpause = () => {
      if (generation !== this.generation || audio.ended || this.state.loading)
        return;
      this.checkpoint();
      this.emit({ playing: false, position: audio.currentTime });
      this.persist();
    };
    audio.onplaying = () => {
      if (generation !== this.generation) return;
      this.listening.started(this.state);
      this.lastTick = performance.now();
      this.emit({ playing: true, loading: false });
    };
    audio.ontimeupdate = () => {
      if (generation === this.generation) this.tick();
    };
    audio.onseeked = () => {
      if (generation !== this.generation) return;
      // User seeks are marked in seek(); resuming the same session also fires this event.
      this.lastTick = performance.now();
      this.emit({ position: audio.currentTime });
    };
    audio.onended = () => this.ended();
    audio.onerror = () => {
      if (generation !== this.generation) return;
      // Source and network errors can affect the entire queue, not one track.
      const code = audio.error?.code;
      this.mediaFailure(
        t,
        new Error(code === 2 ? "mediaNetworkError" : "mediaSourceError"),
        code,
      );
    };
    if (!sameSource || audio.error) {
      audio.src = url;
      audio.load();
    }
    // Start within the user gesture, without waiting for AudioContext.resume().
    await Promise.all([ready, audio.play()]);
    if (generation !== this.generation) return;
    this.listening.started(this.state);
    this.lastTick = performance.now();
    this.emit({ playing: true, loading: false });
  }
  private mediaFailure(track: Track, error: Error, code?: number) {
    this.fail(error, true);
    const generation = this.generation;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const label = `MediaError ${code ?? "unknown"} / ${error.name}`;
    this.emit({ mediaDiagnostics: label });
    void fetch(mediaURL(track), {
      headers: { Range: "bytes=0-1" },
      signal: controller.signal,
    })
      .then(async (response) => {
        const details = [
          label,
          `HTTP ${response.status}`,
          response.headers.get("Content-Type") || "Content-Type missing",
          response.headers.get("Content-Range") || "Content-Range missing",
        ];
        await response.body?.cancel();
        if (generation === this.generation)
          this.emit({ mediaDiagnostics: details.join(" · ") });
      })
      .catch(() => {
        if (generation === this.generation)
          this.emit({ mediaDiagnostics: "mediaDiagnosticNetwork" });
      })
      .finally(() => clearTimeout(timeout));
  }
  private candidate(manual = false): number {
    const { queue, index, repeat, shuffle } = this.state;
    if (!queue.length) return -1;
    if (!manual && repeat === "single" && !this.failed.has(queue[index].id))
      return index;
    if (shuffle) {
      const id = this.shufflePlayback.peek(
        this.playableIDs(),
        repeat === "all",
      );
      return id === undefined ? -1 : queue.findIndex((t) => t.id === id);
    }
    for (let i = index + 1; i < queue.length; i++)
      if (!queue[i].missing && !this.failed.has(queue[i].id)) return i;
    if (repeat === "all")
      for (let i = 0; i <= index; i++)
        if (!queue[i].missing && !this.failed.has(queue[i].id)) return i;
    return -1;
  }
  private async preload(keepMatching = false) {
    const next = this.candidate();
    if (
      keepMatching &&
      next === this.nextIndex &&
      (this.nextSource || this.preloadController)
    )
      return;
    this.cancelNext();
    if (
      next < 0 ||
      this.state.waiting ||
      !this.currentBuffer ||
      !this.context ||
      !this.state.playing
    )
      return;
    const t = this.state.queue[next];
    if (t.size > 100 * 1024 * 1024) return;
    const generation = this.generation;
    const controller = new AbortController();
    this.preloadController = controller;
    this.nextIndex = next;
    try {
      let buffer: AudioBuffer;
      if (t.id === this.state.queue[this.state.index]?.id)
        buffer = this.currentBuffer;
      else {
        const res = await fetch(mediaURL(t), { signal: controller.signal });
        if (!res.ok) return;
        buffer = await this.context.decodeAudioData(await res.arrayBuffer());
      }
      if (
        controller.signal.aborted ||
        generation !== this.generation ||
        !this.state.playing ||
        !this.currentBuffer
      )
        return;
      this.nextBuffer = buffer;
      const when = this.start + this.currentBuffer.duration - this.offset;
      if (when <= this.context.currentTime) return;
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      const gain = this.context.createGain();
      gain.gain.value =
        replayGain(t, this.prefs(), this.state.gainContext).factor *
        this.state.volume;
      gain.connect(this.context.destination);
      source.connect(gain);
      this.nextGain = gain;
      this.nextSource = source;
      source.start(when);
    } catch {
      /* A failed prefetch is handled by normal playback, without changing format. */
    } finally {
      if (this.preloadController === controller) this.preloadController = null;
    }
  }
  private ended() {
    // A decoded successor can reach its boundary before the storage event.
    if (!this.listening.matchesConnection()) {
      this.changingServer();
      return;
    }
    const runId = this.finish("completed");
    if (this.state.waiting) {
      this.pause();
      this.emit({
        deadline: 0,
        waiting: false,
        position:
          this.state.queue[this.state.index]?.duration || this.state.position,
      });
      return;
    }
    const scheduled = this.nextSource;
    const next = scheduled ? this.nextIndex : this.candidate();
    if (next < 0) {
      this.emit({
        position:
          this.state.queue[this.state.index]?.duration || this.state.position,
      });
      this.pause();
      return;
    }
    const trigger =
      this.state.repeat === "single" && next === this.state.index
        ? "repeat"
        : "auto";
    const nextRun = trigger === "repeat" ? runId : undefined;
    if (trigger === "auto") this.advanceShuffle(next);
    if (scheduled && this.nextBuffer && this.context && this.currentBuffer) {
      const when = this.start + this.currentBuffer.duration - this.offset;
      this.source?.disconnect();
      this.gain?.disconnect();
      this.gain = this.nextGain;
      this.nextGain = null;
      this.source = scheduled;
      this.source.onended = () => this.ended();
      this.currentBuffer = this.nextBuffer;
      this.nextBuffer = null;
      this.nextSource = null;
      this.nextIndex = -1;
      this.start = when;
      this.offset = 0;
      this.lastTick = performance.now();
      this.emit({ index: next, position: 0 });
      this.listening.begin(this.state, trigger, nextRun);
      this.listening.started(this.state);
      void this.preload();
    } else {
      this.emit({ index: next, position: 0 });
      void this.play(trigger, nextRun);
    }
  }
  private fail(error: unknown, stop = false) {
    this.finish("error");
    const id = this.state.queue[this.state.index]?.id;
    if (id) this.failed.add(id);
    const name = error instanceof Error ? error.name : "";
    const blocked = name === "NotAllowedError";
    const unsupported = name === "NotSupportedError";
    const message = blocked
      ? "mediaPlaybackBlocked"
      : unsupported
        ? "mediaSourceError"
        : error instanceof Error
          ? error.message
          : "unsupported";
    this.emit({ error: message, loading: false, playing: false });
    if (!stop && !blocked && !unsupported && this.prefs().failure === "skip") {
      const next = this.candidate(true);
      if (next >= 0) {
        this.advanceShuffle(next);
        this.emit({ index: next, position: 0 });
        void this.play("auto");
        return;
      }
    }
    this.dispose();
    this.persist();
  }
  pause() {
    this.cancelLookup();
    if (this.state.remote) {
      void this.remote({ action: "pause" });
      return;
    }
    this.checkpoint();
    let position = this.state.position;
    if (!this.state.loading) {
      if (this.audio) position = this.audio.currentTime;
      else if (this.state.playing && this.currentBuffer && this.context)
        position = Math.min(
          this.currentBuffer.duration,
          this.context.currentTime - this.start + this.offset,
        );
    }
    this.dispose(prefersMediaElement());
    this.emit({ playing: false, loading: false, position });
    this.persist();
  }
  toggle() {
    if (this.state.playing) this.pause();
    else void this.play();
  }
  select(index: number, trigger: "manual" | "previous" = "manual") {
    this.cancelLookup();
    if (index < 0 || index >= this.state.queue.length) return;
    if (!this.state.remote)
      this.finish(trigger === "manual" ? "selected" : "skipped");
    this.cancelEndTimer();
    this.emit({ index, position: 0 });
    if (this.state.remote) void this.remote({ action: "select", index });
    else {
      this.shufflePlayback.select(this.state.queue[index].id);
      this.emit({ playedIds: this.shufflePlayback.playedIds });
      void this.play(trigger);
    }
  }
  next() {
    this.cancelLookup();
    if (this.state.remote) {
      this.cancelEndTimer();
      const next = this.state.shuffle ? -1 : this.candidate(true);
      this.emit({ ...(next >= 0 ? { index: next } : {}), position: 0 });
      void this.remote({ action: "next" });
      return;
    }
    const next = this.candidate(true);
    if (next >= 0) {
      this.finish("skipped");
      this.advanceShuffle(next);
      this.cancelEndTimer();
      this.emit({ index: next, position: 0 });
      void this.play("next");
    } else this.pause();
  }
  previous() {
    this.cancelLookup();
    if (this.state.remote) {
      this.cancelEndTimer();
      this.emit({ index: Math.max(0, this.state.index - 1), position: 0 });
      void this.remote({ action: "previous" });
      return;
    }
    if (this.state.position > 3) this.seek(0);
    else if (this.state.shuffle) {
      const id = this.shufflePlayback.previous(this.playableIDs());
      if (id === undefined) {
        this.seek(0);
        return;
      }
      this.finish("skipped");
      this.cancelEndTimer();
      this.emit({
        index: this.state.queue.findIndex((t) => t.id === id),
        position: 0,
      });
      void this.play("previous");
    } else this.select(Math.max(0, this.state.index - 1), "previous");
  }
  seek(position: number) {
    if (!Number.isFinite(position)) return;
    const track = this.state.queue[this.state.index];
    if (!track) return;
    position = Math.max(0, Math.min(position, track.duration || position));
    if (this.state.remote) {
      void this.remote({
        action: "seek",
        position: Math.round(position * 1000),
      });
      return;
    }
    this.sample();
    this.listening.seek();
    const playing = this.state.playing || this.state.loading;
    if (this.audio && !this.state.loading && this.audio.readyState >= 1) {
      this.audio.currentTime = position;
      this.lastTick = performance.now();
      this.emit({ position });
      this.persist();
      return;
    }
    if (playing && this.currentBuffer && this.context && this.gain) {
      this.generation++;
      this.cancelNext();
      if (this.source) {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      }
      this.offset = Math.min(
        position,
        Math.max(0, this.currentBuffer.duration - 0.001),
      );
      this.start = this.context.currentTime;
      const source = this.context.createBufferSource();
      source.buffer = this.currentBuffer;
      source.connect(this.gain);
      source.onended = () => this.ended();
      this.source = source;
      source.start(0, this.offset);
      this.lastTick = performance.now();
      this.emit({ position: this.offset, loading: false });
      void this.preload();
      this.persist();
      return;
    }
    this.emit({ position });
    if (playing) void this.play();
    else this.persist();
  }
  volume(volume: number) {
    this.emit({ volume, volumeKnown: true });
    if (this.state.remote)
      void this.remote({ action: "volume", volume: Math.round(volume * 100) });
    else this.applyGain();
    this.persist();
  }
  repeat() {
    const repeat = ({ off: "all", all: "single", single: "off" } as const)[
      this.state.repeat
    ];
    this.emit({ repeat });
    if (this.state.remote) void this.remote({ action: "repeat", repeat });
    else void this.preload();
    this.persist();
  }
  async shuffle() {
    this.emit({ shuffle: !this.state.shuffle });
    if (this.state.remote)
      await this.remote({ action: "shuffle", shuffle: this.state.shuffle });
    else {
      this.resetShuffle();
      void this.preload();
    }
    this.persist();
  }
  add(tracks: Track[], next = false) {
    if (this.state.remote) {
      void this.remote({
        action: "append",
        ids: tracks.filter((t) => !t.missing).map((t) => t.id),
        position: next ? this.state.index + 1 : -1,
      }).catch(() => {});
      return;
    }
    const wasEmpty = !this.state.queue.length;
    const queue = [...this.state.queue];
    queue.splice(
      next ? this.state.index + 1 : queue.length,
      0,
      ...tracks.filter((t) => !t.missing),
    );
    const sameNextTrack =
      queue[this.nextIndex] === this.state.queue[this.nextIndex];
    this.emit({ queue, ...(wasEmpty && { origin: "queue" }) });
    if (wasEmpty) this.resetShuffle();
    void this.preload(sameNextTrack);
    this.persist();
  }
  move(from: number, to: number) {
    if (this.state.remote) {
      void this.remote({ action: "move", index: from, position: to }).catch(
        () => {},
      );
      return;
    }
    const queue = [...this.state.queue];
    if (to < 0 || to >= queue.length) return;
    const current = queue[this.state.index];
    const [item] = queue.splice(from, 1);
    queue.splice(to, 0, item);
    this.emit({ queue, index: queue.indexOf(current) });
    void this.preload();
    this.persist();
  }
  remove(index: number) {
    if (this.state.remote) {
      void this.remote({ action: "remove", index }).catch(() => {});
      return;
    }
    if (index === this.state.index) {
      this.finish("stopped");
      this.pause();
      const queue = this.state.queue.filter((_, i) => i !== index);
      this.emit({
        queue,
        index: Math.min(index, Math.max(0, queue.length - 1)),
        position: 0,
      });
      if (this.state.shuffle) {
        const next = this.shufflePlayback.peek(
          this.playableIDs(),
          this.state.repeat === "all",
        );
        if (next !== undefined) {
          this.shufflePlayback.advance(next);
          this.emit({
            index: queue.findIndex((t) => t.id === next),
            playedIds: this.shufflePlayback.playedIds,
          });
        }
      }
    } else
      this.emit({
        queue: this.state.queue.filter((_, i) => i !== index),
        index: this.state.index - (index < this.state.index ? 1 : 0),
      });
    void this.preload();
    this.persist();
  }
  clear() {
    this.cancelLookup();
    if (this.state.remote) {
      this.emit({ loading: false });
      void this.remote({ action: "clear" }).catch(() => {});
      return;
    }
    this.finish("stopped");
    this.pause();
    this.emit({ queue: [], index: 0, position: 0 });
    this.resetShuffle();
    this.persist();
  }
  timer(minutes: number, finish: boolean, end = false) {
    this.emit({
      deadline: end ? 0 : minutes > 0 ? Date.now() + minutes * 60000 : 0,
      finish,
      waiting: end,
    });
    this.cancelNext();
    if (this.state.remote)
      void this.remote({
        action: "timer",
        deadline: this.state.deadline,
        finish: end || finish,
      });
    else if (!end) void this.preload();
    this.persist();
  }
  private cancelEndTimer() {
    if (this.state.waiting) {
      this.emit({ waiting: false, deadline: 0, error: "timerCancelled" });
      if (this.state.remote)
        void this.remote({ action: "timer", deadline: 0, finish: false });
    }
  }
  // Flush the final fraction of a tick before switching tracks or seeking.
  private sample() {
    if (!this.state.playing || this.state.loading || this.audio?.seeking)
      return;
    const position =
      this.audio?.currentTime ??
      (this.context && this.currentBuffer
        ? Math.min(
            this.currentBuffer.duration,
            this.context.currentTime - this.start + this.offset,
          )
        : this.state.position);
    const now = performance.now();
    const elapsed = (now - this.lastTick) / 1000;
    this.lastTick = now;
    this.listening.advance(
      Math.min(elapsed + 0.001, position - this.state.position),
    );
    return position;
  }
  private checkpoint() {
    const position = this.sample();
    if (position !== undefined) {
      this.emit({ position });
      this.listening.report(true);
    }
  }
  private finish(reason: EndReason) {
    this.sample();
    return this.listening.finish(
      reason,
      reason === "completed"
        ? (this.currentBuffer?.duration ?? this.audio?.currentTime)
        : undefined,
    );
  }
  private tick() {
    if (this.state.deadline && !this.state.playing && !this.state.remote)
      this.emit();
    const now = performance.now();
    if (this.state.remote) {
      if (now - this.remoteTick > 1500) {
        this.remoteTick = now;
        void this.syncRemote();
      }
      return;
    }
    const position = this.sample();
    if (position !== undefined) {
      this.emit({ position });
      this.listening.report();
    }
    if (this.state.deadline && Date.now() >= this.state.deadline) {
      if (this.state.finish && this.state.playing) {
        this.emit({ deadline: 0, waiting: true });
        this.cancelNext();
      } else {
        this.finish("timer");
        this.pause();
        this.emit({ deadline: 0, waiting: false });
      }
    }
    if (this.state.playing && now - this.lastSave > 2000) {
      this.persist();
      this.lastSave = now;
    }
  }
  beginSelectionLookup() {
    this.cancelLookup();
    this.selectionLookup = new AbortController();
    return this.selectionLookup.signal;
  }
  private cancelLookup() {
    this.selectionLookup?.abort();
    this.selectionLookup = null;
  }
  startRemote(
    ids: string[],
    index: number,
    gainContext: Playback["gainContext"],
    origin: Origin = "queue",
  ) {
    if (!this.state.remote) return;
    this.cancelLookup();
    this.emit({ loading: true, error: "" });
    this.remoteVersion = "";
    return this.remote({
      action: "start",
      ids,
      index,
      gainContext,
      origin,
      position: 0,
      playing: true,
    });
  }
  async remote(body: RemoteCommand) {
    if (!this.state.remote) return;
    const generation = this.outputGeneration;
    const revision = ++this.commandRevision;
    this.commandPending = true;
    // Only consecutive absolute selections can replace a queued command.
    const previous = this.lastQueuedCommand;
    if (
      previous?.action === body.action &&
      ["select", "start"].includes(body.action)
    )
      previous.superseded = true;
    const queued = { action: body.action, superseded: false };
    this.lastQueuedCommand = queued;
    const post = this.commandTail.then(async () => {
      if (generation !== this.outputGeneration || queued.superseded) return;
      if (this.lastQueuedCommand === queued) this.lastQueuedCommand = null;
      this.submittedStart = body.action === "start" ? body : null;
      try {
        const signal = AbortSignal.timeout(300000);
        if (body.action === "start") {
          const { origin: _origin, ...legacy } = body;
          await this.listening.post("/remote", body, legacy, signal);
        } else await api("/remote", "POST", body, signal);
      } catch (error) {
        if (generation === this.outputGeneration) {
          this.remoteVersion = "";
          return isNetworkFailure(error) ? "offline" : errorMessage(error);
        }
      }
    });
    this.commandTail = post.then(() => {});
    const error = await post;
    if (
      generation !== this.outputGeneration ||
      revision !== this.commandRevision
    )
      return;
    this.commandPending = false;
    this.commandRevision++; // Invalidate polls that started during the POST.
    this.submittedStart = null;
    await this.syncRemote(true);
    if (
      error &&
      generation === this.outputGeneration &&
      revision + 1 === this.commandRevision
    )
      this.emit({ error, loading: false });
  }
  private invalidateRemote() {
    this.outputGeneration++;
    this.commandRevision++;
    this.commandPending = false;
    this.submittedStart = null;
    this.lastQueuedCommand = null;
    this.remoteVersion = "";
    this.lastRemoteError = "";
    this.cancelLookup();
  }
  private fetchRemote(version = "") {
    return api<RemoteStatus>(
      `/remote?queueVersion=${encodeURIComponent(version)}`,
      "GET",
      undefined,
      AbortSignal.timeout(5000),
    );
  }
  selectOutput(id: string) {
    this.invalidateRemote();
    const generation = this.outputGeneration;
    this.choosingOutput = true;
    this.commandTail = this.commandTail.then(() =>
      this.joinOutput(id, generation),
    );
    return this.commandTail;
  }
  private async joinOutput(id: string, generation: number) {
    try {
      if (generation !== this.outputGeneration) return;
      let status = await this.fetchRemote();
      if (generation !== this.outputGeneration) return;
      if (status.configured && status.outputId !== id) {
        await api(
          "/remote",
          "POST",
          { action: "outputs", outputs: [id] },
          AbortSignal.timeout(30000),
        );
        if (generation !== this.outputGeneration) return;
        status = await this.fetchRemote();
        if (generation !== this.outputGeneration) return;
      }
      if (!status.configured) throw new Error("airplayUnavailable");
      if (!this.state.remote) {
        this.pause();
        this.localState = this.state;
      }
      this.cancelLookup();
      this.applyRemote(status, true);
      this.persist();
      try {
        save("playback.remoteServer", this.prefs().api);
      } catch {}
    } catch (error) {
      if (generation === this.outputGeneration)
        this.emit({
          error: isNetworkFailure(error) ? "offline" : errorMessage(error),
        });
    } finally {
      if (generation === this.outputGeneration) this.choosingOutput = false;
    }
  }
  private serverDisconnected() {
    if (this.state.remote) this.emit({ error: "offline" });
  }
  changingServer() {
    this.invalidateRemote();
    this.choosingOutput = false;
    if (this.state.remote) this.listening.finish("stopped");
    else this.finish("stopped");
    this.dispose();
    const { shuffle, repeat, volume } = this.state.remote
      ? this.localState
      : this.state;
    this.emit({
      ...initial,
      volume,
      shuffle,
      repeat,
      audioParameters: undefined,
      mediaDiagnostics: undefined,
    });
    this.resetShuffle();
    this.localState = this.state;
    this.listening.persist(this.state);
  }
  local() {
    this.invalidateRemote();
    this.choosingOutput = false;
    if (!this.state.remote) return;
    const local = this.localState;
    this.emit({
      ...initial,
      ...local,
      playing: false,
      loading: false,
      error: "",
      mediaDiagnostics: undefined,
      volumeKnown: true,
      deadline: local.deadline > Date.now() ? local.deadline : 0,
    });
    this.persist();
    try {
      save("playback.remoteServer", null);
    } catch {}
  }
  async syncRemote(force = false): Promise<void> {
    while (this.remoteSync) {
      await this.remoteSync;
      if (!force) return;
    }
    if (!this.state.remote || this.choosingOutput) return;
    const pending = this.readRemote();
    this.remoteSync = pending;
    try {
      await pending;
    } finally {
      if (this.remoteSync === pending) this.remoteSync = null;
    }
  }
  private async readRemote() {
    const start = this.submittedStart;
    if (this.commandPending && (!start || this.lastQueuedCommand)) return;
    const revision = this.commandRevision;
    try {
      const status = await this.fetchRemote(this.remoteVersion);
      if (revision !== this.commandRevision) return;
      if (status.configured === false) {
        this.local();
        return;
      }
      if (
        this.commandPending &&
        (status.player.state !== "play" ||
          status.index !== start?.index ||
          status.queue?.length !== start?.ids?.length ||
          !status.queue?.every((track, i) => track.id === start?.ids?.[i]))
      )
        return;
      this.applyRemote(status);
    } catch (error) {
      if (revision === this.commandRevision)
        this.emit({
          error: isNetworkFailure(error) ? "offline" : errorMessage(error),
        });
    }
  }
  private applyRemote(s: RemoteStatus, full = false) {
    this.emit({
      remote: true,
      audioParameters: s.audioParameters,
      ...(full || s.queue ? { queue: s.queue ?? [] } : {}),
      playedIds: s.playedIds ?? [],
      loading: s.player.state === "loading",
      index: s.index ?? 0,
      gainContext: s.gainContext === "album" ? "album" : "track",
      repeat: s.player.repeat ?? "off",
      shuffle: s.player.shuffle ?? false,
      volume:
        s.player.volume != null ? s.player.volume / 100 : this.state.volume,
      volumeKnown: s.player.volume != null,
      playing: s.player.state === "play",
      position: (s.player.item_progress_ms ?? 0) / 1000,
      deadline: s.deadline ?? 0,
      waiting: s.waiting ?? false,
      finish: s.finish ?? false,
      mediaDiagnostics: undefined,
      error:
        s.error && s.error !== this.lastRemoteError
          ? errorMessage(s.error)
          : full || this.state.error === "offline"
            ? ""
            : this.state.error,
    });
    this.lastRemoteError = s.error || "";
    if (s.queueVersion) this.remoteVersion = s.queueVersion;
  }
}
export function isNetworkFailure(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException &&
      ["TimeoutError", "AbortError"].includes(error.name))
  );
}
export const player = new Player();
