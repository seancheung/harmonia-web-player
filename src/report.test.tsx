import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { en, type TextKey, zh } from "./i18n";
import { defaults, type Track } from "./model";
import { ReportBody } from "./report";
import {
  localDay,
  monthlyTotals,
  periodFor,
  playable,
  type Report,
  reportPath,
  validPeriod,
} from "./report-model";

vi.mock("./player", () => ({ player: {} }));
vi.mock("./context", () => ({
  useApp: () => ({
    prefs: { ...defaults, language: "en" },
    lib: {},
    isNotInterested: (track: Track) => track.notInterested,
    t: (key: TextKey) => en[key],
  }),
}));
// DialogPresence uses layout effects. This suite only renders closed dialogs.
vi.mock("./dialog-presence", () => ({ DialogPresence: () => null }));

it("uses inclusive civil dates across month and year boundaries", () => {
  expect(localDay(new Date(2024, 2, 1, 0, 1))).toBe("2024-03-01");
  expect(periodFor("week", "2025-01-02")).toEqual({
    from: "2024-12-27",
    to: "2025-01-02",
  });
  expect(periodFor("month", "2024-03-01")).toEqual({
    from: "2024-02-01",
    to: "2024-03-01",
  });
  expect(periodFor("lastMonth", "2024-03-15")).toEqual({
    from: "2024-02-01",
    to: "2024-02-29",
  });
  expect(periodFor("lastMonth", "2025-01-01")).toEqual({
    from: "2024-12-01",
    to: "2024-12-31",
  });
  expect(periodFor("thisMonth", "2025-02-16")).toEqual({
    from: "2025-02-01",
    to: "2025-02-16",
  });
  expect(periodFor("thisYear", "2025-02-16")).toEqual({
    from: "2025-01-01",
    to: "2025-02-16",
  });
  expect(periodFor(2024, "2025-02-16")).toEqual({
    from: "2024-01-01",
    to: "2024-12-31",
  });
});

it("accepts a single day, rejects reversed, missing, future and overlong periods", () => {
  const to = "2025-01-01";
  expect(validPeriod({ from: to, to }, to)).toBe(true);
  expect(validPeriod({ from: "2025-01-02", to }, to)).toBe(false);
  expect(validPeriod({ from: "", to }, to)).toBe(false);
  expect(validPeriod({ from: "2024-10-01", to }, "2024-12-31")).toBe(false);
  expect(validPeriod({ from: "2010-01-01", to }, to)).toBe(false);
});

it("keeps the timezone, album ID and one-day page parameters in distinct cache keys", () => {
  const period = { from: "2026-12-12", to: "2026-12-12" };
  const tz = "America/Los_Angeles";
  const path = reportPath(period, tz);
  expect(path).toBe(
    "/playback-report?from=2026-12-12&to=2026-12-12&tz=America%2FLos_Angeles",
  );
  expect(reportPath(period, tz, { page: 2 })).toBe(
    `${path}&view=history&page=2&pageSize=50`,
  );
  expect(reportPath(period, tz, { albumId: "a+b&c" })).toBe(
    `${path}&view=remaining&albumId=a%2Bb%26c`,
  );
});

it("groups trend data by calendar month, including months without plays", () => {
  const days = [
    { date: "2024-12-30", plays: 2 },
    { date: "2024-12-31", plays: 3 },
    { date: "2025-01-01", plays: 0 },
    { date: "2025-02-01", plays: 4 },
  ];
  expect(monthlyTotals(days)).toEqual([
    { date: "2024-12", plays: 5 },
    { date: "2025-01", plays: 0 },
    { date: "2025-02", plays: 4 },
  ]);
  expect(days[0].plays).toBe(2);
});

it("filters unavailable and skipped tracks while respecting explicit selection and rank order", () => {
  const tracks = [
    { id: "a", missing: true },
    { id: "b" },
    { id: "c", notInterested: true },
    { id: "d" },
  ] as Track[];
  const skip = (track: Track) => !!track.notInterested;
  expect(playable(tracks, skip)).toEqual([tracks[1], tracks[3]]);
  expect(playable(tracks, skip, tracks[0])).toEqual([tracks[1], tracks[3]]);
  expect(playable(tracks, skip, tracks[2])).toEqual(tracks.slice(1));
  expect(playable(tracks, () => false)).toEqual(tracks.slice(1));
});

const zero = { plays: 0, activeDays: 0, tracks: 0, artists: 0, albums: 0 };
const empty: Report = {
  from: "2026-01-01",
  to: "2026-01-01",
  previousFrom: "2025-12-31",
  previousTo: "2025-12-31",
  stats: zero,
  previous: zero,
  comparable: false,
  days: [{ date: "2026-01-01", plays: 0 }],
  hours: Array(24).fill(0),
  weekdays: Array(7).fill(0),
  genres: [],
  decades: [],
  currentStreak: 0,
  longestStreak: 0,
  libraryTracks: 0,
  heardTracks: 0,
  newTracks: 0,
  songs: [],
  artists: [],
  albums: [],
  discoveries: [],
  uncollected: [],
  rediscovered: [],
  rising: [],
  loops: [],
  unfinished: [],
};

it("avoids fake comparisons and empty charts without plays", () => {
  const html = renderToStaticMarkup(
    <ReportBody report={empty} tz="UTC" annual />,
  );
  expect(html).toContain(en.reportEmpty);
  expect(html).not.toContain(en.reportIndependentPlays);
  expect(html).toContain(en.reportPartial);
  expect(html).not.toContain(en.reportCompared);
  expect(html).not.toContain(en.reportHighlights);
  expect(html).not.toContain(en.reportHabits);
  expect(html).not.toContain("NaN");
});

it("groups the busiest day and both streaks above the hourly chart", () => {
  const report = {
    ...empty,
    stats: { ...zero, plays: 1, activeDays: 1, tracks: 1 },
    days: [{ date: empty.from, plays: 1 }],
    currentStreak: 1,
    longestStreak: 1,
  };
  const html = renderToStaticMarkup(
    <ReportBody report={report} tz="UTC" annual={false} />,
  );
  const habits = html.indexOf(en.reportHabits);
  expect(habits).toBeGreaterThan(-1);
  for (const label of [en.reportPeak, en.reportLongest, en.reportCurrent]) {
    expect(html.indexOf(label)).toBeGreaterThan(habits);
    expect(html.lastIndexOf(label)).toBeLessThan(html.indexOf(en.reportHours));
  }
});

it("shows sparse year highlights and track controls without a bulk action row", () => {
  const track = {
    id: "a",
    title: "First song",
    artist: "",
    albumId: "abc",
    favorite: false,
  } as Track;
  const report = {
    ...empty,
    comparable: true,
    stats: { ...zero, plays: 1, activeDays: 1, tracks: 1 },
    days: [{ date: "2026-01-01", plays: 1 }],
    hours: [1, ...Array(23).fill(0)],
    weekdays: [0, 0, 0, 1, 0, 0, 0],
    first: { track, playedAt: Date.parse("2026-01-01T00:15:00Z") },
    songs: [
      {
        track,
        plays: 1,
        days: 1,
        peakDate: "2026-01-01",
        peakPlays: 1,
        gapDays: 0,
        previousPlays: 0,
      },
    ],
    genres: [{ name: "", plays: 1 }],
    decades: [{ name: "", plays: 1 }],
    currentStreak: 1,
    longestStreak: 1,
    libraryTracks: 4,
    heardTracks: 1,
    newTracks: 1,
  };
  const html = renderToStaticMarkup(
    <ReportBody report={report} tz="UTC" annual />,
  );
  const peak = html.indexOf(en.reportPeak);
  expect(peak).toBeGreaterThan(html.indexOf(en.reportHighlights));
  expect(peak).toBeLessThan(html.indexOf(en.reportDaily));
  for (const text of [
    en.reportHighlights,
    en.reportCompared,
    en.reportNoChange,
    en.reportFirst,
    en.unknownGenre,
    en.unknownYear,
    en.reportFavorite,
    "Top 20 tracks",
    "1 play · 1 day",
    "25%",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('class="report-actions"');
  expect(html).not.toContain(en.playAll);
  expect(html).not.toContain("Save as playlist");
  expect(html).not.toContain("NaN");
});

it("keeps total plays visible and shows independent listening ranks and growth", () => {
  const song = {
    track: { id: "a", title: "Looped", artist: "", albumId: "abc" } as Track,
    plays: 14,
    independentPlays: 3,
    previousIndependentPlays: 1,
    previousPlays: 30,
    days: 2,
    peakDate: empty.from,
    peakPlays: 12,
    gapDays: 0,
  };
  const html = renderToStaticMarkup(
    <ReportBody
      report={{
        ...empty,
        comparable: true,
        stats: { ...zero, plays: 14, independentPlays: 3, tracks: 1 },
        previous: { ...zero, plays: 30, independentPlays: 1 },
        days: [{ date: empty.from, plays: 14 }],
        songs: [song],
        rising: [song],
      }}
      tz="UTC"
      annual={false}
    />,
  );
  expect(html).toContain("Top 20 by independent listens");
  expect(html).toContain("Independent listens</dt><dd>3<small>+2</small>");
  expect(html).toContain("3 independent listens · 14 plays · 2 days · +2");
  expect(html).not.toContain("+-16");
});

it("has both translations for report content", () => {
  for (const key of Object.keys(en) as TextKey[]) {
    if (key.startsWith("report")) expect(zh[key], key).not.toBe(en[key]);
  }
});
