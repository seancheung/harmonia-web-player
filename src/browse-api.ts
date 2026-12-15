import type { Origin } from "./listening";
import {
  type Artwork,
  api,
  defaults,
  load,
  type Playlist,
  type Rule,
  type Track,
} from "./model";
import { player } from "./player";
export interface BrowseQuery {
  section: string;
  detail?: string;
  preset?: string;
  search?: string;
  rule?: Rule;
  sort?: string;
  desc?: boolean;
  page?: number;
  pageSize?: number;
  albums?: boolean;
  disc?: number;
  recursive?: boolean;
  start?: string;
}
export interface BrowseGroup {
  artwork?: Artwork | null;
  id: string;
  name: string;
  artist: string;
  artists?: { id: string; name: string }[];
  year: number;
  count: number;
  albumCount: number;
  playCount: number;
  independentPlayCount?: number;
  addedAt: number;
  lastAddedAt?: number;
  modifiedAt: number;
  createdAt: number;
  smart: boolean;
  tracks: Track[];
}
export interface BrowsePage {
  artwork?: Artwork | null;
  items: Track[];
  groups: BrowseGroup[];
  folders: string[];
  total: number;
  trackCount: number;
  libraryCount: number;
  heading: string;
  artist: string;
  artists?: { id: string; name: string }[];
  year: number;
  genres?: { id: string; name: string }[];
  cover?: Track;
  discs: number[];
  playlist?: Playlist;
  folderExists: boolean;
}
export interface HomePageData {
  recent: Track[];
  frequent: Track[];
  unheard: Track[];
  artists: BrowseGroup[];
  total: number;
}
export const browsePath = (query: BrowseQuery) =>
  `/browse?query=${encodeURIComponent(JSON.stringify(query))}`;

export function defaultBrowseSort(section: string, detail?: string) {
  if (section === "favorites") return { sort: "favoritedAt", desc: true };
  if (section === "albums")
    return detail
      ? { sort: "number", desc: false }
      : { sort: "lastAddedAt", desc: true };
  if (section === "folders") return { sort: "filename", desc: false };
  if (section === "artists" || (section === "genres" && !detail))
    return { sort: "title", desc: false };
  return { sort: "addedAt", desc: true };
}

export function browseOrigin(query: BrowseQuery, smart = false): Origin {
  if (query.search?.trim()) return "search";
  switch (query.section) {
    case "albums":
      return "album";
    case "artists":
      return "artist";
    case "playlists":
      return smart ? "smartPlaylist" : "playlist";
    case "genres":
      return "genre";
    case "folders":
      return "folder";
    case "favorites":
      return "favorites";
    case "recent":
      return "recent";
    default:
      return "library";
  }
}

export async function playBrowse(
  query: BrowseQuery,
  mode: "album" | "track" = "track",
  shuffled = false,
  origin: Origin = browseOrigin(query),
) {
  const signal = player.beginSelectionLookup();
  try {
    const includeNotInterested =
      load("preferences", defaults).skipNotInterested === false;
    const selection = {
      ...query,
      start: shuffled ? undefined : query.start,
      includeNotInterested: includeNotInterested || undefined,
    };
    const { ids } = await api<{ ids: string[] }>(
      `/queue/query?query=${encodeURIComponent(JSON.stringify(selection))}`,
      "GET",
      undefined,
      signal,
    );
    if (signal.aborted) return;
    if (!ids.length) throw new Error("noAutoTracks");
    if (player.state.remote) {
      const index = shuffled
        ? Math.floor(Math.random() * ids.length)
        : query.start
          ? ids.indexOf(query.start)
          : 0;
      if (index < 0) return;
      if (shuffled && !player.state.shuffle) await player.shuffle();
      if (!signal.aborted) await player.startRemote(ids, index, mode, origin);
      return;
    }
    const items: Track[] = [];
    for (let offset = 0; offset < ids.length; offset += 200) {
      const batch = await api<{ items: Track[] }>(
        "/tracks/resolve",
        "POST",
        {
          ids: ids.slice(offset, offset + 200),
        },
        signal,
      );
      if (signal.aborted) return;
      items.push(...batch.items);
    }
    const tracks = items.filter(
      (track) =>
        !track.missing &&
        (includeNotInterested ||
          !track.notInterested ||
          (!shuffled && track.id === query.start)),
    );
    if (!tracks.length) throw new Error("noAutoTracks");
    const index = shuffled
      ? Math.floor(Math.random() * tracks.length)
      : query.start
        ? tracks.findIndex((track) => track.id === query.start)
        : 0;
    if (index < 0) return;
    if (shuffled && !player.state.shuffle) await player.shuffle();
    if (!signal.aborted) player.replace(tracks, index, mode, origin);
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
