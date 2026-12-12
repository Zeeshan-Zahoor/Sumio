import { getExpenseFinancialSummary, readFinancialAmount } from "./finance.js";

// A progress bar is meaningful only for a positive, internally consistent allocation.
export function getExpenseAllocationDisplay(expense) {
    const { allocatedAmount, remainingAmount } = getExpenseFinancialSummary(expense);
    const allocated = readFinancialAmount(expense?.expenseAllocatedAmount) === null ? null : allocatedAmount;
    const remaining = readFinancialAmount(expense?.expenseRemainingAmount) === null ? null : remainingAmount;
    const consistent = allocated !== null && remaining !== null && remaining >= 0 && remaining <= allocated;
    return {
        allocated,
        remaining,
        utilized: consistent ? allocated - remaining : null,
        remainingPercent: consistent && allocated > 0 ? remaining / allocated * 100 : null
    };
}
