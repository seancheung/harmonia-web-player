import { useApp } from "./context";
import type { TextKey } from "./i18n";

export function useReportText() {
  const { t, prefs } = useApp();
  const locale = prefs.language === "zh" ? "zh-CN" : "en-US";
  const number = (n: number) => n.toLocaleString(locale);
  const count = (
    n: number,
    unit: "Play" | "Day" | "Track" | "Listen" = "Play",
  ) => t(`report${unit}${n === 1 ? "One" : "Many"}`).replace("{n}", number(n));
  const rankedCount = ({
    plays,
    independentPlays,
  }: {
    plays: number;
    independentPlays?: number;
  }) =>
    independentPlays === undefined
      ? count(plays)
      : t("reportRankedCount")
          .replace("{listens}", count(independentPlays, "Listen"))
          .replace("{plays}", count(plays));
  const date = (
    value: string,
    options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
  ) =>
    new Date(value.length === 7 ? `${value}-01` : value).toLocaleDateString(
      locale,
      { ...options, timeZone: "UTC" },
    );
  const timestamp = (time: number, withDate = false) =>
    new Date(time).toLocaleString(locale, {
      ...(withDate && { month: "short", day: "numeric" }),
      timeStyle: withDate ? undefined : "medium",
      ...(withDate && { hour: "numeric", minute: "2-digit" }),
    });
  const weekdays = () =>
    Array.from({ length: 7 }, (_, i) =>
      date(`2024-01-0${i + 1}`, { weekday: "short" }),
    );
  return { t, locale, number, count, rankedCount, date, timestamp, weekdays };
}

export function ReportError({
  error,
  retry,
}: {
  error: string;
  retry: () => void;
}) {
  const { t } = useApp();
  return (
    <div className="error-banner" role="alert">
      <span>{t(error as TextKey) || error}</span>
      <button type="button" className="secondary" onClick={retry}>
        {t("retry")}
      </button>
    </div>
  );
}
