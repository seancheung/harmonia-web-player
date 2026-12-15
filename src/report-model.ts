import type { Artwork, Track } from "./model";

export type Period = { from: string; to: string };
export type Preset =
  | "week"
  | "month"
  | "thisMonth"
  | "lastMonth"
  | "thisYear"
  | "customRange"
  | number;
type Stats = {
  plays: number;
  independentPlays?: number;
  tracks: number;
  activeDays: number;
  artists: number;
  albums: number;
};
export type Day = { date: string; plays: number };
export type Count = { name: string; plays: number };
export type Song = {
  track: Track;
  plays: number;
  independentPlays?: number;
  days: number;
  previousPlays: number;
  previousIndependentPlays?: number;
  gapDays: number;
  peakDate: string;
  peakPlays: number;
};
export type Group = {
  id: string;
  name: string;
  artist: string;
  artwork?: Artwork | null;
  plays: number;
  independentPlays?: number;
  tracks: number;
  totalTracks: number;
};
export type Play = { track: Track; playedAt: number };
export interface Report extends Period {
  previousFrom: string;
  previousTo: string;
  stats: Stats;
  previous: Stats;
  comparable: boolean;
  days: Day[];
  hours: number[];
  weekdays: number[];
  genres: Count[];
  decades: Count[];
  currentStreak: number;
  longestStreak: number;
  libraryTracks: number;
  heardTracks: number;
  newTracks: number;
  first?: Play | null;
  songs: Song[];
  artists: Group[];
  albums: Group[];
  discoveries: Song[];
  uncollected: Song[];
  rediscovered: Song[];
  rising: Song[];
  loops: Song[];
  unfinished: Group[];
}

export function reportPath(
  { from, to }: Period,
  tz: string,
  view?: { page: number } | { albumId: string },
) {
  const params = new URLSearchParams({ from, to, tz });
  if (view && "page" in view) {
    params.set("view", "history");
    params.set("page", String(view.page));
    params.set("pageSize", "50");
  } else if (view) {
    params.set("view", "remaining");
    params.set("albumId", view.albumId);
  }
  return `/playback-report?${params}`;
}

// Do civil-date arithmetic in UTC after extracting the browser's local day.
// Subtracting 24 hours from a local timestamp can skip a day at a DST change.
export function localDay(date: Date) {
  return day(date.getFullYear(), date.getMonth(), date.getDate());
}
function day(year: number, month: number, date: number) {
  return new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10);
}
export function periodFor(
  preset: Exclude<Preset, "customRange">,
  today: string,
): Period {
  const [year, m, d] = today.split("-").map(Number);
  const month = m - 1;
  switch (preset) {
    case "week":
    case "month":
      return {
        from: day(year, month, d - (preset === "week" ? 6 : 29)),
        to: today,
      };
    case "thisMonth":
      return { from: day(year, month, 1), to: today };
    case "lastMonth":
      return { from: day(year, month - 1, 1), to: day(year, month, 0) };
    case "thisYear":
      return { from: day(year, 0, 1), to: today };
    default:
      return { from: day(preset, 0, 1), to: day(preset, 11, 31) };
  }
}
export function validPeriod({ from, to }: Period, today: string) {
  const count = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  return count >= 1 && count <= 3660 && to <= today;
}
export function monthlyTotals(days: Day[]) {
  const months: Day[] = [];
  for (const day of days) {
    const date = day.date.slice(0, 7);
    const last = months.at(-1);
    if (last?.date === date) last.plays += day.plays;
    else months.push({ date, plays: day.plays });
  }
  return months;
}
export function playable(
  tracks: Track[],
  skip: (track: Track) => boolean,
  selected?: Track,
) {
  return tracks.filter((t) => !t.missing && (t === selected || !skip(t)));
}
