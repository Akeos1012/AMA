import React, { useMemo, useState } from "react";
import "./ActivityCalendar.css";

const TIME_ZONE = "Asia/Manila";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "YYYY-MM-DD" of an instant in Philippine time. */
export function manilaDateKey(value) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function formatTime(value) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatLongDate(value) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: TIME_ZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

const KIND_LABELS = { due: "Due", opens: "Opens" };

/**
 * Month calendar of dated items.
 * events: [{ id, title, at (ISO string), kind: "due" | "opens", detail?, href? }]
 */
export default function ActivityCalendar({ events, now = new Date(), emptyMessage }) {
  const todayKey = manilaDateKey(now);
  const [month, setMonth] = useState(() => {
    const [year, monthNumber] = todayKey.split("-").map(Number);
    return { year, month: monthNumber - 1 };
  });

  const eventsByDay = useMemo(() => {
    const grouped = new Map();
    [...events]
      .filter((event) => event.at && !Number.isNaN(new Date(event.at).getTime()))
      .sort((left, right) => new Date(left.at) - new Date(right.at))
      .forEach((event) => {
        const key = manilaDateKey(event.at);
        grouped.set(key, [...(grouped.get(key) ?? []), event]);
      });
    return grouped;
  }, [events]);

  const firstWeekday = new Date(Date.UTC(month.year, month.month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(month.year, month.month + 1, 0)).getUTCDate();
  const cells = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];
  while (cells.length % 7) cells.push(null);

  const monthLabel = new Intl.DateTimeFormat("en-PH", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(month.year, month.month, 1)));

  const shiftMonth = (offset) =>
    setMonth((current) => {
      const date = new Date(Date.UTC(current.year, current.month + offset, 1));
      return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
    });

  const upcoming = [...events]
    .filter((event) => event.kind === "due" && new Date(event.at) >= now)
    .sort((left, right) => new Date(left.at) - new Date(right.at))
    .slice(0, 8);

  return (
    <div className="activity-calendar">
      <div className="activity-calendar-toolbar">
        <button type="button" className="secondary-button" onClick={() => shiftMonth(-1)} aria-label="Previous month">
          ‹
        </button>
        <h4 aria-live="polite">{monthLabel}</h4>
        <button type="button" className="secondary-button" onClick={() => shiftMonth(1)} aria-label="Next month">
          ›
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            const [year, monthNumber] = todayKey.split("-").map(Number);
            setMonth({ year, month: monthNumber - 1 });
          }}
        >
          Today
        </button>
      </div>

      <div className="activity-calendar-grid" role="grid" aria-label={monthLabel}>
        {WEEKDAYS.map((day) => (
          <div className="activity-calendar-weekday" role="columnheader" key={day}>
            {day}
          </div>
        ))}
        {cells.map((day, index) => {
          if (!day) return <div className="activity-calendar-cell empty" key={`empty-${index}`} />;
          const key = `${month.year}-${String(month.month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const dayEvents = eventsByDay.get(key) ?? [];
          return (
            <div
              className={`activity-calendar-cell${key === todayKey ? " today" : ""}`}
              role="gridcell"
              aria-label={`${monthLabel.split(" ")[0]} ${day}${dayEvents.length ? `, ${dayEvents.length} item${dayEvents.length === 1 ? "" : "s"}` : ""}`}
              key={key}
            >
              <span className="activity-calendar-day">{day}</span>
              {dayEvents.map((event) => {
                const content = (
                  <>
                    <strong>{KIND_LABELS[event.kind] ?? event.kind}</strong> {formatTime(event.at)} · {event.title}
                  </>
                );
                return event.href ? (
                  <a className={`activity-calendar-event ${event.kind}`} href={event.href} key={`${event.id}-${event.kind}`} title={event.detail || event.title}>
                    {content}
                  </a>
                ) : (
                  <span className={`activity-calendar-event ${event.kind}`} key={`${event.id}-${event.kind}`} title={event.detail || event.title}>
                    {content}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>

      <section className="activity-calendar-upcoming" aria-labelledby="activity-calendar-upcoming-title">
        <h4 id="activity-calendar-upcoming-title">Upcoming due dates</h4>
        {upcoming.length ? (
          <ul>
            {upcoming.map((event) => (
              <li key={`${event.id}-upcoming`}>
                <span className="activity-calendar-upcoming-date">
                  {formatLongDate(event.at)} · {formatTime(event.at)}
                </span>
                <span>{event.title}</span>
                {event.detail && <small>{event.detail}</small>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="activity-calendar-empty">{emptyMessage || "Nothing is due soon."}</p>
        )}
      </section>
    </div>
  );
}
