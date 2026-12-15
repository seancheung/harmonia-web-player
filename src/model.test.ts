import { describe, expect, it } from "vitest";
import { validateRule } from "./components";
import {
  audioInfoURL,
  defaults,
  lyricsLines,
  matches,
  mediaURL,
  replayGain,
  sortTracks,
  splitMembers,
  type Track,
} from "./model";
import { trackColumnValue } from "./track-columns";

it("splits configured literal separators while preserving semicolons", () => {
  expect(splitMembers("Rock/Pop; Jazz", "/")).toEqual(["Rock", "Pop", "Jazz"]);
  expect(splitMembers("AC/DC; Rock")).toEqual(["AC/DC", "Rock"]);
  expect(splitMembers("A/B、C; A", "/、")).toEqual(["A", "B", "C"]);
  expect(splitMembers("A]B-C", "]-")).toEqual(["A", "B", "C"]);
});

const makeTrack = (patch: Partial<Track>): Track =>
  ({
    id: "t",
    title: "",
    artist: "",
    album: "",
    genre: "",
    year: 0,
    disc: 0,
    number: 0,
    addedAt: 1,
    playCount: 0,
    favorite: false,
    trackGain: null,
    albumGain: null,
    trackPeak: null,
    albumPeak: null,
    ...patch,
  }) as Track;
describe("library rules", () => {
  it("matches inclusive boundaries and nested OR groups", () => {
    const rule = {
      mode: "any" as const,
      rules: [
        {
          mode: "all" as const,
          rules: [
            { field: "genre", op: "contains", value: "Jazz" },
            { field: "year", op: "gte", value: 2020 },
          ],
        },
        { field: "favorite", op: "eq", value: true },
      ],
    };
    expect(matches(makeTrack({ genre: "Jazz; Soul", year: 2020 }), rule)).toBe(
      true,
    );
    expect(matches(makeTrack({ genre: "Jazz", year: 2019 }), rule)).toBe(false);
    expect(matches(makeTrack({ favorite: true }), rule)).toBe(true);
  });
  it("matches file paths with text operators and normalized separators", () => {
    const track = makeTrack({ path: "Albums/Jazz/01.flac" });
    for (const [op, value, expected] of [
      ["contains", "jazz\\01", true],
      ["notContains", "Rock", true],
      ["eq", "albums/jazz/01.flac", true],
      ["ne", "Albums/Jazz", true],
      ["eq", "Albums/Jazz", false],
      ["notContains", "01.flac", false],
    ] as const) {
      expect(matches(track, { field: "path", op, value })).toBe(expected);
    }
  });
  it("rejects empty groups and invalid numeric conditions", () => {
    expect(validateRule({ mode: "all", rules: [] })).toBe(false);
    expect(validateRule({ field: "year", op: "gte", value: "NaN" })).toBe(
      false,
    );
  });
  it("keeps missing values last in both sort directions with stable tie breaks", () => {
    const items = [
      makeTrack({ id: "unknown" }),
      makeTrack({ id: "z", year: 2020, artist: "Z" }),
      makeTrack({ id: "a", year: 2020, artist: "A" }),
    ];
    expect(sortTracks(items, "year", true).map((t) => t.id)).toEqual([
      "a",
      "z",
      "unknown",
    ]);
    expect(sortTracks(items, "year", false).map((t) => t.id)).toEqual([
      "a",
      "z",
      "unknown",
    ]);
  });
  it("keeps tracks outside Favorites at the end when sorting by date favorited", () => {
    const tracks = [
      makeTrack({ id: "plain" }),
      makeTrack({ id: "new", favorite: true, favoritedAt: 2000 }),
      makeTrack({ id: "old", favorite: true, favoritedAt: 1000 }),
    ];
    expect(sortTracks(tracks, "favoritedAt", true).map((t) => t.id)).toEqual([
      "new",
      "old",
      "plain",
    ]);
    expect(sortTracks(tracks, "favoritedAt", false).map((t) => t.id)).toEqual([
      "old",
      "new",
      "plain",
    ]);
    expect(trackColumnValue(tracks[0], "favoritedAt", "en")).toBe("—");
    expect(trackColumnValue(tracks[1], "favoritedAt", "en")).toBe(
      new Date(2000).toLocaleString("en-US"),
    );
  });
});
describe("playback metadata", () => {
  it("uses the remote output and server audio parameters for Remote Play audio info", () => {
    const track = makeTrack({ revision: "r1" });
    const parameters = {
      output: "remote" as const,
      ruleSet: "stereo",
      gain: "track",
      preamp: 2,
      protect: true,
    };
    const current = audioInfoURL(track, true, parameters);
    const query = new URL(current, "http://server").searchParams;
    expect(query.get("output")).toBe("remote");
    expect(query.get("ruleSet")).toBe("stereo");
    expect(query.get("gain")).toBe("track");
    expect(query.get("preamp")).toBe("2");
    expect(query.get("protect")).toBe("true");
    expect(audioInfoURL(track, true)).toBe("");
    expect(audioInfoURL(track, false, parameters)).toBe(
      mediaURL(track, "audio-info"),
    );
  });

  it("resolves automatic gain from playback context and preserves explicit modes", () => {
    const track = makeTrack({
      trackGain: -3,
      albumGain: -6,
      trackPeak: 1,
      albumPeak: 1,
    });
    const prefs = { ...defaults, gain: "auto" as const };
    expect(replayGain(track, prefs, "album").db).toBeCloseTo(-6);
    expect(replayGain(track, prefs, "track").db).toBeCloseTo(-3);
    expect(replayGain(track, prefs, "track").reason).toBe("gainActive");
    expect(
      replayGain(track, { ...prefs, gain: "track" }, "album").db,
    ).toBeCloseTo(-3);
    expect(
      replayGain(makeTrack({ trackGain: -3, trackPeak: 1 }), prefs, "album")
        .reason,
    ).toBe("fallbackGain");
    expect(replayGain(makeTrack({}), prefs, "album").factor).toBe(1);
  });
  it("falls back to track gain and limits amplitude using peaks", () => {
    const result = replayGain(makeTrack({ trackGain: 6, trackPeak: 0.9 }), {
      ...defaults,
      gain: "album",
    });
    expect(result.mode).toBe("track");
    expect(result.factor).toBeCloseTo(1 / 0.9);
    expect(
      replayGain(makeTrack({}), { ...defaults, gain: "track", preamp: 10 })
        .factor,
    ).toBe(1);
  });
  it("groups translations at equal timestamps in source order while keeping untimed lines separate", () => {
    expect(
      lyricsLines(
        "[00:02][00:12]Hello\n[00:03]Next\n[00:02.00]你好\n[00:02]Bonjour\nFirst note\nSecond note",
      ),
    ).toEqual([
      { time: 2, text: "Hello\n你好\nBonjour" },
      { time: 3, text: "Next" },
      { time: 12, text: "Hello" },
      { time: null, text: "First note" },
      { time: null, text: "Second note" },
    ]);
  });
  it("parses multiple lyric timestamps and offsets without inventing timestamps", () => {
    expect(
      lyricsLines("[offset:100]\n[00:01.20][00:03.00]Hello\nPlain text"),
    ).toEqual([
      { time: 1.3, text: "Hello" },
      { time: 3.1, text: "Hello" },
      { time: null, text: "Plain text" },
    ]);
  });
  it("renders timed NetEase credits as text and skips unsupported records", () => {
    const lyrics = [
      ' {"t":0,"c":[{"tx":"作词: "},{"tx":"刘志宏","li":"https://example.com/cover.jpg","or":"orpheus://artist/1"}]}',
      '{"t":1250,"c":[{"tx":"作曲: "},{"tx":"甲"},{"tx":"/"},{"tx":"乙"}]}',
      "[00:01.25]同一时间",
      '{"other":"[offset:9000][00:30]"}',
      '{"t":"1000","c":[{"tx":"invalid"}]}',
      '{"t":1000,"c":[{"li":"image"}]}',
      '{"t":2000,"c":[{"tx":" "}]}',
      "{bad JSON",
      "[3000,500](3000,500,0)word",
      "[offset:250]",
      "普通歌词",
    ].join("\n");
    expect(lyricsLines(lyrics)).toEqual([
      { time: 0.25, text: "作词: 刘志宏" },
      { time: 1.5, text: "作曲: 甲/乙\n同一时间" },
      { time: null, text: "普通歌词" },
    ]);
  });
});

it("filters BPM aliases numerically, keys as text, and excludes text case-insensitively", () => {
  const track = makeTrack({
    tags: { tbpm: ["128.5"], initial_key: ["F#m"] },
    artist: "Artist One; Artist Two",
  });
  expect(matches(track, { field: "bpm", op: "gt", value: 120 })).toBe(true);
  expect(matches(track, { field: "key", op: "eq", value: "f#m" })).toBe(true);
  expect(
    matches(track, { field: "artist", op: "notContains", value: "ONE" }),
  ).toBe(false);
  expect(matches(track, { field: "key", op: "notContains", value: "8A" })).toBe(
    true,
  );
  expect(matches(makeTrack({}), { field: "bpm", op: "lt", value: 120 })).toBe(
    false,
  );
  expect(
    matches(makeTrack({}), { field: "key", op: "notContains", value: "8A" }),
  ).toBe(true);
  expect(validateRule({ field: "bpm", op: "gte", value: "invalid" })).toBe(
    false,
  );
});

it("matches empty conditions without requiring a value", () => {
  for (const [field, patch, empty] of [
    ["genre", { genre: "  " }, true],
    ["genre", { genre: "Jazz" }, false],
    ["year", { year: 0 }, true],
    ["playCount", { playCount: 0 }, false],
    ["favorite", { favorite: false }, false],
    ["path", { path: "" }, true],
    ["bpm", { tags: {} }, true],
    ["tag:comment", { tags: {} }, true],
  ] as const) {
    const rule = { field, op: "isEmpty" };
    expect(validateRule(rule)).toBe(true);
    expect(matches(makeTrack(patch), rule)).toBe(empty);
    expect(matches(makeTrack(patch), { ...rule, op: "isNotEmpty" })).toBe(
      !empty,
    );
  }
});

it("matches unified tag arrays with any-positive and none-negative semantics", () => {
  const item = makeTrack({
    tags: {
      mood: ["Calm", "Happy"],
      blank: ["  "],
      bpm: ["bad", "128"],
      initialkey: ["", "F#m"],
    },
  });
  expect(matches(item, { field: "tag:mood", op: "eq", value: "happy" })).toBe(
    true,
  );
  expect(matches(item, { field: "tag:mood", op: "ne", value: "happy" })).toBe(
    false,
  );
  expect(
    matches(item, { field: "tag:mood", op: "notContains", value: "alm" }),
  ).toBe(false);
  expect(matches(item, { field: "tag:absent", op: "ne", value: "happy" })).toBe(
    true,
  );
  expect(matches(item, { field: "tag:blank", op: "isEmpty" })).toBe(true);
  expect(matches(item, { field: "bpm", op: "eq", value: 128 })).toBe(true);
  expect(matches(item, { field: "key", op: "eq", value: "F#m" })).toBe(true);
});

it("uses supplied content URLs without per-track artwork requests", () => {
  const artwork = { url: "/api/artwork/shared", revision: "shared" };
  const first = makeTrack({
    id: "one",
    albumId: "album",
    artwork,
    revision: "audio-v1",
  });
  const second = makeTrack({
    ...first,
    id: "two",
    albumId: "other",
    revision: "audio-v2",
  });
  expect(mediaURL(first, "cover")).toBe(
    mediaURL(second, "cover", { ruleSet: "mobile" }),
  );
  expect(mediaURL(first, "cover")).toContain("/api/artwork/shared?");
  expect(mediaURL(first, "cover")).not.toContain("ruleSet");
  expect(
    mediaURL(
      {
        ...first,
        artwork: { url: "/api/artwork/changed", revision: "changed" },
      },
      "cover",
    ),
  ).not.toBe(mediaURL(first, "cover"));
  expect(mediaURL({ ...first, artwork: null }, "cover")).toBe("");
  expect(
    mediaURL(
      { ...first, artwork: undefined, hasCover: true, artworkRevision: "old" },
      "cover",
    ),
  ).toBe("");
  expect(mediaURL(first)).toContain("/tracks/one/stream?");
});
