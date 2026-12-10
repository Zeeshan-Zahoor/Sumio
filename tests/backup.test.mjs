import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {
    abandonRestore, BACKUP_FIELDS_KEY, BackupError, backupFromSnapshot,
    commitFinancialSnapshot, getBackupPreview, parseBackup, readBackupSnapshot, recoverRestore,
    requireCurrentFinancialSnapshot, withFinancialLock,
    restoreBackup, RESTORE_JOURNAL_KEY, snapshotFromBackup
} from "../backup.js";
import { keepFinancialSnapshot, recoverFinancialView, requireFinancialCheckpoint, saveCoordinatedSnapshot } from "../financial-coordination.js";

const date = "2026-12-10T08:00:00.000Z";
const empty = { partitions: [], totalBalance: 0 };
function currentBackup() {
    const expense = {
        expenseName: "Food", expenseAllocatedAmount: 100, expenseRemainingAmount: 70,
        expenseDetailsTotal: 25, labelColor: "gold",
        expenseDetails: [{
            subDetailName: "Market", subDetailTotal: 29, extra: ["keep", null],
            subDetailList: [
                { amount: 10.125, remark: "Dinner", createdAt: date, memo: { tag: "dining" } },
                { amount: 4, remark: "Coffee" },
                { amount: 14, remark: "Fruit", createdAt: "2026-02-30T08:00:00Z" },
                { amount: 6.125, remark: "Credited on Thu Dec 10 2026", iscreditAmount: true }
            ]
        }]
    };
    const section = { name: "Home", allocatedAmount: 120, remainingAmount: 70, expenses: [expense], memo: true };
    return { partitions: [section, { ...section, expenses: [] }], totalBalance: 100.75, metadata: { notes: ["imported"] } };
}

class MemoryStorage {
    values = new Map();
    fail = () => false;

    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) {
        if (this.fail(key, String(value))) throw new DOMException("Quota reached", "QuotaExceededError");
        this.values.set(key, String(value));
    }
    removeItem(key) {
        if (this.fail(key, null)) throw new DOMException("Storage unavailable", "QuotaExceededError");
        this.values.delete(key);
    }
}

function originalStorage() {
    const storage = new MemoryStorage();
    storage.setItem("partitions", ' [ "Previous section" ] ');
    storage.setItem("totalBalance", "45.25");
    storage.setItem(BACKUP_FIELDS_KEY, '{"previous":true}');
    storage.setItem("theme", "ivory");
    return storage;
}

function interruptedRestore(storage, writtenKeys) {
    const before = readBackupSnapshot(storage);
    const data = currentBackup();
    const after = {
        partitions: JSON.stringify(data.partitions),
        totalBalance: String(data.totalBalance),
        [BACKUP_FIELDS_KEY]: JSON.stringify({ metadata: data.metadata })
    };
    storage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify({ version: 1, before, after }));
    for (const key of Object.keys(after).slice(0, writtenKeys)) storage.setItem(key, after[key]);
    return { before, after };
}

test("current and timestamp-free backups preserve duplicates, dates and saved amounts", () => {
    const data = currentBackup();
    assert.deepEqual(parseBackup(JSON.stringify(data)), data);
    assert.deepEqual(getBackupPreview(data), {
        walletBalance: 100.75, partitionCount: 2, expenseCount: 1, spendCount: 3, creditCount: 1,
        undatedSpendCount: 1, invalidTimestampCount: 1
    });
    for (const row of data.partitions[0].expenses[0].expenseDetails[0].subDetailList) delete row.createdAt;
    data.partitions.push("Older name-only section");
    data.partitions[0].remainingAmount = -20;
    assert.deepEqual(parseBackup(JSON.stringify(data)), data);
    assert.equal(getBackupPreview(data).undatedSpendCount, 3);
    assert.equal(getBackupPreview(data).invalidTimestampCount, 0);
    assert.deepEqual(parseBackup(JSON.stringify(empty)), empty);
});

test("invalid JSON and malformed top-level and nested shapes produce validation errors", () => {
    for (const text of ["{", "null", "[]", "{}", '{"partitions":[]}', '{"totalBalance":1,"partitions":{}}']) {
        assert.throws(() => parseBackup(text), BackupError);
    }
    const invalid = [
        [data => { data.partitions[0] = null; }, /Partition 1 must/],
        [data => { delete data.partitions[0].remainingAmount; }, /remaining amount/],
        [data => { data.partitions[0].expenses = {}; }, /expenses must be a list/],
        [data => { data.partitions[0].expenses[0].expenseDetails[0].subDetailList = {}; }, /entries must be a list/],
        [data => { data.partitions[0].expenses[0].expenseDetails[0].subDetailList[0].iscreditAmount = "true"; }, /credit flag/],
        [data => { delete data.partitions[0].expenses[0].expenseDetails[0].subDetailList[0].remark; }, /remark must be text/]
    ];
    for (const [change, message] of invalid) {
        const data = currentBackup();
        change(data);
        assert.throws(() => parseBackup(JSON.stringify(data)), message);
    }
});

test("invalid monetary values are rejected without coercion", () => {
    for (const token of ["null", '"1.25"', "true", "1e999", "1e-999", "9007199254740992"]) {
        assert.throws(() => parseBackup(`{"partitions":[],"totalBalance":${token}}`), BackupError);
    }
    assert.throws(() => parseBackup('{"partitions":[],"totalBalance":0,"unknown":1e999}'), /outside the supported range/);
    const data = currentBackup();
    data.partitions[0].expenses[0].expenseDetails[0].subDetailList[0].amount = -0.01;
    assert.throws(() => parseBackup(JSON.stringify(data)), /nonnegative/);
    assert.equal(parseBackup('{"partitions":[],"totalBalance":0e-999}').totalBalance, 0);
});

test("preview and restore leave source backups immutable and round-trip unknown fields", () => {
    const data = parseBackup(JSON.stringify(currentBackup()).replace('"metadata":', '"__proto__":{"keep":true},"metadata":'));
    const before = JSON.stringify(data);
    function freeze(value) {
        if (value && typeof value === "object") {
            Object.values(value).forEach(freeze);
            Object.freeze(value);
        }
    }
    freeze(data);
    const storage = originalStorage();
    getBackupPreview(data);
    restoreBackup(storage, data, readBackupSnapshot(storage));
    assert.equal(JSON.stringify(data), before);
    assert.deepEqual(parseBackup(JSON.stringify(backupFromSnapshot(readBackupSnapshot(storage)))), data);
    assert.equal(storage.getItem("theme"), "ivory");
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
    restoreBackup(storage, empty, readBackupSnapshot(storage));
    assert.deepEqual(backupFromSnapshot(readBackupSnapshot(storage)), empty);
    assert.equal(storage.getItem(BACKUP_FIELDS_KEY), null);
});

test("rejected validation and stale previews cause no writes", () => {
    const storage = originalStorage();
    const before = readBackupSnapshot(storage);
    assert.throws(() => restoreBackup(storage, { partitions: [] }, before), BackupError);
    assert.deepEqual(readBackupSnapshot(storage), before);
    storage.setItem("totalBalance", "48");
    assert.throws(() => restoreBackup(storage, empty, before), { code: "conflict" });
    assert.equal(storage.getItem("totalBalance"), "48");
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
});

test("a full storage area rejects the restore before changing the financial keys", () => {
    const storage = originalStorage();
    const before = readBackupSnapshot(storage);
    storage.fail = key => key === RESTORE_JOURNAL_KEY;
    assert.throws(() => restoreBackup(storage, empty, before), { code: "storage" });
    assert.deepEqual(readBackupSnapshot(storage), before);
});

test("a failed second or third write rolls back earlier writes", () => {
    for (const failKey of ["totalBalance", BACKUP_FIELDS_KEY]) {
        const storage = originalStorage();
        const before = readBackupSnapshot(storage);
        storage.fail = (key, value) => key === failKey && value !== before[key];
        assert.throws(() => restoreBackup(storage, currentBackup(), before), { code: "storage" });
        assert.deepEqual(readBackupSnapshot(storage), before);
        assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
    }
});

test("recovery handles termination after any write and preserves a completed restore", () => {
    for (let written = 0; written <= 3; written++) {
        const storage = originalStorage();
        const { before, after } = interruptedRestore(storage, written);
        assert.equal(recoverRestore(storage).status, written === 3 ? "completed" : "reverted");
        assert.deepEqual(readBackupSnapshot(storage), written === 3 ? after : before);
        assert.equal(recoverRestore(storage).status, "none");
    }
});

test("recovery remains retryable after another failed write and restores missing original keys", () => {
    const storage = new MemoryStorage();
    const { before } = interruptedRestore(storage, 2);
    storage.fail = key => key === "partitions";
    assert.equal(recoverRestore(storage).status, "pending");
    assert.equal(storage.getItem("totalBalance"), null);
    assert.notEqual(storage.getItem(RESTORE_JOURNAL_KEY), null);
    storage.fail = () => false;
    assert.equal(recoverRestore(storage).status, "reverted");
    assert.deepEqual(readBackupSnapshot(storage), before);
});

test("recovery detects divergent and corrupt journals without changing saved financial data", () => {
    const storage = originalStorage();
    interruptedRestore(storage, 1);
    storage.setItem("totalBalance", "4321");
    const newer = readBackupSnapshot(storage);
    const result = recoverRestore(storage);
    assert.equal(result.status, "conflict");
    assert.deepEqual(readBackupSnapshot(storage), newer);
    assert.throws(() => abandonRestore(storage, "stale token"), { code: "conflict" });
    assert.deepEqual(readBackupSnapshot(storage), newer);
    abandonRestore(storage, result.journal);
    assert.deepEqual(readBackupSnapshot(storage), newer);
    storage.setItem(RESTORE_JOURNAL_KEY, "corrupt");
    assert.equal(recoverRestore(storage).status, "conflict");
    assert.deepEqual(readBackupSnapshot(storage), newer);
});

test("stale financial edits cannot overwrite a restore with a queued write", async () => {
    const storage = originalStorage();
    const before = readBackupSnapshot(storage);
    const restore = withFinancialLock(navigator.locks, () => restoreBackup(storage, currentBackup(), before));
    const staleEdit = withFinancialLock(navigator.locks, () => {
        commitFinancialSnapshot(storage, before, { ...before, totalBalance: "44.25" });
    });
    const rejected = assert.rejects(staleEdit, { code: "conflict" });
    await restore;
    await rejected;
    assert.deepEqual(backupFromSnapshot(readBackupSnapshot(storage)), currentBackup());
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
});

test("recovery and a queued financial mutation do not interleave", async () => {
    const storage = originalStorage();
    const { before } = interruptedRestore(storage, 1);
    const partial = readBackupSnapshot(storage);
    const rejected = assert.rejects(withFinancialLock(navigator.locks, () => {
        requireCurrentFinancialSnapshot(storage, partial);
    }), { code: "conflict" });
    const recovery = withFinancialLock(navigator.locks, () => recoverRestore(storage));
    await rejected;
    assert.equal((await recovery).status, "reverted");
    const after = { ...before, partitions: '["A newer committed partition"]', totalBalance: "55.25" };
    await withFinancialLock(navigator.locks, () => commitFinancialSnapshot(storage, before, after));
    assert.equal((await withFinancialLock(navigator.locks, () => recoverRestore(storage))).status, "none");
    assert.deepEqual(readBackupSnapshot(storage), after);
});

test("an ordinary multi-key write rolls back on quota failure and releases the lock", async () => {
    const storage = originalStorage();
    const before = readBackupSnapshot(storage);
    const after = { ...before, partitions: '["Updated"]', totalBalance: "45" };
    storage.fail = (key, value) => key === "totalBalance" && value === after.totalBalance;
    await assert.rejects(withFinancialLock(navigator.locks, () => {
        commitFinancialSnapshot(storage, before, after);
    }), { code: "storage" });
    assert.deepEqual(readBackupSnapshot(storage), before);
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
    storage.fail = () => false;
    await withFinancialLock(navigator.locks, () => commitFinancialSnapshot(storage, before, after));
    assert.deepEqual(readBackupSnapshot(storage), after);
});

test("ordinary single-key writes are atomic and unsupported browsers never execute writes", async () => {
    const storage = originalStorage();
    const before = readBackupSnapshot(storage);
    const change = () => commitFinancialSnapshot(storage, before, { ...before, totalBalance: "10" });
    await assert.rejects(withFinancialLock(undefined, change), { code: "unsupported" });
    storage.fail = key => key === "totalBalance";
    await assert.rejects(withFinancialLock(navigator.locks, change), { code: "storage" });
    assert.deepEqual(readBackupSnapshot(storage), before);
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
});

test("interrupted ordinary multi-key writes roll back and retain their operation type", async () => {
    const storage = originalStorage();
    const { before } = interruptedRestore(storage, 2);
    const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_KEY));
    storage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify({ ...journal, kind: "change" }));
    assert.deepEqual(await withFinancialLock(navigator.locks, () => recoverRestore(storage)), {
        status: "reverted", kind: "change"
    });
    assert.deepEqual(readBackupSnapshot(storage), before);
});

function memoryCheckpoint() {
    let value;
    return {
        fail: false,
        async read() { return value; },
        async write(data) {
            if (this.fail) throw new Error("Checkpoint write failed");
            value = data;
        }
    };
}

const digestFixture = value => createHash("sha256").update(value).digest("hex");

test("a stale LocalStorage replica cannot bypass the shared checkpoint after restore", async () => {
    const storage = originalStorage();
    const checkpoint = memoryCheckpoint();
    const { snapshot: before } = await recoverFinancialView(storage, checkpoint);
    await saveCoordinatedSnapshot(storage, checkpoint, before, snapshotFromBackup(currentBackup()), "restore");
    const cachedReplica = originalStorage();
    requireCurrentFinancialSnapshot(cachedReplica, before);
    await assert.rejects(requireFinancialCheckpoint(checkpoint, before), { code: "conflict" });
    assert.deepEqual(backupFromSnapshot(readBackupSnapshot(storage)), currentBackup());
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
});

test("a pending checkpoint can recover each interrupted prefix across reloads", async () => {
    for (let written = 0; written <= 3; written++) {
        const storage = originalStorage();
        const checkpoint = memoryCheckpoint();
        const { before, after } = interruptedRestore(storage, written);
        const raw = storage.getItem(RESTORE_JOURNAL_KEY);
        await checkpoint.write({
            pending: digestFixture(raw),
            before: digestFixture(JSON.stringify(before)),
            after: digestFixture(JSON.stringify(after))
        });
        const result = await recoverFinancialView(storage, checkpoint);
        assert.equal(result.status, written === 3 ? "completed" : "reverted");
        assert.deepEqual(result.snapshot, written === 3 ? after : before);
        await requireFinancialCheckpoint(checkpoint, result.snapshot);
        assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
    }
});

test("a stale replica cannot replay a journal against a newer committed checkpoint", async () => {
    const storage = originalStorage();
    const checkpoint = memoryCheckpoint();
    const { snapshot: before } = await recoverFinancialView(storage, checkpoint);
    const after = snapshotFromBackup({ ...currentBackup(), totalBalance: 110 });
    await saveCoordinatedSnapshot(storage, checkpoint, before, after);
    const staleReplica = originalStorage();
    interruptedRestore(staleReplica, 1);
    const staleSnapshot = readBackupSnapshot(staleReplica);
    assert.equal((await recoverFinancialView(staleReplica, checkpoint)).status, "conflict");
    assert.deepEqual(readBackupSnapshot(staleReplica), staleSnapshot);
    assert.deepEqual(readBackupSnapshot(storage), after);
});

test("coordinated writes never report success when journal quota or checkpoint writes fail", async () => {
    const storage = originalStorage();
    const checkpoint = memoryCheckpoint();
    const { snapshot: before } = await recoverFinancialView(storage, checkpoint);
    const after = snapshotFromBackup(currentBackup());
    storage.fail = key => key === RESTORE_JOURNAL_KEY;
    await assert.rejects(saveCoordinatedSnapshot(storage, checkpoint, before, after), { code: "storage" });
    assert.deepEqual(readBackupSnapshot(storage), before);
    storage.fail = (_key, value) => value === after.totalBalance;
    await assert.rejects(saveCoordinatedSnapshot(storage, checkpoint, before, after), { code: "storage" });
    assert.deepEqual(readBackupSnapshot(storage), before);
    storage.fail = () => false;
    checkpoint.fail = true;
    await assert.rejects(saveCoordinatedSnapshot(storage, checkpoint, before, after), { code: "storage" });
    assert.deepEqual(readBackupSnapshot(storage), before);
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null);
});

test("a reviewed recovery conflict cannot replace a checkpoint that changed afterward", async () => {
    const storage = originalStorage();
    const checkpoint = memoryCheckpoint();
    const { before, after } = interruptedRestore(storage, 1);
    const raw = storage.getItem(RESTORE_JOURNAL_KEY);
    await checkpoint.write({
        pending: digestFixture(raw),
        before: digestFixture(JSON.stringify(before)),
        after: digestFixture(JSON.stringify(after))
    });
    storage.setItem("totalBalance", "4321");
    const review = await recoverFinancialView(storage, checkpoint);
    assert.equal(review.canKeep, true);
    await checkpoint.write({ current: digestFixture(JSON.stringify(after)) });
    await assert.rejects(keepFinancialSnapshot(storage, checkpoint, review), { code: "conflict" });
    assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), raw);
    assert.deepEqual(await checkpoint.read(), { current: digestFixture(JSON.stringify(after)) });
});
