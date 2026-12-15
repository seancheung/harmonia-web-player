import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { en, type TextKey, zh } from "./i18n";
import type { Track } from "./model";
import { TrackDetails } from "./track-details";

let language: "en" | "zh";
vi.mock("./context", () => ({
  useApp: () => ({
    prefs: { language },
    lib: { sources: [] },
    t: (key: TextKey) => (language === "zh" ? zh : en)[key],
  }),
}));
vi.mock("./components", () => ({
  Cover: () => null,
  Modal: ({ children }: { children: ReactNode }) => children,
}));

it.each(["en", "zh"] as const)(
  "shows the localized date favorited or a dash in %s track details",
  (lang) => {
    language = lang;
    const label = (lang === "zh" ? zh : en).favoritedAt;
    const render = (favoritedAt?: number) => {
      const track = {
        path: "song.flac",
        artist: "Artist",
        albumArtist: "Artist",
        genre: "Jazz",
        format: "flac",
        duration: 60,
        favorite: favoritedAt !== undefined,
        favoritedAt,
      } as Track;
      return renderToStaticMarkup(
        <TrackDetails track={track} close={() => {}} />,
      );
    };
    const time = Date.parse("2026-12-14T18:30:00Z");
    const date = new Date(time).toLocaleString(
      lang === "zh" ? "zh-CN" : "en-US",
    );
    expect(render(time)).toContain(`<dt>${label}</dt><dd>${date}</dd>`);
    expect(render()).toContain(`<dt>${label}</dt><dd>—</dd>`);
  },
);
