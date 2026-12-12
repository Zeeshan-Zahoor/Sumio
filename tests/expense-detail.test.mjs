import assert from "node:assert/strict";
import { test } from "node:test";
import { getExpenseAllocationDisplay } from "../expense-detail.js";

test("expense summary uses allocation balances independently of recorded spending", () => {
    const expense = {
        expenseAllocatedAmount: "2500.5",
        expenseRemainingAmount: "625.125",
        expenseDetailsTotal: 200
    };
    assert.deepEqual(getExpenseAllocationDisplay(expense), {
        allocated: 2500.5, remaining: 625.125, utilized: 1875.375, remainingPercent: 25
    });
});

test("zero allocation has no percentage, while a fully used allocation has zero percent remaining", () => {
    const display = (expenseAllocatedAmount, expenseRemainingAmount) =>
        getExpenseAllocationDisplay({ expenseAllocatedAmount, expenseRemainingAmount });
    assert.deepEqual(display(0, 0), { allocated: 0, remaining: 0, utilized: 0, remainingPercent: null });
    assert.equal(display(100, 0).remainingPercent, 0);
    assert.equal(display(100, 100).remainingPercent, 100);
});

test("inconsistent or invalid legacy balances do not produce utilization or progress", () => {
    for (const [allocated, remaining] of [[0, 1], [100, 125], [100, -1], [-5, 0], [100, "oops"], [Infinity, 0]]) {
        const summary = getExpenseAllocationDisplay({ expenseAllocatedAmount: allocated, expenseRemainingAmount: remaining });
        assert.equal(summary.utilized, null);
        assert.equal(summary.remainingPercent, null);
        assert.equal(summary.remaining, Number.isFinite(remaining) ? remaining : null);
    }
});

test("large allocations calculate a finite ratio without multiplying the monetary value", () => {
    const allocated = Number.MAX_VALUE;
    assert.deepEqual(getExpenseAllocationDisplay({
        expenseAllocatedAmount: allocated, expenseRemainingAmount: allocated / 2
    }), { allocated, remaining: allocated / 2, utilized: allocated / 2, remainingPercent: 50 });
});
