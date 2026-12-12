import { getPartitionAllocatedAmount, getPartitionRemainingAmount, getPartitionUnassignedFunds,
    getPartitionUtilizationPercentage, readFinancialAmount } from "./finance.js";

export const INSIGHT_RULES = Object.freeze({
    concentrationShare: .6,
    minFrequencyDays: 7,
    minRecordedDays: 3,
    partitionThreshold: 80,
    limit: 5,
    partitionLimit: 2
});

// These facts describe recorded entries in the selected scope. Order is
// intentional, so lower priority observations give way when space is limited.
function spendingObservations(result) {
    const { breakdown, comparison, summary, elapsedDays, recordedDays, daysWithoutRecords,
        dailyAverage, highestDay, mostActiveDay } = result;
    const observations = [];
    const leader = breakdown[0];
    if (leader?.totalRecordedSpending > 0) {
        const share = leader.totalRecordedSpending / summary.totalRecordedSpending;
        observations.push({ kind: "category", ...leader, share,
            concentrated: breakdown.filter(group => group.totalRecordedSpending > 0).length > 1
                && share >= INSIGHT_RULES.concentrationShare });
    }
    if (comparison?.hasRecordedActivity && comparison.difference !== 0) {
        observations.push({ kind: "comparison", ...comparison });
    }
    if (elapsedDays >= INSIGHT_RULES.minFrequencyDays && recordedDays >= INSIGHT_RULES.minRecordedDays) {
        observations.push({ kind: "frequency", recordedDays, daysWithoutRecords, elapsedDays, dailyAverage,
            busiestDay: mostActiveDay?.count > 1 ? mostActiveDay : null });
    }
    if (recordedDays >= INSIGHT_RULES.minRecordedDays && highestDay?.amount > 0) {
        observations.push({ kind: "day", ...highestDay,
            share: result.datedSpending > 0 ? highestDay.amount / result.datedSpending : null });
    }
    const largest = summary.largestSpend;
    if (largest?.amount > 0 && summary.spendCount > 1) {
        observations.push({ kind: "spend", transaction: largest, share: largest.amount / summary.totalRecordedSpending });
    }
    return observations;
}

function partitionObservations(partitions) {
    const seen = new Map();
    return (Array.isArray(partitions) ? partitions : []).flatMap((partition, index) => {
        const name = partition?.name || "Unnamed section";
        const occurrence = (seen.get(name) ?? 0) + 1;
        seen.set(name, occurrence);
        const allocated = getPartitionAllocatedAmount(partition);
        const remaining = getPartitionRemainingAmount(partition);
        if (allocated <= 0 || readFinancialAmount(partition?.remainingAmount) === null
            || remaining < 0 || remaining > allocated) return [];
        const utilization = getPartitionUtilizationPercentage(partition);
        if (!Number.isFinite(utilization) || utilization < INSIGHT_RULES.partitionThreshold) return [];
        const unassigned = getPartitionUnassignedFunds(partition);
        const usableExpenses = !partition.expenses || (Array.isArray(partition.expenses) && partition.expenses.every(expense =>
            readFinancialAmount(expense?.expenseRemainingAmount) !== null));
        return [{ kind: "partition", key: String(index), name, occurrence, allocated, remaining, utilization,
            unassigned: usableExpenses && Number.isFinite(unassigned) && unassigned >= 0 && unassigned <= remaining
                ? unassigned : null,
            full: remaining === 0 }];
    }).sort((a, b) => b.utilization - a.utilization || Number(a.key) - Number(b.key));
}

export function selectFinancialInsights(analytics, partitions) {
    const current = partitionObservations(partitions).slice(0, INSIGHT_RULES.partitionLimit);
    return { spending: spendingObservations(analytics).slice(0, INSIGHT_RULES.limit - current.length), current };
}
