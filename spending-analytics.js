import { getSpendingBreakdown, subtractRecordedAmounts, summarizeTransactions } from "./analytics.js";
import { countLocalDays, getDateRange, shiftDays, startOfLocalDay, startOfMonth } from "./date-ranges.js";
import { filterHistoryRows } from "./history.js";

const transactions = rows => rows.map(row => row.transaction);
const monthDistance = (start, end) => {
    const first = new Date(start);
    const last = new Date(end);
    return (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth();
};

function datedSpendingByDay(rows) {
    const groups = new Map();
    for (const { transaction, instant } of rows) {
        if (transaction.type !== "spend") continue;
        const day = startOfLocalDay(instant);
        if (!groups.has(day)) groups.set(day, []);
        groups.get(day).push(transaction);
    }
    return groups;
}

// Cap the number of plotted points. Weekly buckets start on Monday, and
// partial first/last buckets keep the exact bounds of the selected range.
function createBuckets(range, aggregation) {
    const days = countLocalDays(range.start, range.end);
    const unit = aggregation === "auto" ? days <= 31 ? "day" : days <= 150 ? "week" : "month" : aggregation;
    const suitable = unit === "day" && days > 62 ? days <= 400 ? "week" : "month"
        : unit === "week" && days > 400 ? "month" : unit;
    const monthsPerPoint = Math.max(1, Math.ceil((monthDistance(range.start, range.end) + 1) / 60));
    const buckets = [];
    for (let start = range.start; start < range.end;) {
        const boundary = suitable === "day" ? shiftDays(start, 1)
            : suitable === "week" ? shiftDays(start, 7 - (new Date(start).getDay() + 6) % 7)
            : startOfMonth(start, monthsPerPoint);
        const end = Math.min(boundary, range.end);
        if (!Number.isFinite(end) || end <= start) break;
        buckets.push({ start, end, entries: [] });
        start = end;
    }
    const label = suitable === "day" ? "Daily" : suitable === "week" ? "Weekly"
        : monthsPerPoint === 1 ? "Monthly" : "Multi-month";
    return { buckets, label, unit: suitable };
}

function spendingTrend(range, byDay, aggregation) {
    if (!range) return { points: [], label: "", unit: null };
    const { buckets, label, unit } = createBuckets(range, aggregation);
    let index = 0;
    for (const [day, entries] of [...byDay].sort(([a], [b]) => a - b)) {
        while (index < buckets.length && day >= buckets[index].end) index++;
        if (index < buckets.length && day >= buckets[index].start) {
            for (const entry of entries) buckets[index].entries.push(entry);
        }
    }
    const points = buckets.map(({ entries, ...dates }) => ({
        ...dates,
        amount: summarizeTransactions(entries).totalRecordedSpending,
        count: entries.length
    }));
    return { points, label, unit };
}

function comparePeriods(index, filters, period, offset, now, original, elapsed) {
    if (!elapsed) return null;
    const ongoing = elapsed.end < original.end || elapsed.end === getDateRange("today", { now }).end;
    let prior = period === "custom"
        ? { start: shiftDays(original.start, -countLocalDays(elapsed.start, elapsed.end)), end: original.start }
        : getDateRange(period, { now, offset: offset - 1 });
    if (!prior || !Number.isFinite(prior.start)) return null;
    let current = elapsed;
    if (ongoing) {
        const days = Math.min(countLocalDays(elapsed.start, elapsed.end), countLocalDays(prior.start, prior.end));
        current = { ...current, end: shiftDays(current.start, days) };
        prior = { ...prior, end: shiftDays(prior.start, days) };
    }
    const recorded = range => filterHistoryRows(index, filters, now, range).matches;
    const currentRows = recorded(current);
    const previousRows = recorded(prior);
    const currentAmount = summarizeTransactions(transactions(currentRows)).totalRecordedSpending;
    const previousAmount = summarizeTransactions(transactions(previousRows)).totalRecordedSpending;
    const difference = subtractRecordedAmounts(currentAmount, previousAmount);
    const percent = previousAmount > 0 ? difference / previousAmount * 100 : null;
    return {
        current, prior, currentAmount, previousAmount, difference, equalElapsed: ongoing,
        percent: Number.isFinite(percent) ? percent : null,
        hasRecordedActivity: currentRows.length > 0 && previousRows.length > 0
    };
}

// All-recorded totals include usable spend and credit rows regardless of date.
// Dated periods include only selected local dates through the end of today.
export function selectSpendingAnalytics(index, filters = {}, now = new Date()) {
    const { period = "month", offset = 0, aggregation = "auto", level = "partition", from, through } = filters;
    const scope = { partition: filters.partition, expense: filters.expense, subDetail: filters.subDetail };
    const rows = filterHistoryRows(index, scope, now).matches;
    const undatedRows = rows.filter(row => !Number.isFinite(row.instant));
    const tomorrow = getDateRange("today", { now }).end;
    const requested = period === "all" ? null : getDateRange(period, { now, from, through, offset });
    const invalidRange = period !== "all" && !requested;
    const range = requested?.start < tomorrow
        ? { start: requested.start, end: Math.min(requested.end, tomorrow) } : null;
    const filtered = period === "all" ? rows : range ? filterHistoryRows(rows, {}, now, range).matches : [];
    const summary = summarizeTransactions(transactions(filtered));
    const undated = summarizeTransactions(transactions(undatedRows));
    const invalidUndatedSpends = undatedRows.filter(({ transaction }) =>
        transaction.type === "spend" && transaction.dateStatus === "invalid").length;
    const futureSpends = period === "all" ? rows.filter(({ transaction, instant }) =>
        transaction.type === "spend" && instant >= tomorrow).length : 0;
    const datedRows = filtered.filter(({ instant }) => Number.isFinite(instant) && instant < tomorrow);
    const byDay = datedSpendingByDay(datedRows);
    let highestDay = null;
    let mostActiveDay = null;
    let chartRange = range;
    let first = Infinity;
    let last = -Infinity;
    for (const [day, entries] of byDay) {
        first = Math.min(first, day);
        last = Math.max(last, day);
        const amount = summarizeTransactions(entries).totalRecordedSpending;
        const daily = { start: day, end: shiftDays(day, 1), amount, count: entries.length };
        if (!highestDay || amount > highestDay.amount || (amount === highestDay.amount && day < highestDay.start)) {
            highestDay = daily;
        }
        if (!mostActiveDay || daily.count > mostActiveDay.count || (daily.count === mostActiveDay.count && day < mostActiveDay.start)) {
            mostActiveDay = daily;
        }
    }
    if (period === "all" && highestDay) chartRange = { start: first, end: shiftDays(last, 1) };
    const elapsedDays = range ? countLocalDays(range.start, range.end) : null;
    const breakdown = getSpendingBreakdown(transactions(filtered), level)
        .sort((a, b) => b.totalRecordedSpending - a.totalRecordedSpending);
    return {
        requested, range, invalidRange, summary,
        undated: { count: undated.undatedSpendCount, amount: undated.undatedSpendAmount, invalid: invalidUndatedSpends },
        futureSpends,
        datedSpending: summarizeTransactions(transactions(datedRows)).totalRecordedSpending,
        breakdown,
        breakdownRemainder: topKeys => summarizeTransactions(transactions(filtered.filter(({ transaction }) =>
            transaction.type === "spend" && !topKeys.has(transaction[level].key)))).totalRecordedSpending,
        trend: spendingTrend(chartRange, byDay, aggregation),
        highestDay, mostActiveDay,
        recordedDays: byDay.size,
        elapsedDays,
        daysWithoutRecords: elapsedDays === null ? null : elapsedDays - byDay.size,
        dailyAverage: elapsedDays === null ? null : summary.totalRecordedSpending / elapsedDays,
        comparison: comparePeriods(index, scope, period, offset, now, requested, range)
    };
}
