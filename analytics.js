import { readFinancialAmount } from "./finance.js";

const asArray = (value) => Array.isArray(value) ? value : [];
const asText = (value) => typeof value === "string" ? value : "";

export function readTransactionTimestamp(value) {
    if (value == null || value === "") return { timestamp: null, dateStatus: "missing" };

    // Require an explicit time zone. A credit remark or a loose date string
    // cannot give us a reliable instant for period-based analytics.
    const datePart = typeof value === "string"
        ? /^((?:[+-]\d{6}|\d{4})-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value)?.[1]
        : undefined;
    if (datePart && Number.isFinite(Date.parse(value))) {
        const midnight = new Date(`${datePart}T00:00:00.000Z`);
        if (Number.isFinite(midnight.getTime()) && midnight.toISOString().startsWith(datePart + "T")) {
            return { timestamp: value, dateStatus: "valid" };
        }
    }
    return { timestamp: null, dateStatus: "invalid" };
}

// Keys identify paths within one snapshot. Reordering or deleting records
// can change their keys; these are not persistent transaction IDs.
export function projectTransactions(partitions) {
    const transactions = [];

    asArray(partitions).forEach((partition, partitionIndex) => {
        const partitionContext = Object.freeze({
            key: String(partitionIndex), name: asText(partition?.name)
        });

        asArray(partition?.expenses).forEach((expense, expenseIndex) => {
            const expenseContext = Object.freeze({
                key: `${partitionContext.key}/${expenseIndex}`, name: asText(expense?.expenseName)
            });

            asArray(expense?.expenseDetails).forEach((subDetail, subDetailIndex) => {
                const subDetailContext = Object.freeze({
                    key: `${expenseContext.key}/${subDetailIndex}`, name: asText(subDetail?.subDetailName)
                });

                asArray(subDetail?.subDetailList).forEach((entry, entryIndex) => {
                    const amount = readFinancialAmount(entry?.amount);
                    if (amount === null || amount < 0) return;

                    transactions.push(Object.freeze({
                        key: `${subDetailContext.key}/${entryIndex}`,
                        type: entry.iscreditAmount ? "credit" : "spend",
                        amount,
                        remark: asText(entry.remark),
                        ...readTransactionTimestamp(entry.createdAt),
                        partition: partitionContext,
                        expense: expenseContext,
                        subDetail: subDetailContext
                    }));
                });
            });
        });
    });

    return Object.freeze(transactions);
}

// Accumulate in decimal units, then convert the total back to a Number.
// Inputs can have more than two decimal places, so fixed paise would lose data.
function createAmountTotal(allowNegative = false) {
    let units = 0n;
    let scale = 0;
    const powerOfTen = (places) => 10n ** BigInt(places);

    return {
        add(amount) {
            if (!Number.isFinite(amount) || (!allowNegative && amount < 0)) {
                throw new RangeError("Expected a finite, nonnegative transaction amount");
            }
            const [decimal, exponent = "0"] = String(amount).split("e");
            const [whole, fraction = ""] = decimal.split(".");
            const amountScale = fraction.length - Number(exponent);
            if (amountScale > scale) {
                units *= powerOfTen(amountScale - scale);
                scale = amountScale;
            }
            units += BigInt(whole + fraction) * powerOfTen(scale - amountScale);
        },
        value() {
            const total = Number(`${units}e${-scale}`);
            if (!Number.isFinite(total)) throw new RangeError("Transaction total exceeds the supported number range");
            return total;
        }
    };
}

export function subtractRecordedAmounts(current, previous) {
    const amount = createAmountTotal(true);
    amount.add(current);
    amount.add(-previous);
    return amount.value();
}

// Summarizes surviving rows only. Wallet changes, allocations and stored
// subtotals cannot tell us what was spent historically.
export function summarizeTransactions(transactions) {
    const spending = createAmountTotal();
    const credits = createAmountTotal();
    const undatedSpending = createAmountTotal();
    let spendCount = 0;
    let creditCount = 0;
    let undatedSpendCount = 0;
    let largestSpend = null;

    for (const transaction of transactions) {
        if (transaction.type === "credit") {
            credits.add(transaction.amount);
            creditCount++;
            continue;
        }

        spending.add(transaction.amount);
        spendCount++;
        if (transaction.dateStatus !== "valid") {
            undatedSpending.add(transaction.amount);
            undatedSpendCount++;
        }
        if (!largestSpend || transaction.amount > largestSpend.amount) {
            largestSpend = transaction;
        }
    }

    const totalRecordedSpending = spending.value();
    return {
        totalRecordedSpending,
        totalRecordedCredits: credits.value(),
        spendCount,
        creditCount,
        averageSpendAmount: spendCount ? totalRecordedSpending / spendCount : null,
        largestSpend,
        undatedSpendCount,
        undatedSpendAmount: undatedSpending.value()
    };
}

// Each level is a separate view of the same gross spending. Use one level
// at a time when charting totals.
export function getSpendingBreakdown(transactions, level) {
    if (!["partition", "expense", "subDetail"].includes(level)) {
        throw new RangeError("Expected partition, expense or subDetail");
    }

    const groups = new Map();
    for (const transaction of transactions) {
        if (transaction.type !== "spend") continue;

        const context = transaction[level];
        if (!groups.has(context.key)) {
            groups.set(context.key, { ...context, spending: createAmountTotal(), spendCount: 0 });
        }
        const group = groups.get(context.key);
        group.spending.add(transaction.amount);
        group.spendCount++;
    }

    return Array.from(groups.values(), ({ key, name, spending, spendCount }) => ({
        key, name, totalRecordedSpending: spending.value(), spendCount
    }));
}
