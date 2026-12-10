import { projectTransactions, summarizeTransactions } from "./analytics.js";
import { getWalletBalance } from "./finance.js";

export const RESTORE_JOURNAL_KEY = "sumio.restoreJournal";
export const BACKUP_FIELDS_KEY = "sumio.backupFields";
const SNAPSHOT_KEYS = ["partitions", "totalBalance", BACKUP_FIELDS_KEY];

export class BackupError extends Error {
    constructor(message, code = "invalid") {
        super(message);
        this.code = code;
    }
}

export async function withFinancialLock(locks, action) {
    if (typeof locks?.request !== "function") {
        throw new BackupError("This browser can view records but needs Web Locks to save changes safely.", "unsupported");
    }
    return locks.request(RESTORE_JOURNAL_KEY, async () => action());
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function requireType(condition, path, expected) {
    if (!condition) throw new BackupError(`${path} must be ${expected}.`);
}

function requireAmount(value, path, allowNegative = true) {
    // Saved balances can be negative after removing a credit that was spent.
    requireType(Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
        && (allowNegative || value >= 0), path,
    allowNegative ? "a finite amount within the supported range" : "a nonnegative, finite amount within the supported range");
}

function requireList(value, path) {
    requireType(Array.isArray(value), path, "a list");
}

function validateBackup(data) {
    requireType(isRecord(data), "The backup", "an object");
    requireAmount(data.totalBalance, "Wallet balance");
    requireList(data.partitions, "Partitions");

    data.partitions.forEach((partition, partitionIndex) => {
        // Older versions also understood a section saved as just its name.
        if (typeof partition === "string") return;
        const section = `Partition ${partitionIndex + 1}`;
        requireType(isRecord(partition), section, "an object or a legacy partition name");
        requireType(typeof partition.name === "string", `${section} name`, "text");
        requireAmount(partition.allocatedAmount, `${section} allocated amount`);
        requireAmount(partition.remainingAmount, `${section} remaining amount`);
        requireList(partition.expenses, `${section} expenses`);

        partition.expenses.forEach((expense, expenseIndex) => {
            const category = `${section}, expense ${expenseIndex + 1}`;
            requireType(isRecord(expense), category, "an object");
            requireType(typeof expense.expenseName === "string", `${category} name`, "text");
            requireAmount(expense.expenseAllocatedAmount, `${category} allocated amount`);
            requireAmount(expense.expenseRemainingAmount, `${category} remaining amount`);
            requireAmount(expense.expenseDetailsTotal, `${category} saved subtotal`);
            requireList(expense.expenseDetails, `${category} sub-details`);

            expense.expenseDetails.forEach((detail, detailIndex) => {
                const subDetail = `${category}, sub-detail ${detailIndex + 1}`;
                requireType(isRecord(detail), subDetail, "an object");
                requireType(typeof detail.subDetailName === "string", `${subDetail} name`, "text");
                requireAmount(detail.subDetailTotal, `${subDetail} saved subtotal`);
                requireList(detail.subDetailList, `${subDetail} entries`);

                detail.subDetailList.forEach((entry, entryIndex) => {
                    const item = `${subDetail}, entry ${entryIndex + 1}`;
                    requireType(isRecord(entry), item, "an object");
                    requireAmount(entry.amount, `${item} amount`, false);
                    requireType(typeof entry.remark === "string", `${item} remark`, "text");
                    if (Object.hasOwn(entry, "iscreditAmount")) {
                        requireType(typeof entry.iscreditAmount === "boolean", `${item} credit flag`, "true or false");
                    }
                });
            });
        });
    });
}

export function parseBackup(text) {
    let data;
    try {
        data = JSON.parse(text, (key, value, context) => {
            // JSON.parse can turn numeric overflow into Infinity, which a later
            // JSON.stringify would silently replace with null.
            if (typeof value === "number" && (!Number.isFinite(value)
                || (value === 0 && /[1-9]/.test(context?.source?.split(/e/i)[0] ?? "")))) {
                throw new BackupError("The file contains a number outside the supported range.");
            }
            return value;
        });
    } catch (error) {
        if (error instanceof BackupError) throw error;
        throw new BackupError("The selected file is not valid JSON.");
    }
    validateBackup(data);
    return data;
}

export function getBackupPreview(data) {
    const rows = projectTransactions(data.partitions);
    const { spendCount, creditCount } = summarizeTransactions(rows);
    return {
        walletBalance: getWalletBalance(data.totalBalance),
        partitionCount: data.partitions.length,
        expenseCount: data.partitions.reduce((count, partition) => count + (partition.expenses?.length ?? 0), 0),
        spendCount,
        creditCount,
        undatedSpendCount: rows.filter(row => row.type === "spend" && row.dateStatus === "missing").length,
        invalidTimestampCount: rows.filter(row => row.dateStatus === "invalid").length
    };
}

export function readBackupSnapshot(storage) {
    return Object.fromEntries(SNAPSHOT_KEYS.map(key => [key, storage.getItem(key)]));
}

export function backupFromSnapshot(snapshot) {
    const fields = snapshot[BACKUP_FIELDS_KEY] === null ? {} : JSON.parse(snapshot[BACKUP_FIELDS_KEY]);
    requireType(isRecord(fields), "Saved backup metadata", "an object");
    return {
        ...fields,
        partitions: snapshot.partitions === null ? [] : JSON.parse(snapshot.partitions),
        totalBalance: snapshot.totalBalance === null ? 0 : JSON.parse(snapshot.totalBalance)
    };
}

function matchesSnapshot(left, right) {
    return SNAPSHOT_KEYS.every(key => left[key] === right[key]);
}

function writeValue(storage, key, value) {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
}

function readJournal(raw) {
    function isSnapshot(snapshot) {
        return isRecord(snapshot) && SNAPSHOT_KEYS.every(key => snapshot[key] === null || typeof snapshot[key] === "string");
    }
    try {
        const journal = JSON.parse(raw);
        if (journal?.version !== 1 || !isSnapshot(journal.before) || !isSnapshot(journal.after)) return null;
        validateBackup(backupFromSnapshot(journal.after));
        return journal;
    } catch {
        return null;
    }
}

function requireUnchanged(storage, snapshot, journal) {
    if (storage.getItem(RESTORE_JOURNAL_KEY) !== journal || !matchesSnapshot(readBackupSnapshot(storage), snapshot)) {
        throw new BackupError("The saved records changed in another tab. Choose the backup again to review the restore.", "conflict");
    }
}

export function requireCurrentFinancialSnapshot(storage, snapshot) {
    requireUnchanged(storage, snapshot, null);
}

// A restore touches only the keys in this journal, in order. An incomplete
// prefix can be rolled back in reverse order, even if recovery is interrupted.
export function recoverRestore(storage, { retainJournal = false, allowRollback = true, expectedJournal } = {}) {
    const raw = storage.getItem(RESTORE_JOURNAL_KEY);
    if (expectedJournal !== undefined && raw !== expectedJournal) return { status: "pending", journal: raw };
    if (raw === null) return { status: "none" };

    const journal = readJournal(raw);
    if (!journal) return { status: "conflict", journal: raw };
    const { before, after } = journal;
    const current = readBackupSnapshot(storage);
    const result = { journal: raw, original: before };
    const changedKeys = SNAPSHOT_KEYS.filter(key => before[key] !== after[key]);
    const committed = matchesSnapshot(current, after);
    const written = changedKeys.findIndex(key => current[key] !== after[key]);

    if (!committed && (written < 0 || !changedKeys.slice(written).every(key => current[key] === before[key])
        || SNAPSHOT_KEYS.some(key => before[key] === after[key] && current[key] !== before[key])
        || (!allowRollback && written > 0))) {
        // A different snapshot may belong to a newer session. Never replay the
        // journal over data that does not match the exact interrupted write.
        return { ...result, status: "conflict" };
    }

    try {
        if (!committed) {
            for (const key of changedKeys.slice(0, written).reverse()) {
                requireUnchanged(storage, current, raw);
                writeValue(storage, key, before[key]);
                current[key] = before[key];
            }
        }
        requireUnchanged(storage, current, raw);
        if (!retainJournal) storage.removeItem(RESTORE_JOURNAL_KEY);
        return { status: committed ? "completed" : "reverted", kind: journal.kind ?? "restore" };
    } catch (error) {
        return { ...result, status: error.code === "conflict" ? "conflict" : "pending" };
    }
}

export function snapshotFromBackup(data) {
    validateBackup(data);
    const { partitions, totalBalance, ...fields } = data;
    return {
        partitions: JSON.stringify(partitions),
        totalBalance: String(totalBalance),
        [BACKUP_FIELDS_KEY]: Object.keys(fields).length ? JSON.stringify(fields) : null
    };
}

export function restoreBackup(storage, data, before) {
    commitFinancialSnapshot(storage, before, snapshotFromBackup(data), "restore");
}

export function prepareFinancialSnapshot(storage, before, after, kind, journalId) {
    validateBackup(backupFromSnapshot(after));
    requireUnchanged(storage, before, null);
    const changed = SNAPSHOT_KEYS.filter(key => before[key] !== after[key]);
    if (changed.length === 0) return;
    const raw = JSON.stringify({ version: 1, kind, before, after, journalId });
    try {
        storage.setItem(RESTORE_JOURNAL_KEY, raw);
    } catch {
        throw new BackupError("There is not enough available browser storage to save this change. Your records were kept.", "storage");
    }

    return { raw, before, after, changed };
}

export function writePreparedSnapshot(storage, { raw, before, after, changed }) {
    const current = { ...before };
    for (const key of changed) {
        requireUnchanged(storage, current, raw);
        writeValue(storage, key, after[key]);
        current[key] = after[key];
    }
    requireUnchanged(storage, after, raw);
}

// The caller holds the financial lock from the initial read through this write.
export function commitFinancialSnapshot(storage, before, after, kind = "change") {
    const prepared = prepareFinancialSnapshot(storage, before, after, kind);
    if (!prepared) return;
    try {
        writePreparedSnapshot(storage, prepared);
        storage.removeItem(RESTORE_JOURNAL_KEY);
    } catch {
        const result = recoverRestore(storage);
        if (result.status === "completed") return;
        if (result.status === "reverted") {
            throw new BackupError("The browser could not save the change. Your original records were kept.", "storage");
        }
        throw new BackupError("The change was interrupted and needs recovery.", "recovery");
    }
}

export function abandonRestore(storage, journal) {
    if (storage.getItem(RESTORE_JOURNAL_KEY) !== journal) {
        throw new BackupError("The recovery state changed. Reload to check it again.", "conflict");
    }
    storage.removeItem(RESTORE_JOURNAL_KEY);
}
