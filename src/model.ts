export interface Source {
  folderTimes?: Record<string, { modifiedAt: number; createdAt: number }>;
  id: string;
  name: string;
  path: string;
  keep: string[];
  ignore: string[];
  error: string;
}
export interface Artwork {
  url: string;
  revision: string;
}
export interface Track {
  artwork?: Artwork | null;
  albumArtwork?: Artwork | null;
  modifiedAt?: number;
  createdAt?: number;
  id: string;
  sourceId: string;
  path: string;
  filename: string;
  folder: string;
  title: string;
  artist: string;
  artists?: { id: string; name: string }[];
  album: string;
  albumArtist: string;
  albumArtists?: { id: string; name: string }[];
  albumId: string;
  genre: string;
  year: number;
  disc: number;
  number: number;
  duration: number;
  bitrate: number;
  sampleRate: number;
  format: string;
  addedAt: number;
  modified: number;
  size: number;
  revision: string;
  favorite: boolean;
  favoritedAt?: number;
  notInterested?: boolean;
  playCount: number;
  independentPlayCount?: number;
  lastPlayed: number;
  missing: boolean;
  cover: string;
  hasCover?: boolean;
  artworkRevision?: string;
  lyrics: string;
  tags: Record<string, string[]>;
  trackGain: number | null;
  albumGain: number | null;
  trackPeak: number | null;
  albumPeak: number | null;
}
export interface Rule {
  mode?: "all" | "any";
  rules?: Rule[];
  field?: string;
  op?: string;
  value?: string | number | boolean;
  sourceId?: string;
  recursive?: boolean;
}
export interface Playlist {
  id: string;
  name: string;
  smart: boolean;
  trackLimit?: number;
  rule?: Rule;
  sort: string;
  desc: boolean;
  tracks: string[];
}
export interface Conversion {
  formats?: string[];
  format: string;
  bitrateOp: string;
  bitrate: number;
  sampleRateOp: string;
  sampleRate: number;
  codec: string;
  outputBitrate: number;
  outputSampleRate: number;
}
export interface RuleSet {
  id: string;
  name: string;
  rules: Conversion[];
}
export interface Library {
  notInterestedIds?: string[];
  sources: Source[];
  playlists: Playlist[];
  ruleSets: RuleSet[];
  cacheLimit: number;
  tagSeparators?: string;
}
export interface Capabilities {
  formats: string[];
  outputs: string[];
  bitrates: number[];
  sampleRates: number[];
  ffprobe: boolean;
  remotePlay: boolean;
  remotePlayProtocols: string[];
  remotePlayMaxOutputs: number;
}
export interface RemoteAudioParameters {
  output: "remote";
  ruleSet: string;
  gain: string;
  preamp: number;
  protect: boolean;
}
export interface Preferences {
  language: "en" | "zh";
  theme: "light" | "dark" | "system";
  accent: string;
  background: string;
  foreground: string;
  glass: boolean;
  glassBlur: number;
  glassOpacity: number;
  glassPopups: boolean;
  skipNotInterested: boolean;
  waveform: boolean;
  gain: "off" | "track" | "album" | "auto";
  preamp: number;
  protect: boolean;
  ruleSet: string;
  failure: "skip" | "stop";
  api: string;
  token: string;
  playbackScope?: string;
}
export const defaults: Preferences = {
  language: "zh",
  theme: "system",
  accent: "#e5534b",
  background: "",
  foreground: "",
  glass: true,
  glassBlur: 20,
  glassOpacity: 80,
  glassPopups: false,
  skipNotInterested: true,
  waveform: false,
  gain: "off",
  preamp: 0,
  protect: true,
  ruleSet: "",
  failure: "skip",
  api: "",
  token: "",
};
export function load<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(`harmonia.${key}`);
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}
export function randomID() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

// A random connection marker lets a tab verify its saved progress without
// putting credentials or a token digest in session storage, including on HTTP.
export function playbackScope() {
  const prefs = load("preferences", defaults);
  if (!prefs.api && !prefs.token) return "default";
  if (!prefs.playbackScope) {
    try {
      save("preferences", prefs);
      return load("preferences", defaults).playbackScope;
    } catch {
      return undefined;
    }
  }
  return prefs.playbackScope;
}

export function save(key: string, value: unknown) {
  if (key === "preferences") {
    const next = value as Preferences;
    const old = load("preferences", defaults);
    value = {
      ...next,
      playbackScope:
        old.api === next.api && old.token === next.token && old.playbackScope
          ? old.playbackScope
          : randomID(),
    };
  }
  localStorage.setItem(`harmonia.${key}`, JSON.stringify(value));
}
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  keepalive = false,
): Promise<T> {
  const p = load("preferences", defaults);
  const res = await fetch(`${p.api}/api${path}`, {
    method,
    signal,
    keepalive,
    headers: {
      "Content-Type": "application/json",
      ...(p.token ? { Authorization: `Bearer ${p.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const invalidResponse = p.api
    ? "apiInvalidResponse"
    : "apiServerUnconfigured";
  if (res.headers?.get("Content-Type")?.includes("text/html"))
    throw new ApiError(invalidResponse, res.status);
  const data = await res.json().catch(() => {
    throw new ApiError(invalidResponse, res.status);
  });
  if (!res.ok) {
    throw new ApiError(data?.error || `HTTP ${res.status}`, res.status);
  }
  return data;
}
export function fetchCapabilities() {
  return api<Capabilities>("/capabilities");
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const index = Math.max(0, unit);
  const value = bytes / 1024 ** index;
  return `${Number(value.toFixed(index === 0 ? 0 : 2))} ${units[index]}`;
}

export function artworkURL(artwork?: Artwork | null) {
  if (!artwork?.url.startsWith("/api/artwork/")) return "";
  const p = load("preferences", defaults);
  const query = new URLSearchParams({ token: p.token });
  return `${p.api}${artwork.url}?${query}`;
}
export function mediaURL(
  t: Track,
  type = "stream",
  extra: Record<string, string> = {},
) {
  const p = load("preferences", defaults);
  if (type === "cover") return artworkURL(t.artwork);

  const q = new URLSearchParams({
    token: p.token,
    ruleSet: p.ruleSet,
    v: t.revision,
    ...extra,
  });
  return `${p.api}/api/tracks/${t.id}/${type}?${q}`;
}
export function audioInfoURL(
  track: Track,
  remote: boolean,
  parameters?: RemoteAudioParameters,
) {
  if (track.missing) return "";
  if (!remote) return mediaURL(track, "audio-info");
  if (parameters?.output !== "remote") return "";
  return mediaURL(track, "audio-info", {
    output: parameters.output,
    ruleSet: parameters.ruleSet,
    gain: parameters.gain,
    preamp: String(parameters.preamp),
    protect: String(parameters.protect),
  });
}
export const splitMembers = (text: string, extra = "") => [
  ...new Set(
    Array.from(text, (char) => (extra.includes(char) ? ";" : char))
      .join("")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
export function formatMembers(
  text: string,
  extra = "",
  references?: { name: string }[],
) {
  return (
    references?.length
      ? references.map((member) => member.name)
      : splitMembers(text, extra)
  ).join(" / ");
}
export function matches(t: Track, r: Rule): boolean {
  if (r.mode) {
    return r.mode === "all"
      ? (r.rules || []).every((c) => matches(t, c))
      : (r.rules || []).some((c) => matches(t, c));
  }
  if (r.field === "path" && r.op !== "isEmpty" && r.op !== "isNotEmpty") {
    const path = (t.path || "").replace(/\\/g, "/").toLowerCase();
    const query = String(r.value ?? "")
      .replace(/\\/g, "/")
      .toLowerCase();
    switch (r.op) {
      case "contains":
        return path.includes(query);
      case "notContains":
        return !path.includes(query);
      case "eq":
        return path === query;
      case "ne":
        return path !== query;
      default:
        return false;
    }
  }
  if (r.field?.startsWith("tag:")) {
    const values = t.tags?.[r.field.slice(4)] || [];
    if (r.op === "isEmpty" || r.op === "isNotEmpty") {
      const empty = values.every((value) => !value.trim());
      return r.op === "isEmpty" ? empty : !empty;
    }
    const negative = r.op === "ne" || r.op === "notContains";
    const op =
      r.op === "ne" ? "eq" : r.op === "notContains" ? "contains" : r.op;
    const found = values.some((value) =>
      matches(
        { ...t, title: value },
        { ...r, field: "title", op, value: String(r.value ?? "") },
      ),
    );
    return negative ? !found : found;
  }
  const actual =
    r.field === "bpm"
      ? ["bpm", "tbpm", "tempo"]
          .flatMap((key) => t.tags?.[key] || [])
          .map((value) => Number(value.trim()))
          .find((n) => Number.isFinite(n) && n > 0)
      : r.field === "key"
        ? ["initialkey", "initial_key", "tkey", "key"]
            .flatMap((key) => t.tags?.[key] || [])
            .map((value) => value.trim())
            .find(Boolean) || ""
        : r.field?.startsWith("tag:")
          ? t.tags?.[r.field.slice(4)]
          : (t as unknown as Record<string, unknown>)[r.field || ""];
  if (r.op === "isEmpty" || r.op === "isNotEmpty") {
    const empty =
      actual == null ||
      (typeof actual === "string" && actual.trim() === "") ||
      (typeof actual === "number" && actual === 0 && r.field !== "playCount");
    return r.op === "isEmpty" ? empty : !empty;
  }
  if (r.field === "bpm" && actual === undefined) return r.op === "ne";
  const a = typeof actual === "string" ? actual.toLowerCase() : (actual ?? "");
  const b =
    typeof actual === "number"
      ? Number(r.value)
      : typeof r.value === "string"
        ? r.value.toLowerCase()
        : (r.value ?? "");
  switch (r.op) {
    case "contains":
      return String(a).includes(String(b));
    case "notContains":
      return !String(a).includes(String(b));
    case "eq":
      return a === b;
    case "ne":
      return a !== b;
    case "gt":
      return a > b;
    case "gte":
      return a >= b;
    case "lt":
      return a < b;
    case "lte":
      return a <= b;
    default:
      return false;
  }
}
export function sortTracks(tracks: Track[], field = "addedAt", desc = true) {
  return [...tracks].sort((a, b) => {
    for (const f of [
      ...new Set([field, "artist", "album", "disc", "number", "title"]),
    ]) {
      const av = (a as unknown as Record<string, string | number>)[f],
        bv = (b as unknown as Record<string, string | number>)[f];
      const am = av === "" || av == null || (av === 0 && f !== "playCount"),
        bm = bv === "" || bv == null || (bv === 0 && f !== "playCount");
      if (am !== bm) return am ? 1 : -1;
      if (am && bm) continue;
      const c =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).toLowerCase().localeCompare(String(bv).toLowerCase());
      if (c) return f === field && desc ? -c : c;
    }
    return a.id.localeCompare(b.id);
  });
}
export function replayGain(
  t: Track,
  p: Preferences,
  context: "track" | "album" = "track",
) {
  const requested = p.gain === "auto" ? context : p.gain;
  if (p.gain === "off") return { factor: 1, mode: "off", reason: "off", db: 0 };
  let gain = t.trackGain,
    peak = t.trackPeak,
    mode = "track";
  if (requested === "album" && t.albumGain !== null) {
    gain = t.albumGain;
    peak = t.albumPeak;
    mode = "album";
  }
  if (gain === null || !Number.isFinite(gain))
    return { factor: 1, mode: "off", reason: "missingGain", db: 0 };
  let factor = 10 ** ((gain + p.preamp) / 20);
  if (p.protect && peak !== null && peak > 0)
    factor = Math.min(factor, 1 / peak);
  return {
    factor,
    mode,
    db: 20 * Math.log10(factor),
    reason:
      peak === null || peak <= 0
        ? "missingPeak"
        : mode !== requested
          ? "fallbackGain"
          : "gainActive",
  };
}
export const duration = (seconds: number) =>
  `${Math.floor((seconds || 0) / 60)}:${String(Math.floor((seconds || 0) % 60)).padStart(2, "0")}`;
function neteaseLyricLine(line: string, offset: number) {
  try {
    const { t, c } = JSON.parse(line);
    if (
      !Number.isFinite(t) ||
      t < 0 ||
      !Array.isArray(c) ||
      !c.every((part) => typeof part?.tx === "string")
    )
      return;
    const text = c.map((part) => part.tx).join("");
    if (text.trim()) return { time: t / 1000 + offset, text };
  } catch {
    // An unrecognized metadata line has no display text.
  }
}

export function lyricsLines(text: string) {
  const lines: { time: number | null; text: string }[] = [];
  let offset = 0;
  const offsetMatch = text.match(
    /^[^\S\r\n]*\[offset:([+-]?\d+)\][^\S\r\n]*$/m,
  );
  if (offsetMatch) offset = Number(offsetMatch[1]) / 1000;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("{")) {
      const cue = neteaseLyricLine(trimmed, offset);
      if (cue) lines.push(cue);
      continue;
    }
    if (trimmed.startsWith("<")) continue;
    const times = [...trimmed.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (trimmed.startsWith("[") && times[0]?.index !== 0) continue;
    if (times.length) {
      for (const t of times)
        lines.push({
          time: Number(t[1]) * 60 + Number(t[2]) + offset,
          text: line.replace(/\[[^\]]*\]/g, "").trim(),
        });
    } else if (trimmed) lines.push({ time: null, text: line });
  }
  lines.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  const cues: typeof lines = [];
  for (const line of lines) {
    const previous = cues.at(-1);
    if (line.time !== null && previous?.time === line.time)
      previous.text += `\n${line.text}`;
    else cues.push(line);
  }
  return cues;
}

export type PlaylistFilter = "all" | "normal" | "smart";

export async function fetchPlaylists(
  type: PlaylistFilter = "all",
): Promise<Playlist[]> {
  const response = await api<{ playlists: Playlist[] }>(
    `/playlists?type=${type}`,
  );
  return response.playlists;
}
