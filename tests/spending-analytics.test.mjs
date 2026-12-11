import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { projectTransactions } from "../analytics.js";
import { countLocalDays, getDateRange, shiftDays, toLocalDateInput } from "../date-ranges.js";
import { createHistoryIndex, selectHistory } from "../history.js";
import { selectSpendingAnalytics } from "../spending-analytics.js";

const local = (y, month, d, h = 0) => new Date(y, month - 1, d, h);
const now = local(2024, 3, 12, 15);
const stamp = (...date) => local(...date).toISOString();
const entry = (amount, createdAt, iscreditAmount = false) => ({ amount, createdAt, iscreditAmount });
const partition = (entries, extra = []) => ({
    name: "Home",
    expenses: [{ expenseName: "Groceries", expenseDetails: [{ subDetailName: "Market", subDetailList: entries }, ...extra] }]
});
const indexFor = (...partitions) => createHistoryIndex(projectTransactions(partitions));
const fixture = indexFor(
    partition([
        entry(.1, stamp(2024, 3, 1)), entry(.2, stamp(2024, 3, 1, 23)),
        entry(.6, stamp(2024, 3, 12)), entry(.7, stamp(2024, 3, 3), true),
        entry(1.75), entry(.25, "unrecognized"), entry(12, stamp(2024, 3, 13)),
        entry(.1, stamp(2024, 2, 1))
    ], [{ subDetailName: "Market", subDetailList: [entry(.3, stamp(2024, 3, 11))] }]),
    partition([entry(.4, stamp(2024, 3, 1))])
);

test("dated spending metrics agree exactly with the equivalent History selection", () => {
    const result = selectSpendingAnalytics(fixture, { period: "month" }, now);
    const history = selectHistory(fixture, { period: "custom", from: "2024-03-01", through: "2024-03-12" }, now);
    assert.deepEqual(result.summary, history.summary);
    assert.equal(result.summary.totalRecordedSpending, 1.6);
    assert.equal(result.summary.totalRecordedCredits, .7);
    assert.equal(result.summary.largestSpend.key, "0/0/0/2");
    assert.equal(result.dailyAverage, 1.6 / 12);
    assert.equal(result.recordedDays, 3);
    assert.equal(result.daysWithoutRecords, 9);
    assert.equal(result.highestDay.amount, .7);
    assert.equal(result.trend.points.length, 12);
    assert.equal(result.trend.points[1].amount, 0);
    assert.equal(result.trend.points.at(-1).end, +local(2024, 3, 13));
});

test("breakdowns keep duplicate sibling and cross-partition names distinct", () => {
    const select = level => selectSpendingAnalytics(fixture, { period: "month", level }, now);
    assert.deepEqual(select("partition").breakdown.map(row => [row.key, row.totalRecordedSpending]), [["0", 1.2], ["1", .4]]);
    assert.deepEqual(select("expense").breakdown.map(row => [row.key, row.totalRecordedSpending]), [["0/0", 1.2], ["1/0", .4]]);
    assert.deepEqual(select("subDetail").breakdown.map(row => [row.key, row.totalRecordedSpending]),
        [["0/0/0", .9], ["1/0/0", .4], ["0/0/1", .3]]);
    assert.equal(select("subDetail").breakdownRemainder(new Set(["0/0/0"])), .7);
    const filters = { period: "month", partition: "0", expense: "0/0", subDetail: "0/0/1" };
    assert.equal(selectSpendingAnalytics(fixture, filters, now).summary.totalRecordedSpending, .3);
    assert.equal(selectHistory(fixture, { ...filters, type: "spend" }, now).summary.totalRecordedSpending, .3);
});

test("all-recorded keeps undated and future-dated rows in totals but not in timed metrics", () => {
    const result = selectSpendingAnalytics(fixture, { period: "all" }, now);
    assert.deepEqual(result.summary, selectHistory(fixture, {}, now).summary);
    assert.equal(result.summary.totalRecordedSpending, 15.7);
    assert.equal(result.datedSpending, 1.7);
    assert.deepEqual(result.undated, { count: 2, amount: 2, invalid: 1 });
    assert.equal(result.futureSpends, 1);
    assert.equal(result.dailyAverage, null);
    assert.equal(result.daysWithoutRecords, null);
    assert.equal(result.comparison, null);
    const emptyTrend = selectSpendingAnalytics(indexFor(partition([entry(20)])), { period: "all" }, now);
    assert.equal(emptyTrend.highestDay, null);
    assert.equal(emptyTrend.trend.points.length, 0);
});

test("daily, Monday weekly and monthly points respect partial boundaries and exact decimal totals", () => {
    const query = { period: "custom", from: "2024-02-29", through: "2024-03-31" };
    const by = aggregation => selectSpendingAnalytics(fixture, { ...query, aggregation }, now).trend;
    assert.equal(by("day").points.length, 13);
    assert.equal(by("day").points[1].amount, .7);
    assert.deepEqual(by("week").points.map(point => [toLocalDateInput(point.start), point.amount, point.count]),
        [["2024-02-29", .7, 3], ["2024-03-04", 0, 0], ["2024-03-11", .9, 2]]);
    assert.deepEqual(by("month").points.map(point => [toLocalDateInput(point.start), point.amount]),
        [["2024-02-29", 0], ["2024-03-01", 1.6]]);
});

test("preset browsing handles year transitions, Monday starts and leap months", () => {
    assert.deepEqual(getDateRange("year", { now, offset: -1 }), { start: +local(2023, 1, 1), end: +local(2024, 1, 1) });
    const february = getDateRange("previous-month", { now });
    assert.equal(countLocalDays(february.start, february.end), 29);
    assert.equal(getDateRange("week", { now, offset: -1 }).start, +local(2024, 3, 4));
    assert.equal(getDateRange("month", { now: local(2024, 1, 5), offset: -1 }).start, +local(2023, 12, 1));
    assert.equal(getDateRange("custom", { from: "2023-02-29", through: "2023-03-01" }), null);
});

test("a chart point and exact largest-spend handoff use the same selection as History", () => {
    const result = selectSpendingAnalytics(fixture, {}, now);
    for (const point of result.trend.points) {
        const filters = {
            period: "custom", type: "spend", from: toLocalDateInput(point.start),
            through: toLocalDateInput(shiftDays(point.end, -1))
        };
        const history = selectHistory(fixture, filters, now);
        assert.equal(history.summary.totalRecordedSpending, point.amount);
        assert.equal(history.summary.spendCount, point.count);
    }
    const exact = selectHistory(fixture, { transactionKey: result.summary.largestSpend.key, type: "spend" }, now);
    assert.equal(exact.matches.length, 1);
    assert.equal(exact.matches[0].transaction, result.summary.largestSpend);
});

test("ongoing comparisons use equal elapsed day counts and explain shorter predecessors with exact ranges", () => {
    const today = local(2024, 3, 31, 12);
    const sample = indexFor(partition([entry(.3, stamp(2024, 3, 1)), entry(1, stamp(2024, 3, 30)), entry(.1, stamp(2024, 2, 1))]));
    const { comparison, summary, elapsedDays } = selectSpendingAnalytics(sample, {}, today);
    assert.equal(elapsedDays, 31);
    assert.equal(summary.totalRecordedSpending, 1.3);
    assert.equal(countLocalDays(comparison.current.start, comparison.current.end), 29);
    assert.equal(countLocalDays(comparison.prior.start, comparison.prior.end), 29);
    assert.equal(comparison.difference, .2);
    assert.equal(comparison.currentAmount, .3);
    assert.equal(comparison.previousAmount, .1);
    assert.equal(comparison.hasRecordedActivity, true);
    const completed = selectSpendingAnalytics(sample, { period: "previous-month" }, today).comparison;
    assert.equal(countLocalDays(completed.prior.start, completed.prior.end), 31);
});

test("empty periods, zero baselines, future-only ranges and zero-valued recorded spending are distinct", () => {
    const noRecords = selectSpendingAnalytics([], {}, now);
    assert.equal(noRecords.dailyAverage, 0);
    assert.equal(noRecords.daysWithoutRecords, 12);
    assert.equal(noRecords.highestDay, null);
    assert.equal(noRecords.comparison.percent, null);
    assert.equal(noRecords.comparison.hasRecordedActivity, false);
    const datedZero = indexFor(partition([entry(0, stamp(2024, 3, 1)), entry(2, stamp(2024, 2, 1), true)]));
    const result = selectSpendingAnalytics(datedZero, {}, now);
    assert.equal(result.recordedDays, 1);
    assert.equal(result.highestDay.amount, 0);
    assert.equal(result.comparison.percent, null);
    assert.equal(result.comparison.hasRecordedActivity, true);
    const future = selectSpendingAnalytics(datedZero, { period: "custom", from: "2024-03-20", through: "2024-03-30" }, now);
    assert.equal(future.trend.points.length, 0);
    assert.equal(future.dailyAverage, null);
    assert.equal(future.invalidRange, false);
    assert.equal(selectSpendingAnalytics(datedZero, { period: "custom", from: "2024-03-30", through: "2024-03-01" }, now).invalidRange, true);
});

test("local midnight and spring/fall DST preserve date membership and daily denominators", () => {
    const script = `
        import assert from "node:assert/strict";
        import { projectTransactions } from "./analytics.js";
        import { createHistoryIndex } from "./history.js";
        import { selectSpendingAnalytics } from "./spending-analytics.js";
        const rows = [
            ["2024-03-10T04:59:59.999Z", 30],
            ["2024-03-10T05:00:00.000Z", 1],
            ["2024-03-11T03:59:59.999Z", 2],
            ["2024-11-03T05:20:00.000Z", 4],
            ["2024-11-03T06:20:00.000Z", 8]
        ].map(([createdAt, amount]) => ({ createdAt, amount }));
        const index = createHistoryIndex(projectTransactions([{expenses:[{expenseDetails:[{subDetailList:rows}]}]}]));
        for (const [from, through, amounts] of [
            ["2024-03-09", "2024-03-11", [30, 3, 0]],
            ["2024-11-02", "2024-11-04", [0, 12, 0]]
        ]) {
            const result = selectSpendingAnalytics(index, {period:"custom", from, through}, new Date(2024, 11, 1));
            assert.equal(result.elapsedDays, 3);
            assert.deepEqual(result.trend.points.map(p => p.amount), amounts);
        }
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: new URL("..", import.meta.url), env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8"
    });
    assert.equal(run.status, 0, run.stderr);
});

test("10,000 entries remain immutable and long spans produce bounded chart geometry", () => {
    const source = Object.freeze(Array.from({ length: 10000 }, (_, i) => Object.freeze(entry(.01,
        stamp(1924 + i % 100, 1, 1 + i % 28), i % 5 === 0))));
    const index = indexFor(partition(source));
    const before = JSON.stringify(index);
    const result = selectSpendingAnalytics(index, { period: "all" }, now);
    assert.equal(result.summary.totalRecordedSpending, 80);
    assert.equal(result.summary.totalRecordedCredits, 20);
    assert.ok(result.trend.points.length <= 60);
    assert.equal(result.trend.label, "Multi-month");
    assert.equal(result.trend.points.reduce((sum, point) => sum + point.count, 0), 8000);
    assert.equal(JSON.stringify(index), before);
    assert.equal(source.length, 10000);
});
