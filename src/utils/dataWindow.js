import { T, getActiveLocale } from "../i18n";

const YEAR_MONTH = /^(\d{4})-(\d{2})(?:-\d{2})?$/;

export function yearMonth(value) {
  const match = typeof value === "string" ? YEAR_MONTH.exec(value) : null;
  if (!match) return null;
  const month = Number(match[2]);
  return month >= 1 && month <= 12 ? `${match[1]}-${match[2]}` : null;
}

function monthStartUtc(month, offset = 0) {
  const [year, monthNumber] = month.split("-").map(Number);
  return Date.UTC(year, monthNumber - 1 + offset, 1);
}

function monthOfUtc(time) {
  const date = new Date(time);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function lastCompletedMonth(now = new Date()) {
  return monthOfUtc(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
}

function formatMonth(month) {
  return new Intl.DateTimeFormat(getActiveLocale(), {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(monthStartUtc(month)));
}

function formatDay(time) {
  return new Intl.DateTimeFormat(getActiveLocale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(time));
}

export function describeDataWindow({
  start,
  end,
  completedAt,
  endYear,
  estimatedCpiMonths = [],
  now = new Date(),
}) {
  const first = yearMonth(start);
  const last = yearMonth(end);
  if (!first || !last || first > last) return null;

  const latest = lastCompletedMonth(now);
  const requestedEnd = Number.isInteger(endYear) ? `${endYear}-12` : null;
  const newestUsable = requestedEnd && requestedEnd < latest ? requestedEnd : latest;
  const ranAt = typeof completedAt === "string" ? Date.parse(completedAt) : NaN;
  const ranBeforeNewestEnded = !Number.isFinite(ranAt) || ranAt < monthStartUtc(newestUsable, 1);
  const outdated = last < newestUsable && ranBeforeNewestEnded;

  const [firstYear, firstMonth] = first.split("-").map(Number);
  const [lastYear, lastMonth] = last.split("-").map(Number);
  const count = (lastYear - firstYear) * 12 + (lastMonth - firstMonth) + 1;

  let outdatedMessage;
  if (outdated) {
    outdatedMessage = Number.isFinite(ranAt)
      ? T.common.dataWindowOutdated.replace("{ranOn}", formatDay(ranAt))
      : T.common.dataWindowOutdatedUnknownRun;
  }

  return {
    range: `${formatMonth(first)} – ${formatMonth(last)}`,
    months: `${count.toLocaleString(getActiveLocale())} ${
      count === 1 ? T.common.month : T.common.months
    }`,
    outdated,
    outdatedMessage,
    estimatedCpiMessage: estimatedCpiMonths.length
      ? T.common.dataWindowEstimatedCpi.replace(
          "{months}",
          estimatedCpiMonths.map(formatMonth).join(", ")
        )
      : undefined,
  };
}
