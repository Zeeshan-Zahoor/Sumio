// Balance selectors read the saved budget snapshot. Transaction history lives separately.
export function readFinancialAmount(value) {
    if (typeof value === "string") {
        const decimal = /^[+-]?(\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.exec(value.trim());
        if (!decimal) return null;

        value = Number(value);
        // Reject a nonzero amount that is too small to represent.
        if (value === 0 && /[1-9]/.test(decimal[1])) return null;
    }
    return Number.isFinite(value) ? value : null;
}

export function getWalletBalance(totalBalance) {
    return readFinancialAmount(totalBalance) ?? 0;
}

export function getPartitionAllocatedAmount(partition) {
    return readFinancialAmount(partition?.allocatedAmount) ?? 0;
}

export function getPartitionRemainingAmount(partition) {
    return readFinancialAmount(partition?.remainingAmount) ?? 0;
}

export function getTotalRemainingPartitionFunds(partitions) {
    return Array.isArray(partitions)
        ? partitions.reduce((sum, partition) => sum + getPartitionRemainingAmount(partition), 0)
        : 0;
}

export function getUnsectionedFunds(totalBalance, partitions) {
    const balance = getWalletBalance(totalBalance);
    // Preserve the wallet display's original subtraction order.
    return Array.isArray(partitions)
        ? partitions.reduce((remaining, partition) => remaining - getPartitionRemainingAmount(partition), balance)
        : balance;
}

export function getExpenseRemainingAmount(expense) {
    return readFinancialAmount(expense?.expenseRemainingAmount) ?? 0;
}

export function getPartitionUnassignedFunds(partition) {
    const expenses = partition?.expenses;
    const assigned = Array.isArray(expenses)
        ? expenses.reduce((sum, expense) => sum + getExpenseRemainingAmount(expense), 0)
        : 0;
    return getPartitionRemainingAmount(partition) - assigned;
}

export function getPartitionUtilizationPercentage(partition) {
    const allocated = getPartitionAllocatedAmount(partition);
    return allocated > 0 ? ((allocated - getPartitionRemainingAmount(partition)) / allocated) * 100 : null;
}

export function getExpenseFinancialSummary(expense) {
    return {
        allocatedAmount: readFinancialAmount(expense?.expenseAllocatedAmount) ?? 0,
        remainingAmount: getExpenseRemainingAmount(expense),
        storedDetailsTotal: readFinancialAmount(expense?.expenseDetailsTotal) ?? 0
    };
}
