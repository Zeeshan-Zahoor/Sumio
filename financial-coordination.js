import {
    abandonRestore, BackupError, prepareFinancialSnapshot, readBackupSnapshot,
    recoverRestore, RESTORE_JOURNAL_KEY, writePreparedSnapshot
} from "./backup.js";

// LocalStorage remains the source of financial records. IndexedDB gives each
// tab a durable fingerprint that cannot lag behind like a tab's storage cache.
export function openFinancialCheckpoint(factory) {
    return new Promise((resolve, reject) => {
        const request = factory.open("sumio-financial-coordination", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("checkpoint");
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("The financial checkpoint is unavailable."));
        request.onsuccess = () => {
            const database = request.result;
            database.onversionchange = () => database.close();
            const access = operation => new Promise((done, fail) => {
                const transaction = operation
                    ? database.transaction("checkpoint", "readwrite", { durability: "strict" })
                    : database.transaction("checkpoint", "readonly");
                const store = transaction.objectStore("checkpoint");
                const result = operation ? store.put(operation, "current") : store.get("current");
                transaction.oncomplete = () => done(result.result);
                transaction.onabort = () => fail(transaction.error);
            });
            resolve({ read: () => access(), write: access });
        };
    });
}

async function fingerprint(value) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

const snapshotFingerprint = snapshot => fingerprint(JSON.stringify(snapshot));

export async function requireFinancialCheckpoint(checkpoint, snapshot) {
    const record = await checkpoint.read();
    if (!record?.current || record.current !== await snapshotFingerprint(snapshot)) {
        throw new BackupError("The saved records changed in another tab. Review the latest records and try again.", "conflict");
    }
}

// All coordinator methods run under the shared financial Web Lock. The local
// journal is kept until the independent checkpoint confirms the final snapshot.
export async function recoverFinancialView(storage, checkpoint) {
    const record = await checkpoint.read();
    let snapshot, journal, digest, journalDigest;
    for (let attempt = 0; attempt < 10; attempt++) {
        snapshot = readBackupSnapshot(storage);
        journal = storage.getItem(RESTORE_JOURNAL_KEY);
        digest = await snapshotFingerprint(snapshot);
        journalDigest = journal === null ? null : await fingerprint(journal);
        if (!record || record.current === digest || record.pending === journalDigest) break;
        // A browser can deliver the storage update after the next lock grant.
        await new Promise(resolve => setTimeout(resolve, 50));
    }

    if (record?.pending && record.pending !== journalDigest) {
        return { status: "pending", journal };
    }
    if (record?.current && record.current !== digest) {
        return { status: "conflict", journal, snapshot };
    }

    const recovery = recoverRestore(storage, {
        retainJournal: true, allowRollback: !record?.current, expectedJournal: journal
    });
    if (recovery.status === "conflict" || recovery.status === "pending") {
        return { ...recovery, snapshot, record, canKeep: !record?.current && recovery.status === "conflict" };
    }
    const current = readBackupSnapshot(storage);
    const currentDigest = await snapshotFingerprint(current);
    if ((record?.pending && ![record.before, record.after].includes(currentDigest))
        || (record?.current && record.current !== currentDigest)) {
        return { status: "conflict", journal, snapshot: current };
    }
    if (!record?.current) await checkpoint.write({ current: currentDigest });
    if (journal !== null) abandonRestore(storage, journal);
    return { ...recovery, snapshot: current };
}

export async function saveCoordinatedSnapshot(storage, checkpoint, before, after, kind = "change") {
    const prepared = prepareFinancialSnapshot(storage, before, after, kind);
    if (!prepared) return;
    const [original, updated, journalDigest] = await Promise.all([
        snapshotFingerprint(before), snapshotFingerprint(after), fingerprint(prepared.raw)
    ]);

    try {
        await checkpoint.write({ pending: journalDigest, before: original, after: updated });
        writePreparedSnapshot(storage, prepared);
        await checkpoint.write({ current: updated });
        abandonRestore(storage, prepared.raw);
    } catch {
        try {
            const result = await recoverFinancialView(storage, checkpoint);
            if (result.status === "completed") return;
            if (result.status === "reverted") {
                throw new BackupError("The browser could not save the change. Your original records were kept.", "storage");
            }
        } catch (error) {
            if (error?.code === "storage") throw error;
        }
        throw new BackupError("The change was interrupted and needs recovery.", "recovery");
    }
}

export async function keepFinancialSnapshot(storage, checkpoint, { journal, snapshot: reviewed, canKeep, record }) {
    const snapshot = readBackupSnapshot(storage);
    const current = await snapshotFingerprint(snapshot);
    const savedCheckpoint = await checkpoint.read();
    if (!canKeep || JSON.stringify(savedCheckpoint) !== JSON.stringify(record)
        || storage.getItem(RESTORE_JOURNAL_KEY) !== journal
        || (reviewed && current !== await snapshotFingerprint(reviewed))) {
        throw new BackupError("The recovery state changed. Reload to check it again.", "conflict");
    }
    await checkpoint.write({ current });
    abandonRestore(storage, journal);
}
