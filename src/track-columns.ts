import type { TextKey } from "./i18n";
import { formatBytes, formatMembers, type Track } from "./model";

export const trackColumns = [
  { id: "albumArtist", label: "albumArtist" },
  { id: "genre", label: "genre" },
  { id: "format", label: "audioFormat" },
  { id: "bitrate", label: "audioBitrate" },
  { id: "sampleRate", label: "audioSampleRate" },
  { id: "playCount", label: "playCount" },
  { id: "addedAt", label: "addedAt" },
  { id: "favoritedAt", label: "favoritedAt" },
  { id: "lastPlayed", label: "lastPlayed" },
  { id: "size", label: "fileSize" },
] as const satisfies readonly { id: keyof Track; label: TextKey }[];
export type TrackColumn = (typeof trackColumns)[number]["id"];
export function trackColumnValue(
  track: Track,
  column: TrackColumn,
  language: string,
  separators = "",
) {
  switch (column) {
    case "albumArtist":
    case "genre":
      return formatMembers(track[column], separators) || "—";
    case "addedAt":
    case "favoritedAt":
    case "lastPlayed":
      return track[column]
        ? new Date(track[column]).toLocaleString(
            language === "zh" ? "zh-CN" : "en-US",
          )
        : "—";
    case "size":
      return formatBytes(track.size);
    case "bitrate":
      return track.bitrate ? `${track.bitrate} kbps` : "—";
    case "sampleRate":
      return track.sampleRate ? `${track.sampleRate / 1000} kHz` : "—";
    case "format":
      return track.format.toUpperCase() || "—";
    case "playCount":
      return String(track.playCount);
    default:
      return track[column] || "—";
  }
}
