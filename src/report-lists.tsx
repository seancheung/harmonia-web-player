import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Heart, Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import { playBrowse } from "./browse-api";
import { Cover, FavoriteButton, IconButton, Menu, Modal } from "./components";
import { useApp } from "./context";
import { DialogPresence } from "./dialog-presence";
import type { TextKey } from "./i18n";
import { formatMembers, type Track } from "./model";
import { usePage } from "./page-cache";
import { player } from "./player";
import { ReportError, useReportText } from "./report-common";
import {
  type Group,
  playable,
  type Play as RecordedPlay,
  type Report,
  reportPath,
  type Song,
} from "./report-model";
import { Select, SelectOption } from "./select";
import { TrackDetails } from "./track-details";

function usePlayTrack() {
  const { prefs, isNotInterested, notice, t } = useApp();
  const skip = (track: Track) =>
    prefs.skipNotInterested && isNotInterested(track);
  return (tracks: Track[], selected: Track, album = false) => {
    const queue = playable(tracks, skip, selected);
    if (!queue.length) return notice(t("noAutoTracks"));
    player.replace(
      queue,
      queue.indexOf(selected),
      album ? "album" : "track",
      "report",
    );
  };
}

function TrackRow({
  track,
  onPlay,
  children,
  rank,
}: {
  track: Track;
  onPlay: () => void;
  children?: ReactNode;
  rank?: number;
}) {
  const { t, setFavorite, lib } = useApp();
  const [details, setDetails] = useState(false);
  const title = track.title || track.filename;
  return (
    <li className="report-row">
      {rank && <span className="report-rank">{rank}</span>}
      <button
        type="button"
        className="track-art"
        disabled={track.missing}
        aria-label={`${t("play")} ${title}`}
        onClick={onPlay}
      >
        <Cover track={track} className={children ? "report-cover-large" : ""} />
        <Play size={16} fill="currentColor" />
      </button>
      <div className="report-copy">
        <button
          type="button"
          className="track-title"
          disabled={track.missing}
          onClick={onPlay}
        >
          {title}
        </button>
        <span>
          {formatMembers(track.artist, lib.tagSeparators, track.artists) ||
            t("unknownArtist")}
        </span>
        {track.missing && <span>{t("missing")}</span>}
        {children}
      </div>
      <FavoriteButton
        label={t(track.favorite ? "reportUnfavorite" : "reportFavorite")}
        active={track.favorite}
        disabled={track.missing}
        onClick={() =>
          void setFavorite(track.id, !track.favorite, track.favorite)
        }
      >
        <Heart size={17} fill={track.favorite ? "currentColor" : "none"} />
      </FavoriteButton>
      <Menu>
        {(close) => (
          <>
            <button
              type="button"
              disabled={track.missing}
              onClick={() => {
                player.add([track], true);
                close();
              }}
            >
              {t("playNext")}
            </button>
            <button
              type="button"
              disabled={track.missing}
              onClick={() => {
                player.add([track]);
                close();
              }}
            >
              {t("addQueue")}
            </button>
            <button
              type="button"
              onClick={() => {
                setDetails(true);
                close();
              }}
            >
              {t("details")}
            </button>
          </>
        )}
      </Menu>
      <DialogPresence>
        {details && (
          <TrackDetails track={track} close={() => setDetails(false)} />
        )}
      </DialogPresence>
    </li>
  );
}

export function DayHistory({
  day,
  tz,
  close,
}: {
  day: string;
  tz: string;
  close: () => void;
}) {
  const [page, setPage] = useState(1);
  const { date, timestamp, count, t } = useReportText();
  const { data, loading, error, refresh } = usePage<{
    items: RecordedPlay[];
    total: number;
  }>(reportPath({ from: day, to: day }, tz, { page }), {
    restoreScroll: false,
  });
  const play = usePlayTrack();
  return (
    <Modal title={date(day, { dateStyle: "full" })} close={close}>
      {loading && <p role="status">{t("loadingLibrary")}</p>}
      {error && <ReportError error={error} retry={refresh} />}
      {data && (
        <>
          <div className="report-line">
            <strong>{count(data.total)}</strong>
            {data.total > 50 && (
              <div className="report-actions">
                <IconButton
                  label={t("previousPage")}
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft size={18} />
                </IconButton>
                {page} / {Math.ceil(data.total / 50)}
                <IconButton
                  label={t("nextPage")}
                  disabled={page * 50 >= data.total}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight size={18} />
                </IconButton>
              </div>
            )}
          </div>
          <ol className="report-list">
            {data.items.map(({ track, playedAt }, i) => (
              <TrackRow
                key={`${playedAt}-${i}`}
                track={track}
                onPlay={() => play([track], track)}
              >
                <time dateTime={new Date(playedAt).toISOString()}>
                  {timestamp(playedAt)}
                </time>
              </TrackRow>
            ))}
          </ol>
        </>
      )}
    </Modal>
  );
}

function AlbumRemainder({
  report,
  tz,
  album,
  close,
}: {
  report: Report;
  tz: string;
  album: Group;
  close: () => void;
}) {
  const { t } = useApp();
  const play = usePlayTrack();
  const { data, loading, error, refresh } = usePage<{ items: Track[] }>(
    reportPath(report, tz, { albumId: album.id }),
    { restoreScroll: false },
  );
  return (
    <Modal
      title={`${album.name || t("unknownAlbum")} · ${t("reportRemaining")}`}
      close={close}
    >
      {loading && <p role="status">{t("loadingLibrary")}</p>}
      {error && <ReportError error={error} retry={refresh} />}
      {data &&
        (data.items.length ? (
          <ol className="report-list">
            {data.items.map((track) => (
              <TrackRow
                key={track.id}
                track={track}
                onPlay={() => play(data.items, track, true)}
              />
            ))}
          </ol>
        ) : (
          <p>{t("allTracksHeard")}</p>
        ))}
    </Modal>
  );
}

const rankings = {
  songs: "tracks",
  artists: "artists",
  albums: "albums",
} as const;
const mixes = {
  discoveries: "reportNew",
  uncollected: "reportUncollected",
  rediscovered: "reportRediscovered",
  rising: "reportRising",
  loops: "reportLoops",
  unfinished: "reportUnfinished",
} as const;
type Chart = keyof typeof rankings | keyof typeof mixes;
// The report API caps each ranked list independently of the collapsed preview.
const reportListLimit = 20;
const hints = {
  songs: "reportSongHint",
  artists: "reportGroupHint",
  albums: "reportAlbumHint",
  discoveries: "reportNewHint",
  uncollected: "reportUncollectedHint",
  rediscovered: "reportRediscoveredHint",
  rising: "reportRisingHint",
  loops: "reportLoopsHint",
  unfinished: "reportUnfinishedHint",
} as const;

function GroupRow({
  group,
  rank,
  chart,
  onRemaining,
}: {
  group: Group;
  rank: number;
  chart: "artists" | "albums" | "unfinished";
  onRemaining: () => void;
}) {
  const { t, count, rankedCount } = useReportText();
  const { notice } = useApp();
  const artist = chart === "artists";
  const params = { section: artist ? "artists" : "albums", detail: group.id };
  const title = group.name || t(artist ? "unknownArtist" : "unknownAlbum");
  return (
    <li className="report-row">
      <span className="report-rank">{rank}</span>
      <Link to="/$section/$detail" params={params} aria-label={title}>
        <Cover
          artwork={group.artwork}
          className={
            artist ? "report-artist" : group.artist ? "report-cover-large" : ""
          }
        />
      </Link>
      <div className="report-copy">
        <Link className="track-title" to="/$section/$detail" params={params}>
          {title}
        </Link>
        {group.artist && <span>{group.artist}</span>}
        <small>
          {rankedCount(group)} ·{" "}
          {artist || group.tracks > group.totalTracks
            ? count(group.tracks, "Track")
            : `${t("reportPlayed")} ${group.tracks}/${group.totalTracks}`}
        </small>
      </div>
      {chart === "unfinished" ? (
        <button type="button" className="secondary" onClick={onRemaining}>
          {t("reportRemaining")} <ChevronRight size={15} />
        </button>
      ) : (
        <IconButton
          label={`${t("play")} ${title}`}
          onClick={() => {
            void playBrowse(
              { ...params, sort: artist ? undefined : "number" },
              artist ? "track" : "album",
              false,
              "report",
            ).catch((err) => notice(t(err.message as TextKey) || err.message));
          }}
        >
          <Play size={16} fill="currentColor" />
        </IconButton>
      )}
    </li>
  );
}

function SongStats({ song, chart }: { song: Song; chart: Chart }) {
  const { date, number, count, rankedCount, t } = useReportText();
  const summary = `${rankedCount(song)} · ${count(song.days, "Day")}`;
  const increase =
    song.independentPlays !== undefined &&
    song.previousIndependentPlays !== undefined
      ? song.independentPlays - song.previousIndependentPlays
      : song.plays - song.previousPlays;
  if (chart === "loops")
    return (
      <small>
        {date(song.peakDate)} · {count(song.peakPlays)}
      </small>
    );
  return (
    <small>
      {summary}
      {chart === "rediscovered" &&
        ` · ${t("reportGap").replace("{n}", number(song.gapDays))}`}
      {chart === "rising" && ` · +${number(increase)}`}
    </small>
  );
}

function ChartList({
  report,
  tz,
  chart,
}: {
  report: Report;
  tz: string;
  chart: Chart;
}) {
  const [expanded, setExpanded] = useState(false);
  const [remaining, setRemaining] = useState<Group>();
  const play = usePlayTrack();
  const { t } = useApp();
  const size = report[chart].length;
  const hasIndependent =
    report.stats.independentPlays !== undefined ||
    report[chart][0]?.independentPlays !== undefined;
  const hint =
    hasIndependent && chart in rankings
      ? "reportIndependentHint"
      : hasIndependent && chart === "rising"
        ? "reportIndependentRisingHint"
        : hints[chart];
  const limit = expanded ? size : 5;
  const tracks =
    chart === "artists" || chart === "albums" || chart === "unfinished"
      ? []
      : report[chart].map((s) => s.track);
  return (
    <>
      <p className="help">{t(hint).replace("{n}", String(reportListLimit))}</p>
      {!size ? (
        <p className="home-empty">{t("reportNoMatches")}</p>
      ) : (
        <ol className="report-list">
          {chart === "artists" || chart === "albums" || chart === "unfinished"
            ? report[chart]
                .slice(0, limit)
                .map((group, i) => (
                  <GroupRow
                    key={group.id}
                    group={group}
                    rank={i + 1}
                    chart={chart}
                    onRemaining={() => setRemaining(group)}
                  />
                ))
            : report[chart].slice(0, limit).map((song, i) => (
                <TrackRow
                  key={song.track.id}
                  rank={i + 1}
                  track={song.track}
                  onPlay={() => play(tracks, song.track)}
                >
                  <SongStats song={song} chart={chart} />
                </TrackRow>
              ))}
        </ol>
      )}
      {size > 5 && (
        <button
          type="button"
          className="subtle full-width"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "reportLess" : "reportListMore")} · {size}
        </button>
      )}
      <DialogPresence>
        {remaining && (
          <AlbumRemainder
            album={remaining}
            report={report}
            tz={tz}
            close={() => setRemaining(undefined)}
          />
        )}
      </DialogPresence>
    </>
  );
}

export function ReportLists({ report, tz }: { report: Report; tz: string }) {
  const { t } = useApp();
  const [top, setTop] = useState<keyof typeof rankings>("songs");
  const available = (Object.keys(mixes) as (keyof typeof mixes)[]).filter(
    (key) => key !== "rising" || report.comparable,
  );
  const [selectedMix, setMix] = useState(
    () => available.find((key) => report[key].length) ?? available[0],
  );
  const mix = available.includes(selectedMix) ? selectedMix : available[0];
  return (
    <div className="report-columns">
      <section>
        <div className="report-line">
          <h2>{t("reportTop")}</h2>
          <div className="report-tabs">
            {(Object.keys(rankings) as (keyof typeof rankings)[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={top === key}
                onClick={() => setTop(key)}
              >
                {t(rankings[key])}
              </button>
            ))}
          </div>
        </div>
        <ChartList key={top} report={report} tz={tz} chart={top} />
      </section>
      <section>
        <div className="report-line">
          <h2>{t("reportMixes")}</h2>
          <Select
            aria-label={t("reportMixes")}
            value={mix}
            onChange={(e) => setMix(e.target.value as keyof typeof mixes)}
          >
            {available.map((key) => (
              <SelectOption key={key} value={key}>
                {t(mixes[key])} · {report[key].length}
              </SelectOption>
            ))}
          </Select>
        </div>
        <ChartList key={mix} report={report} tz={tz} chart={mix} />
      </section>
    </div>
  );
}
