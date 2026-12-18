"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Calendar, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function buildMonthGrid(year: number, monthIndex: number): Array<{ iso: string; day: number } | null> {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const mondayOffset = (first.getUTCDay() + 6) % 7;
  const cells: Array<{ iso: string; day: number } | null> = [];
  for (let i = 0; i < mondayOffset; i += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const mm = String(monthIndex + 1).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    cells.push({ iso: `${year}-${mm}-${dd}`, day });
  }
  return cells;
}

export function DailyCalendarPicker({
  date,
  prevDate,
  nextDate,
  availableDates
}: {
  date: string;
  prevDate: string | null;
  nextDate: string | null;
  availableDates: string[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const initialYear = Number(date.slice(0, 4)) || 2026;
  const initialMonth = Math.max(0, Math.min(11, (Number(date.slice(5, 7)) || 1) - 1));
  const [viewYear, setViewYear] = useState(initialYear);
  const [viewMonth, setViewMonth] = useState(initialMonth);
  const containerRef = useRef<HTMLDivElement>(null);

  const availableSet = useMemo(() => new Set(availableDates), [availableDates]);
  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [open]);

  function stepMonth(delta: number) {
    const d = new Date(Date.UTC(viewYear, viewMonth + delta, 1));
    setViewYear(d.getUTCFullYear());
    setViewMonth(d.getUTCMonth());
  }

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <div className="inline-flex items-center rounded-lg border border-border bg-surface text-sm">
        {prevDate ? (
          <Link
            href={`/dashboard/today?date=${prevDate}`}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>前一天</span>
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground/40">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>前一天</span>
          </span>
        )}

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 border-x border-border px-3 py-1 font-medium text-foreground transition hover:bg-muted/50"
        >
          <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{date}</span>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </button>

        {nextDate ? (
          <Link
            href={`/dashboard/today?date=${nextDate}`}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground transition hover:text-foreground"
          >
            <span>后一天</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground/40">
            <span>后一天</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </span>
        )}
      </div>

      {open && (
        <div className="absolute left-0 top-10 z-30 w-72 rounded-xl border border-border bg-background p-3 shadow-xl">
          <div className="flex items-center justify-between pb-2">
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="上个月"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-sm font-semibold text-foreground">
              {viewYear} 年 {viewMonth + 1} 月
            </span>
            <button
              type="button"
              onClick={() => stepMonth(1)}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="下个月"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>

          <div className="mt-1 grid grid-cols-7 gap-1 text-center text-xs">
            {cells.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} />;
              const hasData = availableSet.has(cell.iso);
              const isCurrent = cell.iso === date;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  disabled={!hasData}
                  onClick={() => {
                    setOpen(false);
                    router.push(`/dashboard/today?date=${cell.iso}` as never);
                  }}
                  className={`relative flex flex-col items-center justify-center rounded-md py-1.5 transition ${
                    isCurrent
                      ? "bg-primary font-semibold text-primary-foreground"
                      : hasData
                        ? "font-medium text-foreground hover:bg-muted"
                        : "cursor-not-allowed text-muted-foreground/35"
                  }`}
                >
                  <span>{cell.day}</span>
                  {hasData && !isCurrent && (
                    <span className="mt-0.5 h-1 w-1 rounded-full bg-emerald-500" />
                  )}
                </button>
              );
            })}
          </div>
          <p className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
            绿点表示已导入日报（共 {availableDates.length} 天可选）
          </p>
        </div>
      )}
    </div>
  );
}

export type PeriodOption = {
  id: string;
  label: string;
  sublabel?: string;
  href: string;
};

export function PeriodListPicker({
  currentId,
  currentLabel,
  prevHref,
  nextHref,
  prevLabel,
  nextLabel,
  options
}: {
  currentId: string;
  currentLabel: string;
  prevHref: string | null;
  nextHref: string | null;
  prevLabel: string;
  nextLabel: string;
  options: PeriodOption[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <div className="inline-flex items-center rounded-lg border border-border bg-surface text-sm">
        {prevHref ? (
          <Link
            href={prevHref as never}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{prevLabel}</span>
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground/40">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{prevLabel}</span>
          </span>
        )}

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 border-x border-border px-3 py-1 font-medium text-foreground transition hover:bg-muted/50"
        >
          <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{currentLabel}</span>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </button>

        {nextHref ? (
          <Link
            href={nextHref as never}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground transition hover:text-foreground"
          >
            <span>{nextLabel}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground/40">
            <span>{nextLabel}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </span>
        )}
      </div>

      {open && (
        <div className="absolute left-0 top-10 z-30 max-h-72 w-64 overflow-y-auto rounded-xl border border-border bg-background p-1.5 shadow-xl">
          {options.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-muted-foreground">暂无可选周期</p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {options.map((opt) => (
                <li key={opt.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      router.push(opt.href as never);
                    }}
                    className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs transition ${
                      opt.id === currentId
                        ? "bg-primary font-semibold text-primary-foreground"
                        : "text-foreground hover:bg-muted"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {opt.sublabel && (
                      <span className={opt.id === currentId ? "opacity-80" : "text-muted-foreground"}>
                        {opt.sublabel}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
