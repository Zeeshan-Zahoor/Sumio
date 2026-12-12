import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { projectTransactions } from "../analytics.js";
import { countLocalDays, getDateRange, toLocalDateInput } from "../date-ranges.js";
import { selectSpendingCalendar } from "../heatmap.js";
import { createHistoryIndex, selectHistory } from "../history.js";
import { INSIGHT_RULES, selectFinancialInsights } from "../insights.js";
import { selectSpendingAnalytics } from "../spending-analytics.js";

const at = (month, day, hour = 12) => new Date(2024, month - 1, day, hour);
const dated = (amount, timestamp, credit = false) => ({
    amount, createdAt: timestamp instanceof Date ? timestamp.toISOString() : timestamp,
    iscreditAmount: credit, remark: "Synthetic activity"
});
const partition = (name, rows, allocatedAmount = 100, remainingAmount = 20, expenseRemainingAmount = 10) =>
    ({ name, allocatedAmount, remainingAmount, expenses: [{ expenseName: "Food", expenseRemainingAmount,
        expenseDetails: [{ subDetailName: "Groceries", subDetailList: rows }] }] });
const indexed = partitions => createHistoryIndex(projectTransactions(partitions));

test("calendar placement is Monday-first and preserves leap months and year boundaries", () => {
    const now = at(3, 12);
    assert.deepEqual([1, 2, 3].map(month => {
        const result = selectSpendingCalendar([], { month: at(month, 21) }, now);
        return [result.leading, result.days.length, toLocalDateInput(result.start), toLocalDateInput(result.end)];
    }), [
        [0, 31, "2024-01-01", "2024-02-01"],
        [3, 29, "2024-02-01", "2024-03-01"],
        [4, 31, "2024-03-01", "2024-04-01"]
    ]);
    const december = selectSpendingCalendar([], { month: new Date(2023, 11, 17) }, now);
    assert.equal(december.leading, 4);
    assert.equal(toLocalDateInput(december.end), "2024-01-01");
    assert.equal(selectSpendingCalendar([], { month: new Date(2023, 1, 17) }, now).days.length, 28);
});

test("calendar uses elapsed local dates and matches dated History and Analytics exactly", () => {
    const now = at(3, 11);
    const partitions = [
        partition("Home", [dated(.1, at(3, 9, 0)), dated(.2, at(3, 9, 23)), dated(.3, at(3, 9), true),
            dated(0, at(3, 10)), dated(4, at(3, 10), true), dated(8, at(3, 11)), dated(7, at(3, 12)),
            dated(550, at(3, 8)), dated(600, null), dated(700, "invalid")]),
        partition("Home", [dated(1000, at(3, 9))])
    ];
    const index = indexed(partitions);
    const categories = { partition: "0", expense: "0/0", subDetail: "0/0/0" };
    const range = getDateRange("custom", { from: "2024-03-09", through: "2024-03-15" });
    const calendar = selectSpendingCalendar(index, { range, categories }, now);
    assert.equal(calendar.days[7].status, "outside");
    assert.equal(calendar.days[11].status, "future");
    assert.equal(calendar.days[11].spending, undefined);
    assert.deepEqual(calendar.bands, [2, 4, 6, 8]);
    assert.equal(calendar.days[8].intensity, 1);
    assert.equal(calendar.days[10].intensity, 4);
    assert.deepEqual([calendar.days[9].status, calendar.days[9].spendCount, calendar.days[9].credits], ["zero", 1, 4]);
    for (const [day, expected] of [[9, [.3, .3, 2, 1]], [10, [0, 4, 1, 1]], [11, [8, 0, 1, 0]]]) {
        const from = toLocalDateInput(at(3, day));
        const filters = { ...categories, from, through: from, period: "custom" };
        const heat = calendar.days[day - 1];
        assert.deepEqual([heat.spending, heat.credits, heat.spendCount, heat.creditCount], expected);
        for (const { summary } of [selectHistory(index, filters, now), selectSpendingAnalytics(index, filters, now)]) {
            assert.deepEqual([summary.totalRecordedSpending, summary.totalRecordedCredits, summary.spendCount, summary.creditCount], expected);
        }
    }
});

test("calendar does not fill the spring-forward or fall-back boundary with invented records", () => {
    const src = `
        import assert from "node:assert/strict";
        import { createHistoryIndex } from "./history.js";
        import { selectSpendingCalendar } from "./heatmap.js";
        const tx = (timestamp, amount) => ({ timestamp, amount, type:"spend", dateStatus:"valid", partition:{}, expense:{}, subDetail:{} });
        const index = createHistoryIndex([
            tx("2024-03-10T04:59:00Z", 1), tx("2024-03-10T05:00:00Z", 2), tx("2024-03-11T03:59:00Z", 3),
            tx("2024-11-03T05:30:00Z", 4), tx("2024-11-03T06:30:00Z", 5)
        ].map(t => ({ ...t, remark:"" })));
        const march = selectSpendingCalendar(index, {month:new Date(2024,2,1)}, new Date(2024,11,1));
        const nov = selectSpendingCalendar(index, {month:new Date(2024,10,1)}, new Date(2024,11,1));
        assert.deepEqual([march.days[8].spending,march.days[9].spending,nov.days[2].spending],[1,5,9]);
        assert.deepEqual([march.days[9],nov.days[2]].map(d => (d.end-d.start)/3600000),[23,25]);
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", src], {
        cwd: new URL("..", import.meta.url), env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8"
    });
    assert.equal(run.status, 0, run.stderr);
});

test("empty, undated and out-of-scope rows cannot populate the heatmap", () => {
    const now = at(2, 15);
    const index = indexed([partition("Home", [dated(50, null), dated(35, "unrecognized"), dated(9, at(2, 16))])]);
    const calendar = selectSpendingCalendar(index, {}, now);
    assert.deepEqual(calendar.bands, []);
    assert.ok(calendar.days.slice(0, 15).every(d => d.status === "zero" && d.spendCount === 0 && d.creditCount === 0));
    assert.ok(calendar.days.slice(15).every(d => d.status === "future" && !("spending" in d)));
    const out = selectSpendingCalendar(index, { range: getDateRange("week", { now: at(1, 8) }) }, now);
    assert.ok(out.days.slice(0, 15).every(d => d.status === "outside"));
});

test("insight prioritization, duplicate categories, frequency, highest day and largest spend use recorded rows", () => {
    const now = at(3, 10);
    const partitions = [
        partition("Home", [dated(40, at(3, 3)), dated(20, at(3, 3)), dated(5, at(3, 4)), dated(4, at(3, 4)), dated(1, at(3, 4)), dated(5, at(3, 8)), dated(5, at(2, 1))], 0),
        partition("Home", [dated(25, at(3, 7)), dated(10, at(2, 10))], 100, 50)
    ];
    const report = selectSpendingAnalytics(indexed(partitions), {}, now);
    const { spending } = selectFinancialInsights(report, partitions);
    assert.deepEqual(spending.map(x => x.kind), ["category", "comparison", "frequency", "day", "spend"]);
    assert.deepEqual([spending[0].key, spending[0].totalRecordedSpending, spending[0].share, spending[0].concentrated],
        ["0", 75, .75, true]);
    assert.deepEqual([spending[1].currentAmount, spending[1].previousAmount, spending[1].difference], [100, 15, 85]);
    assert.deepEqual([countLocalDays(spending[1].current.start, spending[1].current.end),
        countLocalDays(spending[1].prior.start, spending[1].prior.end)], [10, 10]);
    assert.deepEqual([spending[2].recordedDays, spending[2].daysWithoutRecords, spending[2].dailyAverage], [4, 6, 10]);
    assert.deepEqual([toLocalDateInput(spending[2].busiestDay.start), spending[2].busiestDay.count], ["2024-03-04", 3]);
    assert.deepEqual([toLocalDateInput(spending[3].start), spending[3].amount, spending[3].share], ["2024-03-03", 60, .6]);
    assert.deepEqual([spending[4].transaction.key, spending[4].transaction.amount, spending[4].share], ["0/0/0/0", 40, .4]);
});

test("concentration begins at 60% and zero-valued or tied groups do not distort observations", () => {
    const now = at(3, 10);
    for (const [left, right, concentrated] of [[60,40,true],[59,41,false],[100,0,false],[50,50,false]]) {
        const rows = indexed([partition("Home", [dated(left, now)]), partition("Home", [dated(right, now)])]);
        const { spending } = selectFinancialInsights(selectSpendingAnalytics(rows, {}, now), []);
        assert.deepEqual([spending[0].key, spending[0].concentrated], ["0", concentrated]);
    }
});

test("insights disclose zero baselines and suppress unsupported comparisons or dated frequency", () => {
    const now = at(3, 10);
    const index = indexed([partition("Sample", [dated(20, now), dated(1, at(2, 2), true), dated(100, null)])]);
    const comparison = selectFinancialInsights(selectSpendingAnalytics(index, {}, now), []).spending.find(x => x.kind === "comparison");
    assert.deepEqual([comparison.difference, comparison.previousAmount, comparison.percent], [20, 0, null]);
    const all = selectFinancialInsights(selectSpendingAnalytics(index, { period:"all" }, now), []).spending;
    assert.deepEqual(all.map(x => x.kind), ["category", "spend"]);
    assert.equal(all[1].transaction.dateStatus, "missing");
    const missingPrior = indexed([partition("Sample", [dated(20, now)])]);
    assert.deepEqual(selectFinancialInsights(selectSpendingAnalytics(missingPrior, {}, now), []).spending.map(x => x.kind), ["category"]);
    const empty = selectFinancialInsights(selectSpendingAnalytics([], {}, now), []);
    assert.deepEqual(empty, { spending: [], current: [] });
});

test("frequency needs seven elapsed and three recorded dates; peak uses stable earliest-day ties", () => {
    const now = at(3, 7);
    for (const [day, days, valid] of [[6,[1,2,3],false],[7,[1,2],false],[7,[1,2,3],true]]) {
        const result = selectSpendingAnalytics(indexed([partition("Home", days.map(d => dated(1, at(3,d))))]), {}, at(3,day));
        const { spending } = selectFinancialInsights(result, []);
        assert.equal(spending.some(x => x.kind === "frequency"), valid);
        if (valid) {
            assert.equal(toLocalDateInput(spending.find(x => x.kind === "day").start), "2024-03-01");
            assert.equal(spending.find(x => x.kind === "frequency").busiestDay, null);
        }
    }
    const all = selectSpendingAnalytics(indexed([partition("Home", [dated(1, at(3,1)),dated(2, at(3,2)),dated(3, at(3,3))])]),
        {period:"all"}, now);
    assert.ok(!selectFinancialInsights(all, []).spending.some(x => x.kind === "frequency"));
});

test("partition thresholds are inclusive, prioritize fully utilized limits and guard legacy values", () => {
    assert.equal(INSIGHT_RULES.partitionThreshold, 80);
    const report = selectSpendingAnalytics([], {}, at(3, 10));
    const partitions = [partition("Home", [], 100, 20.01), partition("Home", [], 100, 20),
        partition("Home", [], 100, 0, 0), partition("Invalid", [], 0, 0),
        partition("Invalid", [], 100, -1), partition("Invalid", [], 100, 101),
        partition("Invalid", [], 100, NaN), "Legacy"];
    const { current } = selectFinancialInsights(report, partitions);
    assert.deepEqual(current.map(x => [x.key,x.occurrence,x.utilization,x.unassigned,x.full]),
        [["2",3,100,0,true],["1",2,80,10,false]]);
    assert.deepEqual(selectFinancialInsights(report, partitions.filter((_,i) => i !== 1 && i !== 2)).current, []);
    assert.equal(selectFinancialInsights(report, [partition("Home", [], 100, 15, 20)]).current[0].unassigned, null);
});

test("calendar and insights leave inputs unchanged and cap the combined result at five observations", () => {
    const now = at(3, 10);
    const partitions = [partition("Home", [dated(5, at(3,1)), dated(2, at(3,2)), dated(35, at(3,5)), dated(9, at(2,2))]),
        partition("Home", [dated(3, at(3,2))], 100, 0, 0)];
    const serialize = JSON.stringify(partitions);
    const index = indexed(partitions);
    const report = selectSpendingAnalytics(index, {}, now);
    const before = JSON.stringify(index);
    const facts = selectFinancialInsights(report, partitions);
    assert.equal(facts.spending.length + facts.current.length, 5);
    assert.deepEqual(selectFinancialInsights(report, partitions), facts);
    selectSpendingCalendar(Object.freeze(index), {}, now);
    assert.equal(JSON.stringify(index), before);
    assert.equal(JSON.stringify(partitions), serialize);
});
