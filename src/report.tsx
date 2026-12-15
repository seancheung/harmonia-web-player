import { Link } from "@tanstack/react-router";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Cover, IconButton, Modal } from "./components";
import { useApp } from "./context";
import { DialogPresence } from "./dialog-presence";
import { LibrarySkeleton } from "./library-skeleton";
import { usePage } from "./page-cache";
import { player } from "./player";
import { ReportError, useReportText } from "./report-common";
import { DayHistory, ReportLists } from "./report-lists";
import {
  type Count,
  type Day,
  localDay,
  monthlyTotals,
  type Period,
  type Preset,
  periodFor,
  type Report,
  reportPath,
  validPeriod,
} from "./report-model";
import { Select, SelectOption } from "./select";
import { ThemeToggle } from "./theme-toggle";
import "./report.css";

function RangeEditor({
  today,
  period,
  apply,
  close,
}: {
  today: string;
  period: Period;
  apply: (range: Period) => void;
  close: () => void;
}) {
  const { t } = useApp();
  const [range, setRange] = useState(period);
  const valid = validPeriod(range, today);
  return (
    <Modal title={t("customRange")} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) apply(range);
        }}
      >
        <label>
          {t("startDate")}
          <input
            type="date"
            required
            max={today}
            value={range.from}
            onChange={(e) => setRange({ ...range, from: e.target.value })}
          />
        </label>
        <label>
          {t("endDate")}
          <input
            type="date"
            required
            min={range.from}
            max={today}
            value={range.to}
            onChange={(e) => setRange({ ...range, to: e.target.value })}
          />
        </label>
        {!valid && (
          <p role="alert" className="help">
            {t("rangeLimit")}
          </p>
        )}
        <footer>
          <button type="button" className="secondary" onClick={close}>
            {t("cancel")}
          </button>
          <button type="submit" className="primary" disabled={!valid}>
            {t("applyPeriod")}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
function useToday() {
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    const update = () => setToday(localDay(new Date()));
    const now = new Date();
    const midnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    );
    const timer = setTimeout(update, midnight.getTime() - now.getTime() + 50);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [today]);
  return today;
}

export default function ReportPage() {
  const { t, date } = useReportText();
  const today = useToday();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [preset, setPreset] = useState<Preset>("month");
  const [custom, setCustom] = useState(() => periodFor("month", today));
  const [editing, setEditing] = useState(false);
  const period = preset === "customRange" ? custom : periodFor(preset, today);
  const path = reportPath(period, tz);
  const { data, loading, error, refresh } = usePage<Report>(path);
  const years = Array.from(
    { length: 10 },
    (_, i) => Number(today.slice(0, 4)) - 1 - i,
  );
  return (
    <>
      <div className="topbar">
        <nav className="breadcrumb" aria-label={t("breadcrumb")}>
          <span>Harmonia</span>
          <ChevronRight size={14} aria-hidden="true" />
          <span aria-current="page">{t("report")}</span>
        </nav>
        <ThemeToggle />
      </div>
      <div className="page-content report-page">
        <header className="page-heading">
          <div>
            <h1>{t("report")}</h1>
            <p>
              {date(period.from)} – {date(period.to)} · {tz}
            </p>
          </div>
          <div className="report-actions">
            <Select
              value={preset}
              aria-label={t("reportPeriod")}
              onChange={(e) => {
                const value = e.target.value;
                if (value === "customRange") setEditing(true);
                else setPreset(Number(value) || (value as Preset));
              }}
            >
              {(
                ["week", "month", "thisMonth", "lastMonth", "thisYear"] as const
              ).map((value) => (
                <SelectOption value={value} key={value}>
                  {t(value)}
                </SelectOption>
              ))}
              {years.map((year) => (
                <SelectOption key={year} value={year}>
                  {year}
                </SelectOption>
              ))}
              <SelectOption value="customRange">
                {t("customRange")}
              </SelectOption>
            </Select>
            <IconButton
              label={t("customRange")}
              onClick={() => setEditing(true)}
            >
              <CalendarDays size={19} />
            </IconButton>
          </div>
        </header>
        <DialogPresence>
          {editing && (
            <RangeEditor
              today={today}
              period={period}
              close={() => setEditing(false)}
              apply={(range) => {
                setCustom(range);
                setPreset("customRange");
                setEditing(false);
              }}
            />
          )}
        </DialogPresence>
        {error && <ReportError error={error} retry={refresh} />}
        {loading && <LibrarySkeleton label={t("loadingLibrary")} />}
        {data && (
          <ReportBody
            key={path}
            report={data}
            tz={tz}
            annual={preset === "thisYear" || typeof preset === "number"}
          />
        )}
        <p className="help">
          {t("reportScope")} {t("recentCount")}
        </p>
      </div>
    </>
  );
}

const metrics = {
  plays: "reportPlays",
  independentPlays: "reportIndependentPlays",
  tracks: "reportTracks",
  activeDays: "activeDays",
  artists: "artists",
  albums: "albums",
} as const;

function Totals({ report }: { report: Report }) {
  const { t, number, date } = useReportText();
  return (
    <section aria-label={t("report")}>
      <dl className="report-totals">
        {(Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => {
          const current = report.stats[key];
          if (current === undefined) return null;
          const previous = report.previous[key];
          const delta = previous === undefined ? undefined : current - previous;
          return (
            <div key={key}>
              <dt>{t(metrics[key])}</dt>
              <dd>
                {number(current)}
                {report.comparable && delta !== undefined && (
                  <small>
                    {delta === 0
                      ? t("reportNoChange")
                      : `${delta > 0 ? "+" : ""}${number(delta)}`}
                  </small>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="help">
        {report.comparable
          ? `${t("reportCompared")} ${date(report.previousFrom)} – ${date(report.previousTo)}`
          : t("reportPartial")}
      </p>
    </section>
  );
}

type ActivityProps = {
  report: Report;
  peak: Day;
  open: (date: string) => void;
};

function YearHighlights({ report, peak, open }: ActivityProps) {
  const { t, date, count, rankedCount, timestamp } = useReportText();
  const first = report.first;
  const artist = report.artists[0];
  return (
    <section>
      <h2>{t("reportHighlights")}</h2>
      <div className="report-highlights">
        {first && (
          <button
            type="button"
            disabled={first.track.missing}
            onClick={() => player.replace([first.track], 0, "track", "report")}
          >
            <Cover track={first.track} />
            <span className="report-copy">
              <span>{t("reportFirst")}</span>
              <strong>{first.track.title || first.track.filename}</strong>
              <span>{timestamp(first.playedAt, true)}</span>
            </span>
          </button>
        )}
        {artist && (
          <Link
            to="/$section/$detail"
            params={{ section: "artists", detail: artist.id }}
          >
            <Cover artwork={artist.artwork} className="report-artist" />
            <span className="report-copy">
              <span>{t("reportArtist")}</span>
              <strong>{artist.name}</strong>
              <small>{rankedCount(artist)}</small>
            </span>
          </Link>
        )}
        <button type="button" onClick={() => open(peak.date)}>
          <CalendarDays size={34} aria-hidden="true" />
          <span className="report-copy">
            <span>{t("reportPeak")}</span>
            <strong>{date(peak.date)}</strong>
            <span>{count(peak.plays)}</span>
          </span>
        </button>
      </div>
    </section>
  );
}

function Calendar({
  days,
  month,
  open,
}: {
  days: Day[];
  month: string;
  open: (day: string) => void;
}) {
  const { date, count, weekdays, t } = useReportText();
  const daily = days.filter((day) => day.date.startsWith(month));
  const max = Math.max(1, ...days.map((day) => day.plays));
  const offset = (new Date(`${month}-01`).getUTCDay() + 6) % 7;
  return (
    <section className="report-calendar" aria-label={t("reportCalendar")}>
      {weekdays().map((day) => (
        <span key={day}>{day}</span>
      ))}
      {daily.map(({ date: value, plays }, i) => {
        const day = Number(value.slice(-2));
        const label = `${date(value)} · ${count(plays)}`;
        return (
          <button
            key={value}
            type="button"
            title={label}
            aria-label={label}
            disabled={!plays}
            style={{
              gridColumnStart:
                i === 0 ? ((day - 1 + offset) % 7) + 1 : undefined,
              background: plays
                ? `color-mix(in srgb, var(--accent) ${10 + 36 * Math.sqrt(plays / max)}%, transparent)`
                : undefined,
            }}
            onClick={() => open(value)}
          >
            {day}
          </button>
        );
      })}
    </section>
  );
}

function Trend({ report, peak, open }: ActivityProps) {
  const { t, date, count } = useReportText();
  const months = monthlyTotals(report.days);
  const [index, setIndex] = useState(months.length - 1);
  const [hover, setHover] = useState<Day>();
  const month = months[index];
  const monthly = report.days.length > 62;
  const points = monthly ? months : report.days;
  const max = Math.max(...points.map((day) => day.plays), 1);
  const format = (value: string) =>
    date(
      value,
      monthly
        ? { month: "short", year: "numeric" }
        : { month: "short", day: "numeric" },
    );
  const label = (day: Day) => `${format(day.date)} · ${count(day.plays)}`;
  return (
    <section className="report-activity">
      <div>
        <div className="report-line">
          <h2>{t(monthly ? "reportMonthly" : "reportDaily")}</h2>
          <span>{hover ? label(hover) : label(monthly ? month : peak)}</span>
        </div>
        <div className="report-bars">
          {points.map((day, i) => (
            <button
              type="button"
              key={day.date}
              aria-label={label(day)}
              title={label(day)}
              onMouseEnter={() => setHover(day)}
              onMouseLeave={() => setHover(undefined)}
              onFocus={() => setHover(day)}
              onBlur={() => setHover(undefined)}
              onClick={() => (monthly ? setIndex(i) : open(day.date))}
              aria-pressed={monthly ? i === index : undefined}
              disabled={!monthly && !day.plays}
            >
              <span style={{ height: `${(100 * day.plays) / max}%` }} />
            </button>
          ))}
        </div>
        <div className="report-line report-axis">
          <span>{format(points[0].date)}</span>
          {points.length > 2 && (
            <span>{format(points[Math.floor(points.length / 2)].date)}</span>
          )}
          {points.length > 1 && (
            <span>{format(points[points.length - 1].date)}</span>
          )}
        </div>
      </div>
      <div>
        <div className="report-line">
          <IconButton
            label={t("reportPrevMonth")}
            disabled={!index}
            onClick={() => setIndex(index - 1)}
          >
            <ChevronLeft size={17} />
          </IconButton>
          <strong>
            {date(month.date, { year: "numeric", month: "long" })}
          </strong>
          <IconButton
            label={t("reportNextMonth")}
            disabled={index === months.length - 1}
            onClick={() => setIndex(index + 1)}
          >
            <ChevronRight size={17} />
          </IconButton>
        </div>
        <Calendar month={month.date} days={report.days} open={open} />
        <p className="help">
          {monthly && t("reportMonthHint")} {t("reportDayHint")}
        </p>
      </div>
    </section>
  );
}

function Frequency({
  title,
  values,
  hint,
}: {
  title: string;
  values: Count[];
  hint?: string;
}) {
  const { t, count } = useReportText();
  const [expanded, setExpanded] = useState(false);
  const max = Math.max(1, ...values.map((value) => value.plays));
  return (
    <div>
      <h3>{title}</h3>
      <ol className="report-frequencies">
        {values
          .slice(0, expanded ? values.length : 7)
          .map(({ name, plays }, i) => (
            <li key={i}>
              <span title={name}>{name}</span>
              <span className="report-fill">
                <span style={{ width: `${(100 * plays) / max}%` }} />
              </span>
              {count(plays)}
            </li>
          ))}
      </ol>
      {values.length > 7 && (
        <button
          type="button"
          className="subtle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "reportLess" : "reportMore")}
        </button>
      )}
      {hint && <p className="help">{hint}</p>}
    </div>
  );
}

function Habits({ report, peak, open }: ActivityProps) {
  const { t, date, count, number, weekdays } = useReportText();
  const labels = weekdays();
  const [hour, setHour] = useState(
    report.hours.indexOf(Math.max(...report.hours)),
  );
  const label = (i: number) =>
    `${i.toString().padStart(2, "0")}:00 · ${count(report.hours[i])}`;
  return (
    <section>
      <h2>{t("reportHabits")}</h2>
      <div className="report-columns report-habit-summary">
        <div className="report-peak">
          <span>{t("reportPeak")}</span>
          <button type="button" onClick={() => open(peak.date)}>
            {date(peak.date)} · {count(peak.plays)} <ChevronRight size={14} />
          </button>
        </div>
        <div className="report-streaks">
          <span>
            {t("reportLongest")} <strong>{number(report.longestStreak)}</strong>
          </span>
          <span>
            {t("reportCurrent")} <strong>{number(report.currentStreak)}</strong>
          </span>
        </div>
      </div>
      <div className="report-columns">
        <div>
          <div className="report-line">
            <h3>{t("reportHours")}</h3>
            <span>{label(hour)}</span>
          </div>
          <div className="report-bars">
            {report.hours.map((plays, i) => (
              <button
                type="button"
                key={i}
                aria-label={label(i)}
                title={label(i)}
                aria-pressed={i === hour}
                onClick={() => setHour(i)}
                onMouseEnter={() => setHour(i)}
                onFocus={() => setHour(i)}
              >
                <span
                  style={{
                    height: `${(100 * plays) / Math.max(...report.hours, 1)}%`,
                  }}
                />
              </button>
            ))}
          </div>
          <div className="report-line report-axis">
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>23</span>
          </div>
        </div>
        <Frequency
          title={t("reportWeekdays")}
          values={report.weekdays.map((plays, i) => ({
            name: labels[i],
            plays,
          }))}
        />
        <Frequency
          title={t("genres")}
          hint={t("reportGenresHint")}
          values={report.genres.map(({ name, plays }) => ({
            name: name || t("unknownGenre"),
            plays,
          }))}
        />
        <Frequency
          title={t("reportDecades")}
          values={report.decades.map(({ name, plays }) => ({
            name: name
              ? t("reportDecade").replace("{n}", name)
              : t("unknownYear"),
            plays,
          }))}
        />
      </div>
    </section>
  );
}

function Exploration({ report }: { report: Report }) {
  const { t, locale, count, number } = useReportText();
  const percent = (share: number) =>
    share.toLocaleString(locale, {
      style: "percent",
      maximumFractionDigits: 1,
    });
  const fresh = report.stats.tracks
    ? report.newTracks / report.stats.tracks
    : 0;
  const coverage = report.libraryTracks
    ? report.heardTracks / report.libraryTracks
    : 0;
  return (
    <div className="report-columns">
      {!!report.stats.tracks && (
        <section>
          <h2>{t("reportExploration")}</h2>
          <div className="report-line">
            <span>{t("reportFirstTime")}</span>
            <strong>
              {count(report.newTracks, "Track")} · {percent(fresh)}
            </strong>
          </div>
          <div className="report-fill">
            <span style={{ width: percentWidth(fresh) }} />
          </div>
          <div className="report-line">
            <span>{t("reportHeardBefore")}</span>
            <strong>
              {count(report.stats.tracks - report.newTracks, "Track")} ·{" "}
              {percent(1 - fresh)}
            </strong>
          </div>
        </section>
      )}
      {!!report.libraryTracks && (
        <section>
          <h2>{t("reportCoverage")}</h2>
          <div className="report-line">
            <span>
              {number(report.heardTracks)} / {number(report.libraryTracks)}
            </span>
            <strong>{percent(coverage)}</strong>
          </div>
          <div className="report-fill">
            <span style={{ width: percentWidth(coverage) }} />
          </div>
          <p className="help">{t("reportCoverageHint")}</p>
        </section>
      )}
    </div>
  );
}
function percentWidth(ratio: number) {
  return `${ratio * 100}%`;
}

export function ReportBody({
  report,
  tz,
  annual,
}: {
  report: Report;
  tz: string;
  annual: boolean;
}) {
  const [day, setDay] = useState<string>();
  const { t } = useApp();
  const peak = report.days.reduce(
    (best, d) => (d.plays > best.plays ? d : best),
    report.days[0],
  );
  return (
    <div className="report-body">
      <Totals report={report} />
      {report.stats.plays > 0 ? (
        <>
          {annual && (
            <YearHighlights report={report} peak={peak} open={setDay} />
          )}
          <Trend report={report} peak={peak} open={setDay} />
          <ReportLists report={report} tz={tz} />
          <Habits report={report} peak={peak} open={setDay} />
        </>
      ) : (
        <div className="home-empty">
          <h2>{t("reportEmpty")}</h2>
          <p>{t("reportEmptyHint")}</p>
        </div>
      )}
      <Exploration report={report} />
      <DialogPresence>
        {day && (
          <DayHistory day={day} tz={tz} close={() => setDay(undefined)} />
        )}
      </DialogPresence>
    </div>
  );
}
