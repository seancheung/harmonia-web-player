import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaults, load, save, type Track } from "./model";
import { Player } from "./player";

const starts: number[] = [];
class AudioClock {
  get currentTime() {
    return Date.now() / 1000;
  }
  destination = {};
  resume() {
    return Promise.resolve();
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  createMediaElementSource() {
    return { connect() {}, disconnect() {} };
  }
  decodeAudioData() {
    return Promise.resolve({ duration: 2 });
  }
  createBufferSource() {
    const clock = this;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
      buffer: null as { duration: number } | null,
      onended: null as (() => void) | null,
      connect() {},
      disconnect() {},
      start(when = 0, offset = 0) {
        const time = when || clock.currentTime;
        starts.push(time);
        timer = setTimeout(
          () => this.onended?.(),
          (time - clock.currentTime + (this.buffer?.duration || 0) - offset) *
            1000,
        );
      },
      stop() {
        clearTimeout(timer);
      },
    };
  }
}
const track = (id: string): Track =>
  ({
    id,
    title: id,
    duration: 2,
    size: 100,
    revision: "r",
    missing: false,
    trackGain: null,
    albumGain: null,
    trackPeak: null,
    albumPeak: null,
  }) as Track;
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const response = (data: unknown) =>
  ({ ok: true, json: async () => data }) as Response;
const speaker = (state = "play") => ({
  configured: true,
  outputId: "speaker",
  queue: [track("remote")],
  index: 0,
  queueVersion: "speaker-queue",
  player: {
    state,
    item_progress_ms: 500,
    volume: 23,
    repeat: "single",
    shuffle: false,
  },
  deadline: Date.now() + 120000,
  finish: true,
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  starts.length = 0;
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const tab = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => tab.get(key) ?? null,
    setItem: (key: string, value: string) => tab.set(key, value),
    removeItem: (key: string) => tab.delete(key),
  });
  vi.stubGlobal("window", {
    location: new URL("http://192.168.3.50:5173/home"),
    addEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal("AudioContext", AudioClock);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
      json: async () =>
        String(url).endsWith("/played")
          ? { ok: true, counted: !!JSON.parse(String(init?.body)).qualifiedAt }
          : { ok: true },
    })),
  );
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("player behavior", () => {
  it("updates favorites in every queued occurrence without changing playback", () => {
    const p = new Player();
    const other = track("two");
    p.state = {
      ...p.state,
      queue: [track("one"), other, track("one")],
      index: 2,
      position: 1.25,
      playing: true,
      remote: true,
    };
    p.setFavorite("one", true, 1234);
    expect(p.state.queue.map((item) => item.favorite)).toEqual([
      true,
      other.favorite,
      true,
    ]);
    expect(p.state.queue[1]).toBe(other);
    expect(p.state).toMatchObject({
      index: 2,
      position: 1.25,
      playing: true,
      remote: true,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(load<Track[]>("playback.remote.queue", [])[2]).toMatchObject({
      favorite: true,
      favoritedAt: 1234,
    });
    p.setFavorite("one", false);
    expect(p.state.queue[0].favoritedAt).toBeUndefined();
    expect(
      load<Track[]>("playback.remote.queue", [])[2].favoritedAt,
    ).toBeUndefined();
  });
  it.each(["next", "previous"] as const)(
    "ignores delayed old status during remote %s",
    async (action) => {
      const p = new Player();
      const initial = action === "next" ? 0 : 1;
      const target = action === "next" ? 1 : 0;
      p.state = {
        ...p.state,
        remote: true,
        queue: [track("one"), track("two")],
        index: initial,
        playing: true,
      };
      const oldStatus = deferred<Response>();
      const command = deferred<Response>();
      const response = (index: number) =>
        ({
          ok: true,
          json: async () => ({
            configured: true,
            index,
            player: { state: "play", item_progress_ms: 500 },
          }),
        }) as Response;
      let reads = 0;
      vi.mocked(fetch).mockImplementation(async (_url, options) => {
        if (options?.method === "POST") return command.promise;
        return ++reads === 1 ? oldStatus.promise : response(target);
      });
      const polling = p.syncRemote();
      const shown: number[] = [];
      p.subscribe(() => {
        shown.push(p.state.index);
      });
      p[action]();
      await flush();
      oldStatus.resolve(response(initial));
      await polling;
      await p.syncRemote();
      expect(p.state.index).toBe(target);
      expect(p.state.position).toBe(0);
      expect(reads).toBe(1);
      command.resolve({
        ok: true,
        json: async () => ({ ok: true }),
      } as Response);
      await flush();
      expect(reads).toBe(2);
      expect(p.state.position).toBe(0.5);
      expect(shown.every((index) => index === target)).toBe(true);
    },
  );
  it("serializes rapid remote selections and retains the latest selection", async () => {
    const p = new Player();
    p.state = {
      ...p.state,
      remote: true,
      queue: [track("one"), track("two"), track("three")],
    };
    const first = deferred<Response>();
    const second = deferred<Response>();
    const selections: number[] = [];
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      if (options?.method === "POST") {
        selections.push(JSON.parse(String(options.body)).index);
        return selections.length === 1 ? first.promise : second.promise;
      }
      return {
        ok: true,
        json: async () => ({
          configured: true,
          index: 2,
          player: { state: "play" },
        }),
      } as Response;
    });
    p.select(1);
    await flush();
    p.select(0);
    p.select(2);
    await flush();
    expect(selections).toEqual([1]);
    first.resolve({ ok: true, json: async () => ({ ok: true }) } as Response);
    await flush();
    expect(selections).toEqual([1, 2]);
    expect(p.state.index).toBe(2);
    second.resolve({ ok: true, json: async () => ({ ok: true }) } as Response);
    await flush();
    expect(p.state.index).toBe(2);
    expect(p.state.playing).toBe(true);
  });
  it("resynchronizes after a failed selection and permits subsequent playback", async () => {
    const p = new Player();
    p.state = { ...p.state, remote: true, queue: [track("one"), track("two")] };
    let attempts = 0;
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      if (options?.method === "POST" && ++attempts === 1)
        throw new Error("Network unavailable");
      return {
        ok: true,
        json: async () => ({
          configured: true,
          index: attempts === 1 ? 0 : 1,
          player: { state: "play" },
        }),
      } as Response;
    });
    p.next();
    await flush();
    expect(p.state.index).toBe(0);
    expect(p.state.error).not.toBe("");
    p.next();
    await flush();
    expect(p.state.index).toBe(1);
    expect(attempts).toBe(2);
  });
  it.each(["play", "pause", "stop"])(
    "joins a %s receiver and restores the browser queue offline, including after reload",
    async (state) => {
      const p = new Player();
      p.replace([track("local-a"), track("local-b")], 1, "album");
      await flush();
      p.seek(0.75);
      p.repeat();
      await p.shuffle();
      p.timer(3, false);
      const local = p.state;
      const pending = deferred<Response>();
      vi.mocked(fetch).mockReset().mockReturnValueOnce(pending.promise);
      const join = p.selectOutput("speaker");
      await flush();
      expect(p.state.playing).toBe(true);
      const remote = speaker(state);
      if (state === "stop") remote.queue = [];
      pending.resolve(response(remote));
      await join;
      expect(p.state).toMatchObject({
        remote: true,
        queue: remote.queue,
        playing: state === "play",
        repeat: "single",
        shuffle: false,
        position: 0.5,
        volume: 0.23,
        deadline: remote.deadline,
      });
      const restored = new Player();
      expect(restored.state.remote).toBe(true);
      for (const client of [p, restored]) {
        client.local();
        expect(client.state).toMatchObject({
          remote: false,
          playing: false,
          shuffle: true,
          repeat: "all",
          index: 1,
          position: 0.75,
          volume: local.volume,
          deadline: local.deadline,
          gainContext: "album",
        });
        expect(client.state.queue.map((t) => t.id)).toEqual([
          "local-a",
          "local-b",
        ]);
        await client.syncRemote();
      }
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.mocked(fetch).mock.calls[0][1]?.method).toBe("GET");
      expect(new Player().state.remote).toBe(false);
    },
  );
  it("keeps the selected album track through stale remote updates", async () => {
    const p = new Player();
    p.state.remote = true;
    const queue = [track("one"), track("two"), track("three")];
    let finish!: () => void;
    let starting = false;
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      if (options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        if (body.action === "start") {
          expect(body.playing).toBe(true);
          starting = true;
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        }
        return { ok: true, json: async () => ({ ok: true }) } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          configured: true,
          queue,
          index: starting ? 2 : 0,
          player: { state: starting ? "play" : "stop" },
        }),
      } as Response;
    });
    const shown: number[] = [];
    p.subscribe(() => {
      shown.push(p.state.index);
    });
    p.replace(queue, 2, "album");
    await flush();
    expect(starting).toBe(true);
    await p.syncRemote();
    expect(p.state.playing).toBe(true);
    expect(p.state.loading).toBe(false);
    finish();
    await flush();
    expect(shown.every((index) => index === 2)).toBe(true);
  });
  it.each([false, true])(
    "retains device volume when selecting outputs (queued: %s)",
    async (queued) => {
      const commands: Record<string, unknown>[] = [];
      vi.mocked(fetch).mockImplementation(async (_url, options) => {
        if (options?.method === "POST")
          commands.push(JSON.parse(String(options.body)));
        return {
          ok: true,
          json: async () =>
            options?.method === "POST"
              ? { ok: true }
              : {
                  configured: true,
                  player: { state: "pause", volume: 23 },
                  index: 0,
                  deadline: 0,
                  waiting: false,
                  finish: false,
                  error: "",
                },
        } as Response;
      });
      const p = new Player();
      p.state = {
        ...p.state,
        volume: 0.75,
        queue: queued ? [track("one")] : [],
      };
      await p.selectOutput("speaker");
      expect(p.state.remote).toBe(true);
      expect(p.state.volume).toBe(0.23);
      expect(commands.some((command) => command.action === "volume")).toBe(
        false,
      );
      p.volume(0.4);
      await flush();
      expect(commands).toContainEqual({ action: "volume", volume: 40 });
    },
  );
  it("marks unreadable device volume unknown without overwriting it", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        configured: true,
        player: { state: "stop", volume: null },
        index: 0,
        deadline: 0,
        waiting: false,
        finish: false,
        error: "",
      }),
    } as Response);
    const p = new Player();
    p.state = { ...p.state, remote: true, volume: 0.9, volumeKnown: true };
    await p.syncRemote();
    expect(p.state.volumeKnown).toBe(false);
    expect(p.state.playing).toBe(false);
  });
  it("switches receivers with only an outputs command and keeps the shared queue", async () => {
    const p = new Player();
    const stopped = {
      ...speaker("stop"),
      outputId: "other",
      player: { state: "stop", item_progress_ms: 0 },
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce(response(speaker()))
      .mockResolvedValueOnce(response({ ok: true }))
      .mockResolvedValueOnce(response(stopped));
    await p.selectOutput("other");
    expect(
      vi.mocked(fetch).mock.calls.map(([, options]) => options?.method),
    ).toEqual(["GET", "POST", "GET"]);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body))).toEqual(
      { action: "outputs", outputs: ["other"] },
    );
    expect(p.state).toMatchObject({
      remote: true,
      playing: false,
      loading: false,
      position: 0,
      queue: [track("remote")],
    });
    expect(new Player().state.remote).toBe(true);
    const remote = vi.spyOn(p, "remote").mockResolvedValue();
    p.replace([track("one")]);
    expect(remote).toHaveBeenCalledWith(
      expect.objectContaining({ action: "start", ids: ["one"] }),
    );
  });
  it("keeps playing locally when the output change cannot be confirmed", async () => {
    const p = new Player();
    p.replace([track("local")]);
    await flush();
    vi.mocked(fetch)
      .mockResolvedValueOnce(response(speaker()))
      .mockResolvedValueOnce(response({}))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await p.selectOutput("other");
    expect(p.state).toMatchObject({
      remote: false,
      playing: true,
      loading: false,
      error: "offline",
    });
    expect(p.state.queue[0].id).toBe("local");
  });
  it("reuses iOS media playback across pause and track changes with gain enabled", async () => {
    const audioSession = { type: "auto" };
    vi.stubGlobal("navigator", { userAgent: "iPhone", audioSession });
    const elements: MobileAudio[] = [];
    class MobileAudio {
      private source = "";
      private needsLoad = false;
      get src() {
        return this.source;
      }
      set src(value: string) {
        this.source = value;
        this.needsLoad = true;
      }
      crossOrigin: string | null = "";
      preload = "";
      volume = 1;
      readyState = 4;
      currentTime = 0;
      paused = true;
      ended = false;
      seeking = false;
      constructor() {
        elements.push(this);
      }
      getAttribute() {
        return this.src;
      }
      removeAttribute() {
        this.src = "";
      }
      load() {
        this.needsLoad = false;
      }
      play() {
        if (this.needsLoad)
          return Promise.reject(
            new DOMException(
              "The operation is not supported",
              "NotSupportedError",
            ),
          );
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
    }
    vi.stubGlobal("Audio", MobileAudio);
    save("preferences", { ...defaults, gain: "track" });
    const p = new Player();
    p.replace([{ ...track("one"), trackGain: -6 }, track("two")]);
    await flush();
    expect(audioSession.type).toBe("playback");
    expect(p.state.playing).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(elements[0].crossOrigin).toBeNull();
    elements[0].currentTime = 0.7;
    p.pause();
    expect(p.state.position).toBe(0.7);
    await p.play();
    expect(elements[0].currentTime).toBe(0.7);
    save("preferences", {
      ...defaults,
      gain: "track",
      api: "http://192.168.3.50:8090",
    });
    p.next();
    await flush();
    expect(elements).toHaveLength(1);
    expect(elements[0].src).toContain("/tracks/two/stream");
    expect(elements[0].crossOrigin).toBe("anonymous");
    expect(p.state.index).toBe(1);
    expect(p.state.playing).toBe(true);
  });
  it("does not skip the queue when Safari rejects a media source", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    const cancel = vi.fn(async () => {});
    vi.mocked(fetch).mockResolvedValue({
      status: 403,
      headers: new Headers({ "Content-Type": "application/json" }),
      body: { cancel },
    } as unknown as Response);
    let attempts = 0;
    class UnsupportedAudio {
      src = "";
      readyState = 0;
      getAttribute() {
        return this.src;
      }
      removeAttribute() {
        this.src = "";
      }
      load() {}
      pause() {}
      play() {
        attempts++;
        return Promise.reject(
          new DOMException(
            "The operation is not supported",
            "NotSupportedError",
          ),
        );
      }
    }
    vi.stubGlobal("Audio", UnsupportedAudio);
    const p = new Player();
    p.replace(Array.from({ length: 500 }, (_, i) => track(String(i))));
    await flush();
    expect(attempts).toBe(1);
    expect(p.state.index).toBe(0);
    expect(p.state.error).toBe("mediaSourceError");
    expect(p.state.loading).toBe(false);
    expect(p.state.mediaDiagnostics).toContain("HTTP 403");
    expect(p.state.mediaDiagnostics).toContain("application/json");
    expect(p.state.mediaDiagnostics).not.toContain("token=");
    expect(cancel).toHaveBeenCalled();
    await p.play();
    expect(attempts).toBe(2);
    expect(p.state.index).toBe(0);
  });
  it("saves a large queue separately from progress and restores its position", async () => {
    const queue = Array.from({ length: 500 }, (_, i) => track(String(i)));
    save("playback", { queue, index: 450, position: 0.5 });
    const p = new Player();
    expect(p.state.queue).toHaveLength(500);
    expect(p.state.index).toBe(450);
    const writes = vi.spyOn(localStorage, "setItem");
    p.volume(0.6);
    p.volume(0.7);
    await vi.advanceTimersByTimeAsync(5000);
    expect(
      writes.mock.calls.filter(([key]) => key === "harmonia.playback.queue"),
    ).toHaveLength(1);
    expect(load<Record<string, unknown>>("playback", {})).not.toHaveProperty(
      "queue",
    );
    const restored = new Player();
    expect(restored.state.queue).toHaveLength(500);
    expect(restored.state.index).toBe(450);
    expect(restored.state.position).toBe(0.5);
  });
  it("does not let a storage quota error prevent playback", async () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Quota exceeded");
    });
    const p = new Player();
    expect(() => p.replace([track("one")])).not.toThrow();
    await flush();
    expect(p.state.playing).toBe(true);
  });
  it("retains remote queue identity on status-only updates and updates the index", async () => {
    const queue = Array.from({ length: 500 }, (_, i) => track(String(i)));
    const base = {
      configured: true,
      player: { state: "play" },
      index: 450,
      queueVersion: "version-1",
    };
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...base, queue }),
    } as Response);
    const p = new Player();
    p.state.remote = true;
    await p.syncRemote();
    const reference = p.state.queue;
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...base, index: 451 }),
    } as Response);
    await p.syncRemote();
    expect(p.state.queue).toBe(reference);
    expect(p.state.index).toBe(451);
    expect(String(vi.mocked(fetch).mock.calls.at(-1)?.[0])).toContain(
      "queueVersion=version-1",
    );
  });
  it("keeps the chosen repeat mode while its command is pending", async () => {
    const p = new Player();
    p.state.remote = true;
    p.state.repeat = "off";
    const command = deferred<Response>();
    vi.mocked(fetch)
      .mockReturnValueOnce(command.promise)
      .mockResolvedValue(
        response({
          ...speaker(),
          player: { state: "play", repeat: "all" },
        }),
      );
    p.repeat();
    await flush();
    await p.syncRemote();
    expect(p.state.repeat).toBe("all");
    expect(fetch).toHaveBeenCalledTimes(1);
    command.resolve(response({}));
    await flush();
    expect(p.state.repeat).toBe("all");
  });
  it("updates progress and enables controls before queue submission completes", async () => {
    const p = new Player();
    p.state.remote = true;
    p.state.loading = true;
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        configured: true,
        player: { state: "play", item_progress_ms: 12500 },
        index: 0,
      }),
    } as Response);
    await p.syncRemote();
    expect(p.state.position).toBe(12.5);
    expect(p.state.playing).toBe(true);
    expect(p.state.loading).toBe(false);
  });
  it("does not finish an obsolete start after the remote queue is cleared", async () => {
    const p = new Player();
    p.state.remote = true;
    p.state.queue = [track("one")];
    const command = deferred<Response>();
    vi.mocked(fetch)
      .mockReturnValueOnce(command.promise)
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(response({ ...speaker("stop"), queue: [] }));
    const starting = p.startRemote(["one"], 0, "track");
    await flush();
    p.clear();
    command.resolve(response({}));
    await starting;
    await flush();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([, o]) => o?.method === "POST")
        .map(([, o]) => JSON.parse(String(o?.body)).action),
    ).toEqual(["start", "clear"]);
    expect(p.state).toMatchObject({ loading: false, queue: [] });
  });
  it("seeks repeatedly with replay gain without refetching or reverting position", async () => {
    save("preferences", { ...defaults, gain: "track", preamp: 2 });
    const p = new Player();
    p.replace([{ ...track("one"), trackGain: -6, trackPeak: 0.8 }]);
    await flush();
    const streams = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes("/stream"));
    const requests = streams().length;
    vi.mocked(fetch).mockRejectedValue(new Error("Network unavailable"));
    p.seek(0.8);
    p.seek(1.2);
    expect(p.state.position).toBe(1.2);
    await vi.advanceTimersByTimeAsync(200);
    expect(p.state.position).toBeCloseTo(1.4);
    expect(p.state.playing).toBe(true);
    expect(p.state.error).toBe("");
    expect(streams()).toHaveLength(requests);
    p.pause();
  });
  it("keeps the requested position while a replacement source is loading", async () => {
    const p = new Player();
    p.replace([track("one"), track("two")]);
    await flush();
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));
    p.select(1);
    p.seek(0.7);
    await vi.advanceTimersByTimeAsync(400);
    expect(p.state.loading).toBe(true);
    expect(p.state.position).toBe(0.7);
    p.pause();
  });
  it("keeps album context through track changes and resets it for other playback sources", async () => {
    const p = new Player();
    p.replace([track("one"), track("two")], 0, "album");
    await flush();
    await vi.advanceTimersByTimeAsync(2100);
    expect(p.state.index).toBe(1);
    expect(p.state.gainContext).toBe("album");
    const restored = new Player();
    expect(restored.state.gainContext).toBe("album");
    p.replace([track("one")]);
    expect(p.state.gainContext).toBe("track");
  });
  it("advances to the correct occurrence when the queue contains repeated tracks", async () => {
    const p = new Player();
    p.replace([track("one"), track("one"), track("two")]);
    await flush();
    await vi.advanceTimersByTimeAsync(2100);
    expect(p.state.index).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(p.state.index).toBe(2);
    p.pause();
  });
  it("builds a complete queue and schedules the next track at the current track end", async () => {
    const p = new Player();
    p.replace([track("one"), track("two")]);
    await flush();
    expect(p.state.queue).toHaveLength(2);
    expect(p.state.playing).toBe(true);
    expect(starts).toHaveLength(2);
    expect(starts[1] - starts[0]).toBe(2);
    p.add([track("three")]);
    await flush();
    expect(starts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2100);
    expect(p.state.index).toBe(1);
    expect(p.state.playing).toBe(true);
    p.pause();
  });
  it("keeps an internal queue selection and appends without interrupting playback", async () => {
    const p = new Player();
    p.replace([track("one"), track("two")]);
    await flush();
    p.add([track("three")], true);
    await flush();
    expect(starts).toHaveLength(3);
    expect(p.state.queue.map((t) => t.id)).toEqual(["one", "three", "two"]);
    expect(p.state.index).toBe(0);
    expect(p.state.playing).toBe(true);
    p.select(2);
    await flush();
    expect(p.state.queue).toHaveLength(3);
    expect(p.state.index).toBe(2);
    p.pause();
  });
  it("continues wall-clock sleep countdown while paused and preserves queue/position", async () => {
    const p = new Player();
    p.state = { ...p.state, queue: [track("one")], position: 0.5 };
    p.timer(1 / 60, false);
    await vi.advanceTimersByTimeAsync(1200);
    expect(p.state.deadline).toBe(0);
    expect(p.state.playing).toBe(false);
    expect(p.state.position).toBe(0.5);
    expect(p.state.queue).toHaveLength(1);
  });
  it("lets finish-current-track take priority over repeat and the next track", async () => {
    const p = new Player();
    p.replace([track("one"), track("two")]);
    await flush();
    p.repeat();
    p.timer(1 / 60, true);
    await vi.advanceTimersByTimeAsync(1200);
    expect(p.state.waiting).toBe(true);
    expect(p.state.playing).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.state.index).toBe(0);
    expect(p.state.playing).toBe(false);
    expect(p.state.waiting).toBe(false);
    expect(p.state.queue).toHaveLength(2);
  });
  it("cancels end-of-track sleep on manual selection", async () => {
    const p = new Player();
    p.replace([track("one"), track("two")]);
    await flush();
    p.timer(0, true, true);
    p.select(1);
    await flush();
    expect(p.state.waiting).toBe(false);
    expect(p.state.index).toBe(1);
    p.pause();
  });
  it("restores a local queue paused", async () => {
    const p = new Player();
    p.replace([track("one")]);
    await flush();
    p.pause();
    const restored = new Player();
    expect(restored.state.queue[0].id).toBe("one");
    expect(restored.state.playing).toBe(false);
  });
});

describe("local shuffle integration", () => {
  it("delegates Remote Play shuffle next to the server instead of selecting a random index", async () => {
    const p = new Player();
    p.state = {
      ...p.state,
      remote: true,
      shuffle: true,
      repeat: "all",
      queue: [track("a"), track("b"), track("c")],
    };
    vi.mocked(fetch).mockImplementation(
      async (_url, options) =>
        ({
          ok: true,
          json: async () =>
            options?.method === "POST"
              ? { ok: true }
              : {
                  configured: true,
                  index: 2,
                  player: { state: "play" },
                },
        }) as Response,
    );
    p.next();
    await flush();
    const writes = vi
      .mocked(fetch)
      .mock.calls.filter(([, options]) => options?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ action: "next" });
    expect(p.state.index).toBe(2);
  });

  it("plays unique complete rounds with shuffle and repeat all enabled", async () => {
    const p = new Player();
    p.shuffle();
    p.repeat();
    p.replace(["a", "b", "c", "d"].map(track));
    await flush();
    let previous: string | undefined;
    for (let round = 0; round < 10; round++) {
      const played: string[] = [];
      for (let i = 0; i < 4; i++) {
        const id = p.state.queue[p.state.index].id;
        expect(id).not.toBe(previous);
        played.push(id);
        previous = id;
        await vi.advanceTimersByTimeAsync(2000);
      }
      expect(new Set(played).size).toBe(4);
      expect(p.state.playing).toBe(true);
    }
    p.clear();
  });

  it("preloads and plays a complete round without repeats", async () => {
    const p = new Player();
    p.shuffle();
    p.replace(["a", "b", "c", "d"].map(track));
    await flush();
    const played = [p.state.queue[p.state.index].id];
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(2000);
      played.push(p.state.queue[p.state.index].id);
    }
    expect(new Set(played).size).toBe(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(p.state.playing).toBe(false);
    p.clear();
  });

  it("keeps manual navigation, history, and queue edits consistent", async () => {
    const p = new Player();
    p.shuffle();
    p.replace(["a", "b", "c"].map(track));
    await flush();
    p.next();
    await flush();
    const second = p.state.queue[p.state.index].id;
    p.previous();
    await flush();
    expect(p.state.queue[p.state.index].id).toBe("a");
    p.next();
    await flush();
    expect(p.state.queue[p.state.index].id).toBe(second);
    const unplayed = p.state.queue.findIndex(
      (t) => t.id !== "a" && t.id !== second,
    );
    p.remove(unplayed);
    p.add([track("d")]);
    p.move(p.state.index, 0);
    await flush();
    p.next();
    await flush();
    expect(p.state.queue[p.state.index].id).toBe("d");
    p.next();
    expect(p.state.playing).toBe(false);
    p.clear();
  });
});

it.each([0, 250, 499, 500, 649])(
  "caps automatic playback around index %i but permits manual additions",
  (selected) => {
    const p = new Player();
    const tracks = Array.from({ length: 650 }, (_, i) => track(String(i)));
    p.replace(tracks, selected);
    const start = Math.max(0, selected - 499);
    expect(p.state.queue.map((t) => t.id)).toEqual(
      tracks.slice(start, start + 500).map((t) => t.id),
    );
    expect(p.state.queue[p.state.index].id).toBe(String(selected));
    p.add([track("manual")]);
    expect(p.state.queue).toHaveLength(501);
    expect(p.state.queue[500].id).toBe("manual");
  },
);

it("tracks actual queue selections rather than positions and resets at the next round", () => {
  const p = new Player();
  p.replace([track("a"), track("b"), track("c")], 1);
  expect(p.state.playedIds).toEqual(["b"]);
  p.select(0);
  expect(new Set(p.state.playedIds)).toEqual(new Set(["a", "b"]));
  p.move(0, 2);
  expect(new Set(p.state.playedIds)).toEqual(new Set(["a", "b"]));
  p.repeat();
  p.next();
  expect(p.state.index).toBe(0);
  expect(p.state.playedIds).toEqual(["b"]);
  p.select(1);
  p.shuffle();
  expect(p.state.playedIds).toEqual(["c"]);
  p.clear();
  expect(p.state.playedIds).toEqual([]);
});
it("receives remote played state even when queue metadata is unchanged", async () => {
  const p = new Player();
  p.state.remote = true;
  p.state.queue = [track("a"), track("b")];
  vi.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      configured: true,
      player: { state: "play", shuffle: true },
      index: 1,
      playedIds: ["a", "b"],
      queueVersion: "v1",
    }),
  } as Response);
  await p.syncRemote();
  expect(p.state.playedIds).toEqual(["a", "b"]);
  expect(p.state.queue).toHaveLength(2);
});

it("does not restart Remote Play when local ReplayGain preferences change", () => {
  const p = new Player();
  p.state.remote = true;
  const start = vi.spyOn(p, "startRemote").mockResolvedValue();
  p.applyGain();
  save("preferences", {
    ...defaults,
    gain: "album",
    preamp: 6,
    protect: false,
  });
  p.applyGain();
  expect(start).not.toHaveBeenCalled();
});

it("keeps remote selected through a timeout and resumes polling after reconnect", async () => {
  const p = new Player();
  vi.mocked(fetch).mockResolvedValueOnce(response(speaker()));
  await p.selectOutput("speaker");
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await p.syncRemote();
  expect(p.state).toMatchObject({ remote: true, error: "offline" });
  const remote = speaker();
  remote.player.item_progress_ms = 1250;
  vi.mocked(fetch).mockResolvedValueOnce(response(remote));
  await p.syncRemote();
  expect(p.state).toMatchObject({ remote: true, error: "", position: 1.25 });
  expect(new Player().state.remote).toBe(true);
});

it("restores local playback when Remote Play is explicitly disabled", async () => {
  const p = new Player();
  p.add([track("local")]);
  vi.mocked(fetch).mockResolvedValueOnce(response(speaker()));
  await p.selectOutput("speaker");
  vi.mocked(fetch).mockResolvedValueOnce(
    response({ configured: false, player: { state: "stop" } }),
  );
  await p.syncRemote();
  expect(p.state.remote).toBe(false);
  expect(p.state.queue[0].id).toBe("local");
});

it("keeps consecutive relative skips in order, including in shuffle mode", async () => {
  const p = new Player();
  p.state = {
    ...p.state,
    remote: true,
    shuffle: true,
    queue: [track("1"), track("2")],
  };
  vi.mocked(fetch).mockResolvedValue(response(speaker()));
  p.next();
  p.next();
  p.previous();
  await vi.advanceTimersByTimeAsync(0);
  const commands = vi
    .mocked(fetch)
    .mock.calls.filter(([, o]) => o?.method === "POST");
  expect(commands.map(([, o]) => JSON.parse(String(o?.body)).action)).toEqual([
    "next",
    "next",
    "previous",
  ]);
});

it("ignores late status after leaving the remote output", async () => {
  const p = new Player();
  p.add([track("local")]);
  vi.mocked(fetch).mockResolvedValueOnce(response(speaker()));
  await p.selectOutput("speaker");
  const pending = deferred<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  const polling = p.syncRemote();
  p.local();
  pending.resolve(response(speaker()));
  await polling;
  expect(p.state.remote).toBe(false);
  expect(p.state.queue[0].id).toBe("local");
});

it("keeps legacy remote snapshots out of the restored local queue", () => {
  save("playback", {
    remote: true,
    queue: [track("remote")],
    index: 0,
    position: 1,
  });
  save("playback.localModes", { shuffle: true, repeat: "all" });
  const p = new Player();
  expect(p.state.remote).toBe(true);
  p.local();
  expect(p.state).toMatchObject({
    queue: [],
    position: 0,
    repeat: "all",
    shuffle: true,
    remote: false,
  });
});

it("cancels a pending join when the browser output is reselected", async () => {
  const p = new Player();
  p.replace([track("local")]);
  await flush();
  const request = deferred<Response>();
  vi.mocked(fetch).mockReset().mockReturnValueOnce(request.promise);
  const joining = p.selectOutput("other");
  await flush();
  p.local();
  request.resolve(response(speaker()));
  await joining;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(p.state).toMatchObject({
    remote: false,
    playing: true,
    queue: [track("local")],
  });
});

it("invalidates pending browse selections on a new choice, skip or output change", async () => {
  const p = new Player();
  const first = p.beginSelectionLookup();
  const second = p.beginSelectionLookup();
  expect(first.aborted).toBe(true);
  vi.mocked(fetch).mockResolvedValue(response(speaker()));
  await p.selectOutput("speaker");
  expect(second.aborted).toBe(true);
  const third = p.beginSelectionLookup();
  p.next();
  expect(third.aborted).toBe(true);
  const fourth = p.beginSelectionLookup();
  p.local();
  expect(fourth.aborted).toBe(true);
});

it("restores local shuffle history after reloading in remote mode", async () => {
  const p = new Player();
  p.replace([track("a"), track("b"), track("c")]);
  await p.shuffle();
  p.select(2);
  await flush();
  vi.mocked(fetch).mockResolvedValueOnce(response(speaker()));
  await p.selectOutput("speaker");
  const restored = new Player();
  restored.local();
  expect(restored.state.playedIds).toEqual(["a", "c"]);
  restored.previous();
  expect(restored.state.index).toBe(0);
});

const reports = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/played"))
    .map(([url, init]) => ({ url, ...JSON.parse(String(init?.body)) }));

describe("listening reports", () => {
  it("records the outgoing track before each manual switch, including a sub-tick skip", async () => {
    const p = new Player();
    p.replace([track("a"), track("b")], 0, "album", "home");
    await flush();
    await vi.advanceTimersByTimeAsync(80);
    p.next();
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    p.previous();
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    p.select(1);
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    p.replace([track("c")], 0, "track", "search");
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    p.clear();
    const ended = reports().filter((s) => s.endedAt);
    expect(ended.map((s) => [s.url, s.origin, s.trigger, s.endReason])).toEqual(
      [
        ["/api/tracks/a/played", "home", "manual", "skipped"],
        ["/api/tracks/b/played", "home", "next", "skipped"],
        ["/api/tracks/a/played", "home", "previous", "selected"],
        ["/api/tracks/b/played", "home", "manual", "selected"],
        ["/api/tracks/c/played", "search", "manual", "stopped"],
      ],
    );
    expect(ended[0].seconds).toBeCloseTo(0.08);
    expect(
      ended.every(
        (s) => s.runId === s.session && !s.qualifiedAt && s.client === "web",
      ),
    ).toBe(true);
    expect(new Set(ended.map((s) => s.runId)).size).toBe(5);
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  it("preserves the run only for gapless automatic single-track repeats", async () => {
    const p = new Player();
    p.replace([track("a"), track("a")], 0, "album", "playlist");
    await flush();
    p.repeat();
    p.repeat();
    await vi.advanceTimersByTimeAsync(4200);
    p.select(0);
    await flush();
    p.repeat();
    await vi.advanceTimersByTimeAsync(4100);
    const ended = reports().filter((s) => s.endedAt);
    expect(ended.map((s) => s.trigger)).toEqual([
      "manual",
      "repeat",
      "repeat",
      "manual",
      "auto",
    ]);
    expect(ended.map((s) => s.repeat)).toEqual([
      "off",
      "single",
      "single",
      "single",
      "off",
    ]);
    expect(ended[0].runId).toBe(ended[0].session);
    expect(ended[1].runId).toBe(ended[0].session);
    expect(ended[2].runId).toBe(ended[0].session);
    expect(ended[3].runId).toBe(ended[3].session);
    expect(ended[4].runId).toBe(ended[4].session);
    expect(new Set(ended.map((s) => s.session)).size).toBe(5);
    expect(ended.filter((s) => s.completed)).toHaveLength(4);
    expect(ended[0]).toMatchObject({
      endReason: "completed",
      seconds: 2,
      qualifiedAt: ended[0].endedAt,
    });
    expect(window.dispatchEvent).toHaveBeenCalledTimes(4);
  });

  it("keeps one cumulative session across pause, resume and seek, excluding paused time and seek distance", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    p.pause();
    const [first, pause] = reports();
    expect(pause.session).toBe(first.session);
    expect(pause.seconds).toBeCloseTo(0.5);
    expect(pause).not.toHaveProperty("endedAt");
    await vi.advanceTimersByTimeAsync(10000);
    await p.play();
    await vi.advanceTimersByTimeAsync(250);
    p.seek(1.5);
    await vi.advanceTimersByTimeAsync(600);
    const all = reports();
    expect(all).toHaveLength(3);
    expect(all[2]).toMatchObject({
      session: first.session,
      startedAt: first.startedAt,
      completed: true,
      seeked: true,
    });
    expect(all[2].seconds).toBeCloseTo(1.25);
    expect(all[2]).not.toHaveProperty("qualifiedAt");
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  it("sends the threshold once, then low-frequency snapshots and final duration", async () => {
    vi.stubGlobal(
      "AudioContext",
      class extends AudioClock {
        decodeAudioData() {
          return Promise.resolve({ duration: 125 });
        }
      },
    );
    const p = new Player();
    const start = Date.now();
    p.replace([{ ...track("long"), duration: 125 }], 0, "album", "report");
    await flush();
    await vi.advanceTimersByTimeAsync(126000);
    const all = reports();
    expect(all).toHaveLength(4);
    expect(all[0]).toMatchObject({ startedAt: start, origin: "report" });
    expect(all[0]).not.toHaveProperty("qualifiedAt");
    expect(all[1].seconds).toBeCloseTo(30);
    expect(all[2].seconds).toBeCloseTo(90);
    expect(all[3]).toMatchObject({
      completed: true,
      seconds: 125,
      endedAt: start + 125000,
    });
    for (const s of all.slice(1)) expect(s.qualifiedAt).toBe(start + 30000);
    expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("does not count cancelled loads or classify a timer stop as a skip", async () => {
    const p = new Player();
    p.replace([track("unused")]);
    p.replace([track("played")]);
    p.timer(1 / 60, false);
    await flush();
    await vi.advanceTimersByTimeAsync(1200);
    expect(reports().every((s) => s.url === "/api/tracks/played/played")).toBe(
      true,
    );
    expect(reports().at(-1)).toMatchObject({
      endReason: "timer",
      completed: false,
    });
  });

  it("keeps full listening reports after a rejected update without resending a reduced payload", async () => {
    const p = new Player();
    p.replace([track("a"), track("b")], 0, "album", "artist");
    await vi.advanceTimersByTimeAsync(500);
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'json: unknown field "client"' }), {
        status: 400,
      }),
    );
    await vi.advanceTimersByTimeAsync(10000);
    const all = reports();
    expect(all.map((s) => [s.url, s.completed])).toEqual([
      ["/api/tracks/a/played", false],
      ["/api/tracks/a/played", true],
      ["/api/tracks/b/played", false],
      ["/api/tracks/b/played", true],
    ]);
    for (const s of all)
      expect(s).toMatchObject({
        session: expect.any(String),
        runId: s.session,
        client: "web",
        origin: "artist",
        startedAt: expect.any(Number),
      });
    expect(all[1].trigger).toBe("manual");
    expect(all[3].trigger).toBe("auto");
    expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("refreshes the library only when the server confirms a counted play", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await vi.advanceTimersByTimeAsync(500);
    vi.mocked(fetch).mockResolvedValueOnce(
      response({ ok: true, counted: false }),
    );
    await vi.advanceTimersByTimeAsync(1700);
    expect(reports().at(-1)).toMatchObject({ completed: true, seconds: 2 });
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  it("sends one Remote Play start with its queue origin and surfaces a rejection", async () => {
    const p = new Player();
    p.state.remote = true;
    const error = 'json: unknown field "origin"';
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ error }, { status: 400 }))
      .mockResolvedValueOnce(response(speaker()));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await p.startRemote(["remote"], 0, "track", "smartPlaylist");
    } finally {
      log.mockRestore();
    }
    const writes = vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(writes).toEqual([
      expect.objectContaining({
        action: "start",
        ids: ["remote"],
        origin: "smartPlaylist",
      }),
    ]);
    expect(p.state.error).toBe(error);
    expect(reports()).toEqual([]);
  });
});

describe("listening lifecycle", () => {
  function listener(name: string) {
    const item = vi
      .mocked(window.addEventListener)
      .mock.calls.find(([event]) => event === name);
    if (typeof item?.[1] !== "function") throw new Error("Missing listener");
    return item[1];
  }

  it.each([20, 40])(
    "restores a %ss pass on reload without duplicate qualification or stored credentials",
    async (seconds) => {
      vi.stubGlobal(
        "AudioContext",
        class extends AudioClock {
          decodeAudioData() {
            return Promise.resolve({ duration: 120 });
          }
        },
      );
      save("preferences", {
        ...defaults,
        api: "https://first.invalid",
        token: "private-value",
      });
      const p = new Player();
      p.replace([{ ...track("a"), duration: 120 }], 0, "album", "artist");
      const start = Date.now();
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      listener("pagehide")({ persisted: false } as PageTransitionEvent);
      const stored = sessionStorage.getItem("harmonia.listening") ?? "";
      expect(stored).toContain(reports()[0].session);
      expect(stored).not.toContain("first.invalid");
      expect(stored).not.toContain("private-value");
      save("preferences", { ...load("preferences", defaults), language: "en" });
      const restored = new Player();
      expect(restored.state.position).toBeCloseTo(seconds);
      expect(restored.state.playing).toBe(false);
      await restored.play();
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      restored.pause();
      await flush();
      expect(new Set(reports().map((s) => s.session)).size).toBe(1);
      expect(reports().at(-1)).toMatchObject({
        seconds: seconds * 2,
        qualifiedAt: start + 30000,
        origin: "artist",
        seeked: false,
      });
      expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["index", "position", "revision", "id", "scope"])(
    "rejects saved listening history with an inconsistent %s",
    async (field) => {
      const p = new Player();
      p.replace([track("a")]);
      await vi.advanceTimersByTimeAsync(550);
      p.pause();
      const saved = JSON.parse(
        String(sessionStorage.getItem("harmonia.listening")),
      );
      if (field === "id") saved.pass.track.id = "different";
      else saved[field] = "different";
      sessionStorage.setItem("harmonia.listening", JSON.stringify(saved));
      const restored = new Player();
      await restored.play();
      await vi.advanceTimersByTimeAsync(400);
      expect(reports().at(-1).session).not.toBe(reports()[0].session);
      expect(reports().at(-1).seconds).toBeLessThan(0.5);
    },
  );

  it.each(["token", "api"])(
    "cancels a preloaded track after a different tab changes the %s",
    async (field) => {
      save("preferences", {
        ...defaults,
        token: "one",
        api: "https://first.invalid",
      });
      const p = new Player();
      p.replace([track("a"), track("b")], 0, "album", "home");
      await vi.advanceTimersByTimeAsync(300);
      expect(starts).toHaveLength(2);
      const oldValue = localStorage.getItem("harmonia.preferences");
      const oldScope = load("preferences", defaults).playbackScope;
      save("preferences", { ...load("preferences", defaults), [field]: "new" });
      expect(load("preferences", defaults).playbackScope).not.toBe(oldScope);
      vi.mocked(fetch).mockClear();
      listener("storage")({
        key: "harmonia.preferences",
        oldValue,
      } as StorageEvent);
      await vi.advanceTimersByTimeAsync(5000);
      expect(p.state.playing).toBe(false);
      expect(p.state.queue).toEqual([]);
      expect(new Player().state.queue).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([408, 429, 502])(
    "recovers a transient HTTP %s response without a browser online event",
    async (status) => {
      const p = new Player();
      p.replace([track("a")]);
      await vi.advanceTimersByTimeAsync(500);
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response("Unavailable", { status }),
      );
      await vi.advanceTimersByTimeAsync(1600);
      expect(reports()).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(5000);
      expect(reports()).toHaveLength(3);
      expect(reports()[2]).toEqual(reports()[1]);
      expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
    },
  );

  it("bounds automatic retries and allows a later successful write to drain pending reports", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await vi.advanceTimersByTimeAsync(400);
    const online = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(180000);
    expect(reports()).toHaveLength(5);
    if (!online) throw new Error("Missing default fetch");
    vi.mocked(fetch).mockImplementation(online);
    p.replace([track("b")]);
    await vi.advanceTimersByTimeAsync(400);
    expect(reports()).toHaveLength(7);
    expect(reports().at(-1)).toEqual(reports()[1]);
  });

  it("never retries validation failures as transient failures", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await vi.advanceTimersByTimeAsync(500);
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "invalid" }), { status: 400 }),
    );
    await vi.advanceTimersByTimeAsync(10000);
    listener("online")(new Event("online"));
    await flush();
    expect(reports()).toHaveLength(2);
  });

  it("treats next at the end of the queue as pause and preserves the same session", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await vi.advanceTimersByTimeAsync(500);
    p.next();
    expect(p.state.playing).toBe(false);
    expect(reports().at(-1)).not.toHaveProperty("endReason");
    await p.play();
    await vi.advanceTimersByTimeAsync(1600);
    expect(reports().at(-1)).toMatchObject({
      seconds: 2,
      session: reports()[0].session,
      endReason: "completed",
    });
  });

  it("resumes a timed-out pass with the same session instead of counting it twice", async () => {
    const p = new Player();
    p.replace([track("a")]);
    p.timer(1 / 60, false);
    await vi.advanceTimersByTimeAsync(1200);
    expect(reports().at(-1).endReason).toBe("timer");
    await p.play();
    await vi.advanceTimersByTimeAsync(1100);
    expect(new Set(reports().map((s) => s.session)).size).toBe(1);
    expect(reports().at(-1)).toMatchObject({
      seconds: 2,
      endReason: "completed",
    });
  });

  it("replays only the latest cumulative update when the connection returns", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await flush();
    vi.mocked(fetch).mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(2200);
    expect(reports()).toHaveLength(2);
    vi.mocked(fetch).mockResolvedValue(response({ ok: true, counted: true }));
    listener("online")(new Event("online"));
    await flush();
    expect(reports()).toHaveLength(3);
    expect(reports().at(-1)).toEqual(reports()[1]);
    expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("does not forward pending reports to another account or server", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await flush();
    vi.mocked(fetch).mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(300);
    p.changingServer();
    await flush();
    expect(reports().at(-1).endReason).toBe("stopped");
    vi.mocked(fetch).mockClear();
    save("preferences", { ...defaults, token: "new account" });
    listener("online")(new Event("online"));
    save("preferences", { ...defaults, api: "https://second.invalid" });
    listener("online")(new Event("online"));
    await flush();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends a final keepalive update on page exit but does not end a suspended page", async () => {
    const p = new Player();
    p.replace([track("a")]);
    await vi.advanceTimersByTimeAsync(450);
    const hide = listener("pagehide");
    hide({ persisted: true } as PageTransitionEvent);
    expect(reports().at(-1)).not.toHaveProperty("endedAt");
    hide({ persisted: false } as PageTransitionEvent);
    expect(reports().at(-1)).toMatchObject({
      endReason: "unknown",
      session: reports()[0].session,
    });
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.keepalive).toBe(true);
  });
});
