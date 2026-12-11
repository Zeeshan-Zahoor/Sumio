import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { parseBackup } from "../backup.js";
import { projectTransactions } from "../analytics.js";
import { getDateRange, isInDateRange } from "../date-ranges.js";
import { createHistoryIndex, getHistoryCategories, groupHistoryRows, resolveHistoryPath, selectHistory } from "../history.js";

const localDate = (y, month, d, hour = 0) => new Date(y, month - 1, d, hour);
const now = localDate(2026, 12, 11, 13);
const stamp = (day, hour) => localDate(2026, 12, day, hour).toISOString();
const record = (amount, remark, createdAt, iscreditAmount = false) => ({
    amount, remark, ...(createdAt === undefined ? {} : { createdAt }), ...(iscreditAmount ? { iscreditAmount } : {})
});
const detail = entries => ({ subDetailName: "Café", subDetailList: entries, subDetailTotal: 0 });
const expense = (entries, ...others) => ({
    expenseName: "Food", expenseAllocatedAmount: 300, expenseRemainingAmount: 250,
    expenseDetails: [detail(entries), ...others], expenseDetailsTotal: 0
});
const part = expenses => ({ name: "Home", allocatedAmount: 1000, remainingAmount: 900, expenses });
const partitions = [
    part([expense([
        record(0.1, "Morning market", stamp(11, 8)),
        record(0.2, "Market", stamp(10, 9)),
        record(2.55, "Market refund", stamp(11, 10), true),
        record(5.5, "Credited on Fri Dec 11 2026", undefined, true),
        record(4.3, "Wrong date", "2026-02-31T12:00:00Z")
    ], detail([record(0.1, "More market", stamp(11, 8))])), expense([record(7, "Another shop", stamp(10, 14))])]),
    part([expense([record(0.2, "Another market", stamp(9, 11))])])
];
const index = createHistoryIndex(projectTransactions(partitions));
const selected = filters => selectHistory(index, filters, now);
const keys = result => result.matches.map(({ transaction: t }) => t.key);

test("date periods follow device-local midnight, Monday weeks and new year boundaries", () => {
    const sunday = localDate(2027, 1, 3, 23);
    assert.deepEqual(getDateRange("today", { now: sunday }), {
        start: +localDate(2027, 1, 3), end: +localDate(2027, 1, 4)
    });
    assert.deepEqual(getDateRange("week", { now: sunday }), {
        start: +localDate(2026, 12, 28), end: +localDate(2027, 1, 4)
    });
    assert.deepEqual(getDateRange("week", { now: localDate(2027, 1, 4) }), {
        start: +localDate(2027, 1, 4), end: +localDate(2027, 1, 11)
    });
    assert.deepEqual(getDateRange("yesterday", { now: localDate(2027, 1, 1) }), {
        start: +localDate(2026, 12, 31), end: +localDate(2027, 1, 1)
    });
    assert.deepEqual(getDateRange("previous-month", { now: sunday }), {
        start: +localDate(2026, 12, 1), end: +localDate(2027, 1, 1)
    });
    assert.deepEqual(getDateRange("month", { now: sunday }), {
        start: +localDate(2027, 1, 1), end: +localDate(2027, 2, 1)
    });
});

test("custom ranges include both calendar dates and reject rollover or reversed input", () => {
    const range = getDateRange("custom", { from: "2028-02-28", through: "2028-02-29" });
    assert.deepEqual(range, { start: +localDate(2028, 2, 28), end: +localDate(2028, 3, 1) });
    assert.equal(isInDateRange(range.start, range), true);
    assert.equal(isInDateRange(range.start - 1, range), false);
    assert.equal(isInDateRange(range.end - 1, range), true);
    assert.equal(isInDateRange(range.end, range), false);
    assert.equal(isInDateRange(null, getDateRange("custom", { from: "1960-01-01", through: "1990-01-01" })), false);
    for (const [from, through] of [["1900-02-29", "1900-03-01"], ["2028-02-29", "2028-02-28"], ["2028-02-29", ""], ["2028-04-31", "2028-05-02"]]) {
        assert.equal(getDateRange("custom", { from, through }), null);
    }
    const early = getDateRange("custom", { from: "0099-01-01", through: "0099-01-01" });
    assert.equal(new Date(early.start).getFullYear(), 99);
});

test("local days across daylight-saving changes can be 23 or 25 hours", () => {
    const program = `
        import assert from 'node:assert/strict';
        import {getDateRange,isInDateRange} from './date-ranges.js';
        for (const [day,hours] of [['2026-03-08',23],['2026-11-01',25]]) {
            const range = getDateRange('custom',{from:day,through:day});
            assert.equal((range.end-range.start)/3600000,hours);
            assert.equal(new Date(range.end).getHours(),0);
            assert.equal(isInDateRange(range.end-1,range),true);
            assert.equal(isInDateRange(range.end,range),false);
        }`;
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
        cwd: new URL("..", import.meta.url),
        env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8"
    });
    assert.equal(child.status, 0, child.stderr);
});

test("live search combines case-insensitive words across contexts with type, date and category filters", () => {
    const filters = { search: "home FOOD cafe\u0301 MARKET", type: "spend", period: "today",
        partition: "0", expense: "0/0", subDetail: "0/0/1" };
    assert.deepEqual(keys(selected(filters)), ["0/0/1/0"]);
    assert.deepEqual(keys(selected({ ...filters, type: "credit" })), []);
    assert.deepEqual(keys(selected({ ...filters, period: "yesterday" })), []);
    assert.deepEqual(keys(selected({ ...filters, partition: "1" })), []);
    assert.deepEqual(keys(selected({ period: "custom", from: "2026-12-09", through: "2026-12-09" })), ["1/0/0/0"]);
    assert.equal(selected({ period: "custom" }).invalidRange, true);
});

test("duplicate sibling labels and paths stay distinct", () => {
    assert.deepEqual(getHistoryCategories(index, "partition"), [{ key: "0", label: "Home (1)" }, { key: "1", label: "Home (2)" }]);
    assert.deepEqual(getHistoryCategories(index, "expense", "0"), [{ key: "0/0", label: "Food (1)" }, { key: "0/1", label: "Food (2)" }]);
    assert.deepEqual(getHistoryCategories(index, "subDetail", "0/0").map(x => x.label), ["Café (1)", "Café (2)"]);
    assert.equal(resolveHistoryPath(partitions, "0/0/1/0").remark, "More market");
    assert.equal(resolveHistoryPath(partitions, "0/0/1/1"), undefined);
    assert.equal(resolveHistoryPath(partitions, "0/-1/1/0"), undefined);
});

test("date sorts are stable with undated rows last and amount sorting stays global", () => {
    assert.deepEqual(keys(selected({ sort: "newest" })), ["0/0/0/2", "0/0/0/0", "0/0/1/0", "0/1/0/0", "0/0/0/1", "1/0/0/0", "0/0/0/3", "0/0/0/4"]);
    assert.deepEqual(keys(selected({ sort: "oldest" })), ["1/0/0/0", "0/0/0/1", "0/1/0/0", "0/0/0/0", "0/0/1/0", "0/0/0/2", "0/0/0/3", "0/0/0/4"]);
    const highest = selected({ sort: "highest" });
    const lowest = selected({ sort: "lowest" });
    assert.deepEqual(highest.matches.map(x => x.transaction.amount), [7, 5.5, 4.3, 2.55, 0.2, 0.2, 0.1, 0.1]);
    assert.deepEqual(keys(lowest).slice(0, 4), ["0/0/0/0", "0/0/1/0", "0/0/0/1", "1/0/0/0"]);
    assert.deepEqual(groupHistoryRows(highest.matches, highest.byAmount, now), [{ heading: null, rows: highest.matches }]);
    const groups = groupHistoryRows(selected({}).matches, false, now);
    assert.deepEqual(groups.map(x => x.rows.length), [3, 2, 1, 2]);
    assert.deepEqual(groups.map(x => x.heading).filter((_, i) => i !== 2), ["Today", "Yesterday", "Undated"]);
});

test("summaries count only matching individual spends and credits and retain decimal precision", () => {
    const result = selected({ period: "today", partition: "0" });
    assert.equal(result.excludedUndated, 2);
    assert.equal(result.summary.totalRecordedSpending, 0.2);
    assert.equal(result.summary.totalRecordedCredits, 2.55);
    assert.equal(result.summary.spendCount, 2);
    assert.equal(result.summary.creditCount, 1);
    assert.equal(result.summary.averageSpendAmount, 0.1);
    const undated = selected({ period: "undated" });
    assert.equal(undated.summary.totalRecordedSpending, 4.3);
    assert.equal(undated.summary.totalRecordedCredits, 5.5);
    assert.deepEqual(undated.matches.map(x => x.transaction.dateStatus), ["missing", "invalid"]);
    assert.equal(selected({}).summary.spendCount, 6);
});

test("legacy and timestamped credit records survive backup round-trips as supplied", () => {
    const current = { totalBalance: 2000, partitions };
    const restored = parseBackup(JSON.stringify(current));
    assert.deepEqual(restored, current);
    const credits = projectTransactions(restored.partitions).filter(t => t.type === "credit");
    assert.equal(credits[0].timestamp, stamp(11, 10));
    assert.equal(credits[1].timestamp, null);
    assert.equal(credits[1].remark, "Credited on Fri Dec 11 2026");
});

test("empty histories and very large monetary totals degrade without fabricating activity", () => {
    const empty = selectHistory(createHistoryIndex([]));
    assert.equal(empty.matches.length, 0);
    assert.equal(empty.summary.totalRecordedSpending, 0);
    assert.equal(empty.summary.averageSpendAmount, null);
    const huge = createHistoryIndex(projectTransactions([part([expense([record(1e308, "a"), record(1e308, "b")])])]));
    const result = selectHistory(huge);
    assert.equal(result.summary.totalRecordedSpending, undefined);
    assert.equal(result.summary.spendCount, 2);
    assert.equal(result.matches.length, 2);
});

test("large selections are deterministic and do not mutate source records or the index", () => {
    const large = [part([expense(Array.from({ length: 20000 }, (_, i) => record(0.125, "Sample " + i, stamp(11, 8))))])];
    const original = JSON.stringify(large);
    const largeIndex = createHistoryIndex(projectTransactions(large));
    const result = selectHistory(largeIndex, { sort: "highest", period: "today" }, now);
    assert.equal(result.summary.totalRecordedSpending, 2500);
    assert.equal(result.matches.length, 20000);
    assert.equal(result.matches.at(-1).transaction.key, "0/0/0/19999");
    assert.equal(JSON.stringify(large), original);
    assert.ok(Object.isFrozen(largeIndex));
    assert.ok(Object.isFrozen(largeIndex[0].transaction));
});
