import { summarizeTransactions } from "./analytics.js";
import { isInDateRange, shiftDays, startOfLocalDay, startOfMonth } from "./date-ranges.js";
import { filterHistoryRows } from "./history.js";

// A scope of null means all dates. Pass the Analytics elapsed range for a
// dated scope. Future cells never carry totals, regardless of the scope.
export function selectSpendingCalendar(index, { month, range = null, categories = {} } = {}, now = new Date()) {
    const today = startOfLocalDay(now);
    const start = startOfMonth(month ?? today);
    const end = startOfMonth(start, 1);
    const elapsedEnd = Math.min(end, shiftDays(today, 1), range?.end ?? Infinity);
    const elapsedStart = Math.max(start, range?.start ?? -Infinity);
    const groups = new Map();
    if (elapsedStart < elapsedEnd) {
        const { matches } = filterHistoryRows(index, categories, now, { start: elapsedStart, end: elapsedEnd });
        for (const { transaction, instant } of matches) {
            const day = startOfLocalDay(instant);
            if (!groups.has(day)) groups.set(day, []);
            groups.get(day).push(transaction);
        }
    }

    const days = [];
    let peak = 0;
    for (let day = start; day < end; day = shiftDays(day, 1)) {
        const dates = { start: day, end: shiftDays(day, 1) };
        if (day > today || (range && !isInDateRange(day, range))) {
            days.push({ ...dates, status: day > today ? "future" : "outside" });
            continue;
        }
        const { totalRecordedSpending: spending, totalRecordedCredits: credits, spendCount, creditCount } =
            summarizeTransactions(groups.get(day) ?? []);
        peak = Math.max(peak, spending);
        days.push({ ...dates, status: spending > 0 ? "spending" : "zero", spending, credits, spendCount, creditCount });
    }

    const bands = peak > 0 ? [peak / 4, peak / 2, peak * .75, peak] : [];
    for (const day of days) {
        if (day.status !== "spending") continue;
        day.intensity = bands.findIndex(limit => day.spending <= limit) + 1;
    }
    return { start, end, leading: (new Date(start).getDay() + 6) % 7, today, days, bands };
}
