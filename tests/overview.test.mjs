import test from "node:test";
import assert from "node:assert/strict";
import { getFinancialOverview, getPartitionOverview, formatOverviewAmount, formatPartitionUtilization } from "../overview.js";
import { getTotalRemainingPartitionFunds, getUnsectionedFunds } from "../finance.js";
import { projectTransactions, summarizeTransactions } from "../analytics.js";

test("wallet distribution matches shared balance selectors, with one slice per partition", () => {
    const expense = Object.freeze({ expenseRemainingAmount: 14.75 });
    const partitions = Object.freeze([
        Object.freeze({ name: "Home", remainingAmount: 32.25, expenses: Object.freeze([expense]) }),
        Object.freeze({ name: "Home", remainingAmount: 18.75 }),
        "Legacy section"
    ]);
    const view = getFinancialOverview(97.5, partitions);
    assert.equal(view.balance, 97.5);
    assert.equal(view.partitioned, getTotalRemainingPartitionFunds(partitions));
    assert.equal(view.unsectioned, getUnsectionedFunds(97.5, partitions));
    assert.deepEqual(view.distribution.map(({ key, amount }) => [key, amount]), [
        [0, 32.25], [1, 18.75], [2, 0], ["unsectioned", 46.5]
    ]);
    assert.equal(view.canChart, true);
});

test("recorded activity agrees with analytics independently of balances and allocations", () => {
    const partitions = [{ allocatedAmount: 60, remainingAmount: 40, expenses: [{
        expenseDetailsTotal: 90,
        expenseDetails: [{ subDetailList: [
            { amount: .1 }, { amount: .2, createdAt: "2026-12-10T17:00:00.000Z" },
            { amount: .15, iscreditAmount: true }, { amount: "invalid" }
        ] }]
    }] }];
    const view = getFinancialOverview(100, partitions);
    assert.deepEqual(view.activity, summarizeTransactions(projectTransactions(partitions)));
    assert.equal(view.activity.totalRecordedSpending, .3);
    assert.equal(view.activity.totalRecordedCredits, .15);
    assert.equal(view.activity.spendCount, 2);
    assert.equal(view.activity.creditCount, 1);
});

test("empty and inconsistent legacy distributions do not invent positive shares", () => {
    assert.equal(getFinancialOverview(null, []).hasEmptyDistribution, true);
    assert.equal(getFinancialOverview(20, []).canChart, true);
    assert.equal(getFinancialOverview(20, [{ remainingAmount: 21 }]).canChart, false);
    assert.equal(getFinancialOverview(20, [{ remainingAmount: -1 }]).canChart, false);
    assert.equal(getFinancialOverview(0, [{ remainingAmount: 20 }]).hasEmptyDistribution, false);
    assert.equal(getFinancialOverview(.3, [{ remainingAmount: .1 }, { remainingAmount: .2 }]).canChart, true);
});

test("partition utilization preserves selector values and clamps the visual meter only", () => {
    assert.deepEqual(getPartitionOverview({ allocatedAmount: 0, remainingAmount: 20, expenses: [
        { expenseRemainingAmount: 25 }
    ] }), { allocated: 0, remaining: 20, unassigned: -5, utilization: null, progress: 0 });
    assert.equal(formatPartitionUtilization(null), "No allocation");
    assert.equal(getPartitionOverview({ allocatedAmount: 50, remainingAmount: -20 }).utilization, 140);
    assert.equal(getPartitionOverview({ allocatedAmount: 50, remainingAmount: -20 }).progress, 100);
    assert.equal(getPartitionOverview({ allocatedAmount: 50, remainingAmount: 60 }).utilization, -20);
    assert.equal(getPartitionOverview({ allocatedAmount: 50, remainingAmount: 60 }).progress, 0);
    assert.equal(formatOverviewAmount(1234.005), "₹1,234.005");
    assert.equal(formatOverviewAmount(Infinity), "Unavailable");
});

test("an overflowing recorded total keeps wallet and partition reads available", () => {
    const partitions = [{ remainingAmount: 3, expenses: [{ expenseDetails: [{
        subDetailList: [{ amount: Number.MAX_VALUE }, { amount: Number.MAX_VALUE }]
    }] }] }];
    const view = getFinancialOverview(10, partitions);
    assert.equal(view.activity, null);
    assert.equal(view.unsectioned, 7);
    assert.equal(view.canChart, true);
});
