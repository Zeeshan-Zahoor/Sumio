import assert from "node:assert/strict";
import test from "node:test";
import {
    getExpenseFinancialSummary,
    getExpenseRemainingAmount,
    getPartitionAllocatedAmount,
    getPartitionRemainingAmount,
    getPartitionUnassignedFunds,
    getPartitionUtilizationPercentage,
    getTotalRemainingPartitionFunds,
    getUnsectionedFunds,
    getWalletBalance
} from "../finance.js";
import {
    getSpendingBreakdown,
    projectTransactions,
    summarizeTransactions
} from "../analytics.js";

const stamp = "2026-12-10T08:00:00.000Z";
const subDetail = (...entries) => ({
    subDetailName: "Everyday", subDetailTotal: 999, subDetailList: entries
});
const expense = (...details) => ({
    expenseName: "Food", expenseAllocatedAmount: 200, expenseRemainingAmount: 150,
    expenseDetailsTotal: 999, expenseDetails: details
});
const partition = (...expenses) => ({
    name: "Home", allocatedAmount: 1000, remainingAmount: 750, expenses
});
const sample = () => [
    partition(
        expense(
            subDetail({ amount: 0.1, remark: "Tea", createdAt: stamp }, { amount: 0.2 }),
            subDetail({ amount: "0.005", createdAt: "bad" }, { amount: "1.25", iscreditAmount: true })
        ),
        expense(subDetail({ amount: 5, createdAt: "2026-12-10T13:30:00+05:30" }))
    ),
    partition(expense(subDetail(
        { amount: 3, createdAt: stamp },
        { amount: 2.75, iscreditAmount: true, remark: "Credited on Thu Dec 10 2026" }
    )))
];

test("empty data and zero allocations have safe defaults", () => {
    assert.equal(getWalletBalance(), 0);
    assert.equal(getTotalRemainingPartitionFunds(null), 0);
    assert.equal(getUnsectionedFunds(35, []), 35);
    assert.equal(getPartitionUnassignedFunds(null), 0);
    assert.equal(getPartitionUtilizationPercentage({ allocatedAmount: 0, remainingAmount: 0 }), null);
    assert.deepEqual(getExpenseFinancialSummary(), {
        allocatedAmount: 0, remainingAmount: 0, storedDetailsTotal: 0
    });
    assert.deepEqual(summarizeTransactions(projectTransactions()), {
        totalRecordedSpending: 0, totalRecordedCredits: 0, spendCount: 0, creditCount: 0,
        averageSpendAmount: null, largestSpend: null, undatedSpendCount: 0, undatedSpendAmount: 0
    });
    assert.deepEqual(getSpendingBreakdown([], "subDetail"), []);
});

test("saved balances use the correct hierarchy and retain legacy wallet arithmetic", () => {
    const partitions = sample();
    const first = partitions[0];
    assert.equal(getWalletBalance("1800.50"), 1800.5);
    assert.equal(getTotalRemainingPartitionFunds(partitions), 1500);
    assert.equal(getUnsectionedFunds(1800.5, partitions), 300.5);
    assert.equal(getPartitionAllocatedAmount(first), 1000);
    assert.equal(getPartitionRemainingAmount(first), 750);
    assert.equal(getPartitionUnassignedFunds(first), 450);
    assert.equal(getPartitionUtilizationPercentage(first), 25);
    assert.equal(getExpenseRemainingAmount(first.expenses[0]), 150);
    assert.deepEqual(getExpenseFinancialSummary(first.expenses[0]), {
        allocatedAmount: 200, remainingAmount: 150, storedDetailsTotal: 999
    });

    const legacy = { remainingAmount: "10.50", expenses: [{ expenseRemainingAmount: "12.25" }, null] };
    assert.equal(getPartitionUnassignedFunds(legacy), -1.75);
    assert.equal(getTotalRemainingPartitionFunds([legacy, "old section", { remainingAmount: NaN }]), 10.5);
    assert.equal(getUnsectionedFunds(1, [{ remainingAmount: 0.2 }, { remainingAmount: 0.7 }]), 1 - 0.2 - 0.7);
});

test("only spend and credit rows contribute, with decimal sums and separate undated totals", () => {
    const transactions = projectTransactions(sample());
    const summary = summarizeTransactions(transactions);
    assert.equal(transactions.length, 7);
    assert.deepEqual(transactions[0], {
        key: "0/0/0/0", type: "spend", amount: 0.1, remark: "Tea", timestamp: stamp, dateStatus: "valid",
        partition: { key: "0", name: "Home" }, expense: { key: "0/0", name: "Food" },
        subDetail: { key: "0/0/0", name: "Everyday" }
    });
    assert.deepEqual(summary, {
        totalRecordedSpending: 8.305, totalRecordedCredits: 4, spendCount: 5, creditCount: 2,
        averageSpendAmount: 1.661, largestSpend: transactions[4], undatedSpendCount: 2,
        undatedSpendAmount: 0.205
    });
    assert.equal(summarizeTransactions(transactions.slice(0, 2)).totalRecordedSpending, 0.3);
    assert.equal(summarizeTransactions(transactions.toReversed()).totalRecordedSpending, 8.305);
});

test("breakdowns distinguish duplicate names at each level and never include credits", () => {
    const transactions = projectTransactions(sample());
    const breakdown = (level) => getSpendingBreakdown(transactions, level)
        .map(({ key, totalRecordedSpending }) => [key, totalRecordedSpending]);

    assert.deepEqual(breakdown("partition"), [["0", 5.305], ["1", 3]]);
    assert.deepEqual(breakdown("expense"), [["0/0", 0.305], ["0/1", 5], ["1/0", 3]]);
    assert.deepEqual(breakdown("subDetail"), [["0/0/0", 0.3], ["0/0/1", 0.005], ["0/1/0", 5], ["1/0/0", 3]]);
    assert.equal(getSpendingBreakdown(transactions, "partition")[0].spendCount, 4);
    assert.throws(() => getSpendingBreakdown(transactions, "name"), RangeError);
});

test("dates require an actual calendar date and explicit zone, including legacy credits", () => {
    const values = [
        stamp, undefined, null, "", "2026-02-30T08:00:00Z", "2026-12-10", 123,
        "2026-12-10T13:30:00+05:30", "2026-12-10T08:00:00", "2024-02-29T08:00Z"
    ];
    const transactions = projectTransactions([partition(expense(subDetail(
        ...values.map(createdAt => ({ amount: 1, createdAt })),
        { amount: 1, iscreditAmount: true, remark: "Credited on Thu Dec 10 2026" }
    )))]);
    assert.deepEqual(transactions.map(row => row.dateStatus), [
        "valid", "missing", "missing", "missing", "invalid", "invalid", "invalid",
        "valid", "invalid", "valid", "missing"
    ]);
    assert.equal(transactions[4].timestamp, null);
    assert.equal(transactions[7].timestamp, values[7]);
    assert.equal(transactions[10].timestamp, null);
});

test("legacy backup shapes are read without filling gaps, coercing invalid rows, or changing data", () => {
    const backup = JSON.parse(JSON.stringify({
        totalBalance: 1800.5,
        partitions: ["Old section", null, partition(expense(
            subDetail(null, {}, { amount: "" }, { amount: true }, { amount: -1 }, { amount: "NaN" },
                { amount: "12.50", remark: "Old spend" }, { amount: 0 })
        )), { expenses: { unexpected: true } }]
    }));
    const before = JSON.stringify(backup);
    const transactions = projectTransactions(backup.partitions);
    assert.deepEqual(transactions.map(row => [row.amount, row.timestamp, row.dateStatus]), [
        [12.5, null, "missing"], [0, null, "missing"]
    ]);
    assert.equal(transactions[0].key, "2/0/0/6");
    assert.equal(getUnsectionedFunds(backup.totalBalance, backup.partitions), 1050.5);
    assert.equal(JSON.stringify(backup), before);
});

test("deleting containers changes future projections without changing the wallet or older snapshots", () => {
    const partitions = sample();
    const before = projectTransactions(partitions);
    const wallet = 1800;
    partitions[0].expenses.splice(0, 1);
    partitions.pop();
    const after = projectTransactions(partitions);

    assert.equal(getWalletBalance(wallet), 1800);
    assert.equal(summarizeTransactions(before).totalRecordedSpending, 8.305);
    assert.equal(summarizeTransactions(after).totalRecordedSpending, 5);
    assert.equal(summarizeTransactions(after).totalRecordedCredits, 0);
});

test("malformed and non-finite amounts cannot pollute spending or credit totals", () => {
    const badAmounts = [NaN, Infinity, -Infinity, "Infinity", "12 rupees", "0x10", "1e309", "1e-999", "-1e-999", -1];
    const transactions = projectTransactions([partition(expense(subDetail(
        ...badAmounts.map(amount => ({ amount })),
        ...badAmounts.map(amount => ({ amount, iscreditAmount: true })),
        { amount: "0e-999" }, { amount: "1.25e1", iscreditAmount: true }
    )))]);
    const summary = summarizeTransactions(transactions);
    assert.equal(summary.spendCount, 1);
    assert.equal(summary.totalRecordedSpending, 0);
    assert.equal(summary.creditCount, 1);
    assert.equal(summary.totalRecordedCredits, 12.5);
    assert.throws(() => summarizeTransactions([{ type: "spend", amount: Infinity }]), RangeError);
});

test("out-of-range transaction totals fail explicitly instead of returning infinity", () => {
    const transactions = projectTransactions([partition(expense(subDetail(
        { amount: Number.MAX_VALUE }, { amount: Number.MAX_VALUE }
    )))]);
    assert.throws(() => summarizeTransactions(transactions), /total exceeds/);
    assert.throws(() => getSpendingBreakdown(transactions, "partition"), /total exceeds/);
});

test("reads accept frozen sources and projection is detached and frozen", () => {
    const freeze = value => {
        if (value && typeof value === "object") {
            Object.values(value).forEach(freeze);
            Object.freeze(value);
        }
        return value;
    };
    const partitions = freeze(sample());
    const transactions = projectTransactions(partitions);
    assert.equal(getPartitionUnassignedFunds(partitions[0]), 450);
    assert.equal(summarizeTransactions(transactions).spendCount, 5);
    assert.equal(getSpendingBreakdown(transactions, "expense").length, 3);
    assert.throws(() => transactions.pop(), TypeError);
    assert.throws(() => { transactions[0].amount = 99; }, TypeError);
    assert.throws(() => { transactions[0].subDetail.name = "Changed"; }, TypeError);
    assert.notEqual(transactions[0].subDetail, partitions[0].expenses[0].expenseDetails[0]);
});
