import {
    getExpenseFinancialSummary,
    getExpenseRemainingAmount,
    getPartitionUnassignedFunds,
    getTotalRemainingPartitionFunds
} from "./finance.js";
import { readTransactionTimestamp } from "./analytics.js";
import {
    formatOverviewAmount,
    formatPartitionUtilization,
    getPartitionOverview,
    renderFinancialOverview
} from "./overview.js";
import { createHistoryView, resolveHistoryPath } from "./history.js";
import { createAnalyticsView } from "./analytics-view.js";
import {
    BACKUP_FIELDS_KEY,
    BackupError,
    backupFromSnapshot,
    getBackupPreview,
    parseBackup,
    readBackupSnapshot,
    requireCurrentFinancialSnapshot,
    snapshotFromBackup,
    RESTORE_JOURNAL_KEY,
    withFinancialLock
} from "./backup.js";
import {
    keepFinancialSnapshot,
    openFinancialCheckpoint,
    recoverFinancialView,
    requireFinancialCheckpoint,
    saveCoordinatedSnapshot
} from "./financial-coordination.js";

import { prepareFinancialWorker, watchWaitingWorker } from "./pwa-setup.js";
import { manageAppShell } from "./app-shell.js";

console.log("Let's Write Some JavaScript");

// DOM Elements that are global/static
const editAmount_Win = document.getElementsByClassName("edit-amount-modal")[0];
const overviewPage = document.querySelector(".overview-page");
const historyPage = document.getElementById("history");
const analyticsPage = document.getElementById("analytics");
const views = { "#overview": overviewPage, "#history": historyPage, "#analytics": analyticsPage };
const currentView = () => Object.values(views).find(view => !view.hidden) ?? overviewPage;
const viewNav = document.querySelector(".view-nav");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const enteredAmountInput = document.getElementById("entered-amount");
const partitionContainer = document.getElementsByClassName("partition-container")[0]; // this is the wrapper that holds partition cards
const addPartitionBtn = document.getElementById("add-partition-btn");

// Modal Elements
const expenseModal = document.getElementById("expense-modal");
const expenseInput = document.getElementById("expense-input");
const expenseInputAmount = document.getElementById("expense-input-amount");
const saveExpenseBtn = document.getElementById("save-expense-btn");
const cancelExpenseBtn = document.getElementById("cancel-expense-btn");

const partitionModal = document.getElementById("partition-modal");
const partitionInputName = document.getElementById("partition-input-name");
const partitionInputAmount = document.getElementById("partition-input-amount");

// Expense details modal (existing)
const expenseDetails_Model = document.getElementById("modal-content-pad");
const allocatedProgressRing = document.getElementById("progress-ring-allocated");
const remainingProgressionRing = document.getElementById("progress-ring-remaining");

const enterSubDetailName = document.getElementById('enter-sub-detail-name-btn')
const cancelSubDetailName = document.getElementById('cancel-sub-detail-name-btn')


window.addEventListener("offline", () => {
    showToast(canWriteFinancialRecords() ? "You’re offline. Changes will still be saved." : "You’re offline.", "info");
});

window.addEventListener("online", () => {
    showToast("Back online", "success");
});

// Keep native scrolling available offline and pause it behind existing overlays.
const dashboardScroll = {
    start() { currentView().classList.remove("scroll-paused"); },
    stop() { currentView().classList.add("scroll-paused"); }
};

// App state
let totalBalance = 0;
let partitions = [];
let loadedFinancialSnapshot;
let financialController;
let financialCheckpoint;

// Track which partition index the expense modal is currently adding to
let activePartitionIndex = null;
let activeExpenseIndex = null;


// Amounts may come from number inputs or contenteditable text that has been
// formatted with Indian-style commas. Keep all numeric validation consistent.
const parseAmount = (value) => Number(String(value ?? "").replace(/,/g, "").trim());
const hasAmount = (value) => String(value ?? "").trim() !== "";
const isValidAmount = (amount) => Number.isFinite(amount) && amount >= 0;
const restoreNoticeKey = "sumio.restoreNotice";
const financialNoticeKey = "sumio.financialNotice";
const setupMessages = {
    "setting-up": "Setting up Sumio for safe, offline saving…",
    unsupported: "Read-only mode. Use a current browser that supports secure local storage and Web Locks. You can export saved records from Settings.",
    "registration-failed": "Offline setup couldn’t finish. Check your connection and allow site storage, then retry.",
    "waiting-for-worker": "Sumio is still waiting for offline setup. Check your connection, close other Sumio windows and retry.",
    "incompatible-worker": "Read-only mode. Close all Sumio tabs and installed windows, then reopen Sumio to finish updating.",
    "checkpoint-unavailable": "Read-only mode. Allow site storage in your browser, then retry. You can export saved records from Settings.",
    recovery: "Sumio needs to verify your saved records before you can make changes."
};
const financialActions = [
    ".add-amount-icon", ".edit-amount-btn", "#add-partition-btn", ".add-expense-btn", ".delete-btn",
    ".delete-expense-btn", ".add-from-partition", ".add-sub-detail-btn", ".spend-btn", ".credit-btn",
    ".clear-detail-btn", ".clear-credit-detail-btn", ".delete-sub-detail-btn", "#reset-btn"
].join(",");
const readOnlyMessage = "Saving is unavailable. Check the setup message for help.";
let setupStatus = "setting-up";
let setupRunning = false;

function syncFinancialActions(root = document) {
    const available = setupStatus === "ready" && canWriteFinancialRecords() && Boolean(loadedFinancialSnapshot);
    for (const action of root.querySelectorAll(financialActions)) {
        if (available) action.removeAttribute("aria-disabled");
        else action.setAttribute("aria-disabled", "true");
    }
}

function setSetupStatus(status) {
    setupStatus = status;
    document.body.dataset.financialState = status;
    document.getElementById("setup-status").textContent = setupMessages[status] ?? "";
    document.getElementById("setup-panel").hidden = status === "ready";
    document.getElementById("setup-complete").textContent = status === "ready" ? "Sumio is ready for offline saving." : "";
    document.getElementById("retry-setup").hidden =
        !["registration-failed", "waiting-for-worker", "checkpoint-unavailable"].includes(status);
    syncFinancialActions();
}

document.addEventListener("click", event => {
    if (!event.target.closest?.(financialActions) ||
        setupStatus === "ready" && canWriteFinancialRecords() && loadedFinancialSnapshot) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    showToast(setupMessages[setupStatus] ?? readOnlyMessage, "info", 4500);
}, true);

const canWriteFinancialRecords = () => financialCheckpoint && financialController
    && financialController === navigator.serviceWorker?.controller;

function withFinancialWrite(action, { recovery = false } = {}) {
    return withFinancialLock(navigator.locks, () => {
        if (!canWriteFinancialRecords() || !(setupStatus === "ready" || recovery && setupStatus === "recovery")) {
            throw new BackupError(setupMessages[setupStatus] ?? readOnlyMessage, "unsupported");
        }
        return action();
    });
}

let workerRegistration;
function registerWorker() {
    if (!navigator.serviceWorker) return;
    workerRegistration ??= navigator.serviceWorker.register("./service-worker.js").then(registration => {
        watchWaitingWorker(navigator.serviceWorker, registration, waiting => {
            const note = document.getElementById("update-note");
            // Keep pending updates passive while edits or recovery are open.
            note.hidden = !waiting;
            hamburger.toggleAttribute("data-update-ready", waiting);
            hamburger.setAttribute("aria-label", waiting ? "Open settings, update ready" : "Open settings");
        });
        return registration;
    }).catch(error => {
        workerRegistration = undefined;
        throw error;
    });
    // The existing controller can work offline even if a registration update fails.
    workerRegistration.catch(() => {});
    return workerRegistration;
}

function reloadFinancialRecords(message) {
    loadedFinancialSnapshot = undefined;
    try {
        sessionStorage.setItem(financialNoticeKey, message);
    } catch {
        showToast(message, "error", 6000);
    }
    window.location.reload();
}

async function changeFinancialRecords(change, expected = loadedFinancialSnapshot) {
    const target = [activePartitionIndex, activeExpenseIndex, activeSubDetailElement];
    const targetIsCurrent = () => target[0] === activePartitionIndex
        && target[1] === activeExpenseIndex && target[2] === activeSubDetailElement;
    try {
        return await withFinancialWrite(async () => {
            if (!expected) throw new BackupError("Reload Sumio to review the saved records.", "conflict");
            await requireFinancialCheckpoint(financialCheckpoint, expected);
            if (expected !== loadedFinancialSnapshot || !targetIsCurrent()) {
                throw new BackupError("The saved records changed. Review the latest records and try again.", "conflict");
            }
            requireCurrentFinancialSnapshot(localStorage, expected);
            const originalPartitions = structuredClone(partitions);
            const originalBalance = totalBalance;
            const commit = async keys => {
                const after = { ...expected, ...keys };
                await saveCoordinatedSnapshot(localStorage, financialCheckpoint, expected, after);
                loadedFinancialSnapshot = after;
                if (!targetIsCurrent()) throw new Error("The active financial view changed.");
            };
            try {
                const result = await change(commit);
                if (!analyticsPage.hidden) analyticsView.refresh();
                return result;
            } catch (error) {
                // Stop queued handlers before releasing the lock if the draft
                // or its rendered view needs to be discarded.
                const saved = loadedFinancialSnapshot !== expected;
                if (!saved) {
                    partitions = originalPartitions;
                    totalBalance = originalBalance;
                }
                loadedFinancialSnapshot = undefined;
                if (saved) throw new BackupError("Your change was saved. Sumio reloaded to refresh the display.", "render");
                throw error;
            }
        });
    } catch (error) {
        if (error?.code === "unsupported") {
            showToast(error.message, "error", 6000);
            return;
        }
        reloadFinancialRecords(error?.code === "render" ? error.message : error?.code === "conflict"
            ? "Records changed in another Sumio tab. Your change was not saved. Review the latest records and try again."
            : "The browser could not finish this change. Review your saved records before trying again.");
    }
}
const htmlEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHTML = (value) => String(value).replace(/[&<>"']/g, character => htmlEntities[character]);

const lightModeIcon = `<svg xmlns="http://www.w3.org/2000/svg" class="theme-icon"height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="M480-360q50 0 85-35t35-85q0-50-35-85t-85-35q-50 0-85 35t-35 85q0 50 35 85t85 35Zm0 80q-83 0-141.5-58.5T280-480q0-83 58.5-141.5T480-680q83 0 141.5 58.5T680-480q0 83-58.5 141.5T480-280ZM200-440H40v-80h160v80Zm720 0H760v-80h160v80ZM440-760v-160h80v160h-80Zm0 720v-160h80v160h-80ZM256-650l-101-97 57-59 96 100-52 56Zm492 496-97-101 53-55 101 97-57 59Zm-98-550 97-101 59 57-100 96-56-52ZM154-212l101-97 55 53-97 101-59-57Zm326-268Z"/></svg>`;

const darkModeIcon = `<svg xmlns="http://www.w3.org/2000/svg" class="theme-icon" height="24px" viewBox="0 -960 960 960"
                    width="24px" fill="currentColor">
                    <path
                        d="M600-640 480-760l120-120 120 120-120 120Zm200 120-80-80 80-80 80 80-80 80ZM483-80q-84 0-157.5-32t-128-86.5Q143-253 111-326.5T79-484q0-146 93-257.5T409-880q-18 99 11 193.5T520-521q71 71 165.5 100T879-410q-26 144-138 237T483-80Zm0-80q88 0 163-44t118-121q-86-8-163-43.5T463-465q-61-61-97-138t-43-163q-77 43-120.5 118.5T159-484q0 135 94.5 229.5T483-160Zm-20-305Z" />
                </svg>`;

// Recovery and the checkpoint are completed under the same lock used by all writes.
async function initializeFinancialView() {
    if (setupRunning || setupStatus === "ready") return;
    setupRunning = true;
    setSetupStatus("setting-up");
    let recovery;
    let status;
    try {
        const registration = registerWorker();
        const canPrepare = Boolean(navigator.locks && window.indexedDB && window.crypto?.subtle);
        const prepared = await prepareFinancialWorker(navigator.serviceWorker, canPrepare, registration);
        status = prepared.status;
        financialController = prepared.controller;
        if (financialController) {
            try {
                financialCheckpoint ??= await openFinancialCheckpoint(window.indexedDB);
            } catch {
                status = "checkpoint-unavailable";
            }
        }
        const load = async () => {
            loadedFinancialSnapshot = undefined;
            if (canWriteFinancialRecords()) {
                recovery = await recoverFinancialView(localStorage, financialCheckpoint);
                if (["none", "completed", "reverted"].includes(recovery.status)) {
                    loadedFinancialSnapshot = recovery.snapshot;
                }
            } else {
                const journal = localStorage.getItem(RESTORE_JOURNAL_KEY);
                recovery = { status: journal === null ? "none" : "unsupported" };
                if (journal === null) loadedFinancialSnapshot = readBackupSnapshot(localStorage);
            }
        };
        if (navigator.locks) await withFinancialLock(navigator.locks, load);
        else await load(); // Read-only on browsers without Web Locks.
    } catch {
        loadedFinancialSnapshot = undefined;
        recovery = { status: "pending" };
    }
    setupRunning = false;
    if (["waiting-for-worker", "registration-failed"].includes(status) && navigator.serviceWorker?.controller) {
        return initializeFinancialView();
    }
    if (!loadedFinancialSnapshot) {
        setSetupStatus("recovery");
        showRestoreRecovery(recovery, status);
        return;
    }
    setSetupStatus(canWriteFinancialRecords() ? "ready" : status === "ready" ? "incompatible-worker" : status);
    const savedBalance = loadedFinancialSnapshot.totalBalance;
    if (savedBalance !== null) {
        totalBalance = parseFloat(savedBalance, 10);
    }
    try {
        const savedPartitions = JSON.parse(loadedFinancialSnapshot.partitions);
        if (Array.isArray(savedPartitions)) partitions = savedPartitions;
    } catch {
        // Leave the stored value untouched if it cannot be read.
    }

    // Ensure partitions become objects
    partitions = partitions.map(p => {

        // Normalize partition name
        const name = p.name ?? p;

        // Normalize allocated amount
        const allocatedAmount = p.allocatedAmount ?? 0;

        const remainingAmount = p.remainingAmount ?? 0;

        // Normalize expenses
        let expenses = [];

        if (Array.isArray(p.expenses)) {
            expenses = p.expenses.map(expense => {

                // Normalize expense details
                let expenseDetails = [];

                if (Array.isArray(expense.expenseDetails)) {
                    expenseDetails = expense.expenseDetails.map(detail => ({
                        ...detail,
                        subDetailName: detail.subDetailName ?? "",
                        subDetailList: Array.isArray(detail.subDetailList)
                            ? detail.subDetailList
                            : [],
                        subDetailTotal: detail.subDetailTotal ?? 0
                    }));
                }

                // New format: expense is already an object
                return {
                    ...expense,
                    expenseName: expense.expenseName ?? "",
                    expenseAllocatedAmount: expense.expenseAllocatedAmount ?? 0,
                    expenseRemainingAmount: expense.expenseRemainingAmount ?? 0,
                    expenseDetails: expenseDetails,
                    expenseDetailsTotal: expense.expenseDetailsTotal ?? 0
                };
            });
        }

        // Return normalized partition object
        return {
            ...(typeof p === "string" ? {} : p),
            name,
            allocatedAmount,
            remainingAmount,
            expenses
        };
    });



    renderAllPartitions();
    showCurrentView();
    expenseTitle.contentEditable = String(Boolean(canWriteFinancialRecords()));
    if (pendingBackup && backupDialog.open && canWriteFinancialRecords()) {
        restoreButton.disabled = false;
        backupMessage("status");
    }

    let confirmed = false;
    let financialNotice;
    try {
        confirmed = sessionStorage.getItem(restoreNoticeKey) === "complete";
        sessionStorage.removeItem(restoreNoticeKey);
        financialNotice = sessionStorage.getItem(financialNoticeKey);
        sessionStorage.removeItem(financialNoticeKey);
    } catch {
        // A notification is optional when session storage is unavailable.
    }
    if (financialNotice) {
        showToast(financialNotice, "error", 6000);
    } else if (recovery.status === "reverted") {
        const action = recovery.kind === "restore" ? "restore" : "change";
        showToast(`An interrupted ${action} was undone. Your original records were kept.`, "info", 4500);
    } else if (confirmed || (recovery.status === "completed" && recovery.kind === "restore")) {
        showToast("Backup restored successfully.", "success");
    } else if (recovery.status === "completed") {
        showToast("Your last financial change was saved.", "success");
    }
}

window.addEventListener("load", () => {
    const appTheme = document.documentElement.dataset.theme;
    document.getElementById("theme-icon").innerHTML =
        appTheme === "ivory" ? lightModeIcon : darkModeIcon;
    initializeFinancialView();
}, { once: true });
document.getElementById("retry-setup").addEventListener("click", initializeFinancialView);
navigator.serviceWorker?.addEventListener("controllerchange", () => {
    if (setupStatus === "waiting-for-worker" || setupStatus === "registration-failed") initializeFinancialView();
    else if (setupStatus === "ready" && !canWriteFinancialRecords()) {
        setSetupStatus("incompatible-worker");
        document.querySelectorAll("[contenteditable='true']").forEach(element => { element.contentEditable = "false"; });
        if (backupDialog.open) restoreButton.disabled = true;
    }
});

// Show/hide partition modal
function show_Add_Partition_Modal() {
    partitionModal.classList.remove("hide");
    dashboardScroll.stop();
}

document.querySelector(".edit-amount-btn").addEventListener("click", () => {
    show_Edit_Amount_Window();
})

// Show edit amount window
function show_Edit_Amount_Window() {
    setTimeout(() => {
        editAmount_Win.classList.remove("hide");
        dashboardScroll.stop();
        enteredAmountInput.value = `${(totalBalance)}`
    }, 150)
}

document.getElementById("entered-amount").addEventListener("keydown", (e) => {
    if (e.key == "Enter") {
        editAmount()
        editAmount_Win.classList.add("hide");
        dashboardScroll.start();
    }
})

document.querySelector(".edit-amount-modal").addEventListener("click", (e) => {
    if (e.target.classList.contains("edit-amount-modal")) {
        editAmount_Win.classList.add("hide");
        dashboardScroll.start();
    }
    setTimeout(() => {
        if (e.target.classList.contains("enter-btn")) {
            editAmount()
        }
        if (e.target.classList.contains("cancel-btn")) {
            editAmount_Win.classList.add("hide")
            dashboardScroll.start();
        }

    }, 200)
})

document.querySelector(".add-amount-icon").addEventListener("click", (e) => {
    if (e.target.closest(".add-amount-icon")) {
        const addAmountModal = document.querySelector(".add-modal");
        setTimeout(() => {
            addAmountModal.classList.remove("hide");
            dashboardScroll.stop();
            document.getElementById("adding-amount").value = "";
        }, 200)
    }
})

document.querySelector(".add-modal")?.addEventListener("click", (e) => {
    if (e.target.closest(".enter-add-btn")) {
        setTimeout(() => {
            addTotalAmount();
        }, 200);
    }

    if (e.target.closest(".cancel-add-btn")) {
        setTimeout(() => {
            document.querySelector(".add-modal").classList.add("hide");
            dashboardScroll.start();
        }, 200)
    }

    if (e.target.classList.contains("add-modal")) {
        document.querySelector(".add-modal").classList.add("hide");
        dashboardScroll.start();
    }

})
document.querySelector(".add-modal")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("input")) {
        setTimeout(() => {
            addTotalAmount();
        }, 200);
    }
})


//add amount 
const addTotalAmount = () => changeFinancialRecords(async commit => {
    const rawAmount = document.getElementById("adding-amount").value;
    const amount = parseAmount(rawAmount);

    if (!hasAmount(rawAmount) || !Number.isFinite(amount) || amount <= 0) {
        showToast("❌ Invalid Amount!", "error");
        document.querySelector(".add-modal").classList.add("hide");
        dashboardScroll.start();
        return;
    }

    totalBalance += amount;
    await commit({ totalBalance: String(totalBalance) });
    renderOverview();

    //close modal
    document.querySelector(".add-modal").classList.add("hide");
    dashboardScroll.start();
});

document.querySelector(".add-partition-section")?.addEventListener("click", (e) => {
    if (e.target.closest(".add-partition-btn")) {
        setTimeout(() => {
            show_Add_Partition_Modal()
        }, 200)
    }
})

const editAmount = () => changeFinancialRecords(async commit => {
    const rawAmount = enteredAmountInput.value.trim();
    const enteredAmount = parseAmount(rawAmount);
    if (rawAmount && Number.isFinite(enteredAmount)) {
        if (
            enteredAmount < getTotalRemainingPartitionFunds(partitions) ||
            enteredAmount > 99999999999
        ) {
            editAmount_Win.classList.add("hide");
            dashboardScroll.start();
            showToast("❌ Amount cannot be below allocated partitions or exceed the limit.", "error")
            return;
        }
        totalBalance = enteredAmount;
        await commit({ totalBalance: String(totalBalance) });
        renderOverview()
    } else {
        showToast("❌ Invalid Amount!", "error");
    }
    editAmount_Win.classList.add("hide");
    dashboardScroll.start();
});

const overviewTrashIcon = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16m-10 4v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>`;

// Create partition card (renders the partition and its own expenses)
const createPartitionCard = (partitionObj, partIndex) => {
    const partitionCard = document.createElement("div");
    partitionCard.className = "partition-card";
    partitionCard.dataset.partitionIndex = partIndex;

    const { allocated, remaining, unassigned, utilization, progress } = getPartitionOverview(partitionObj);

    partitionCard.innerHTML = `
        <div class="partition-details">
            <h3 class="partition-title" contenteditable="${Boolean(canWriteFinancialRecords())}">${escapeHTML(partitionObj.name)}</h3>
            <dl class="partition-details-inner">
                <div><dt>Remaining</dt><dd>${formatOverviewAmount(remaining)}</dd></div>
                <div><dt>Allocated</dt><dd>${formatOverviewAmount(allocated)}</dd></div>
                <div><dt>Unassigned</dt><dd>${formatOverviewAmount(unassigned)}</dd></div>
            </dl>
            <div class="partition-utilization">
                <progress max="100" value="${progress}" aria-hidden="true"></progress>
                <span>${formatPartitionUtilization(utilization)}</span>
            </div>
        </div>
        <div class="expense-container"></div>
        <div class="partition-card-btns">
            <button type="button" class="overview-button add-expense-btn" data-index="${partIndex}"><span aria-hidden="true">+</span> Add expense</button>
            <button type="button" class="overview-icon delete-btn" data-index="${partIndex}" aria-label="Delete section ${escapeHTML(partitionObj.name)}">${overviewTrashIcon}</button>
        </div>
    `;

    // Append card to the wrapper that holds all partitions
    // NOTE: partitionContainer is the element that contains all partition cards
    partitionContainer.appendChild(partitionCard);


    const title = partitionCard.querySelector(".partition-title");
    watchInlineEdits(title, ".partition-title", async () => {
        if (await updatePartitionTitle(partitionCard, partIndex)) showToast("Edited section name", "info");
    });

    // Find this card's own expense-container to render its expenses inside it
    const myExpenseContainer = partitionCard.querySelector(".expense-container");


    if (partitionObj.expenses.length === 0) {
        const message = document.createElement("div");
        message.className = "expense-message";
        message.textContent = "No expenses in this section yet.";
        myExpenseContainer.appendChild(message);
    }


    // Render each expense belonging to this partition in this container
    partitionObj.expenses.forEach((expense, expenseIndex) => {
        const card = document.createElement("div");

        card.className = "expense-card";
        card.dataset.expenseIndex = expenseIndex;
        card.innerHTML = `
            <button type="button" class="expense-details">
                <span>${escapeHTML(expense.expenseName || "Unnamed expense")}</span>
                <small>${formatOverviewAmount(getExpenseRemainingAmount(expense))} remaining</small>
                <span class="expense-chevron" aria-hidden="true">›</span>
            </button>
            <button type="button" class="overview-icon delete-expense-btn" aria-label="Delete expense ${escapeHTML(expense.expenseName)}">${overviewTrashIcon}</button>
        `;

        card.querySelector(".expense-details").addEventListener("click", () => {
            openExpense(expense.expenseName, partIndex, expenseIndex);
        });

        // Delete button for the expense (within this partition)
        card.querySelector(".delete-expense-btn").addEventListener("click", async (e) => {
            e.stopPropagation();
            const expected = loadedFinancialSnapshot;
            if (await confirmDelete()) deleteExpense(partIndex, expenseIndex, expected);
        });

        myExpenseContainer.appendChild(card);

    });

    // Add-expense button opens modal for THIS partition
    partitionCard.querySelector(".add-expense-btn").addEventListener("click", (e) => {
        const idx = Number(e.currentTarget.dataset.index);
        activePartitionIndex = idx;
        setTimeout(() => {
            expenseInput.value = "";
            expenseModal.classList.remove("hide");
            dashboardScroll.stop();
            expenseInput.focus();
        }, 200)
    });

    // Delete partition button
    partitionCard.querySelector(".delete-btn").addEventListener("click", async (e) => {
        e.stopPropagation();
        const idx = Number(e.currentTarget.dataset.index);

        const expected = loadedFinancialSnapshot;
        if (await confirmDelete()) deletePartition(idx, expected);
    });
}

const updatePartitionTitle = (partitionCard, partIndex) => changeFinancialRecords(async commit => {
    const newName = partitionCard.querySelector(".partition-title").innerText.trim();

    //update data
    if(partitions[partIndex].name === newName) return false;
    partitions[partIndex].name = newName;
    await commit({ partitions: JSON.stringify(partitions) });
    partitionCard.querySelector(".delete-btn").setAttribute("aria-label", `Delete section ${newName}`);
    renderOverview();
    return true;
});

// Delete a partition
const deletePartition = (partIndex, expected) => changeFinancialRecords(async commit => {
    partitions.splice(partIndex, 1);
    await commit({ partitions: JSON.stringify(partitions) });
    renderAllPartitions();
}, expected);

// Render (clear + create) all partitions
const renderAllPartitions = () => {
    renderOverview();
    partitionContainer.replaceChildren();
    document.getElementById("overview-empty").hidden = partitions.length !== 0;
    partitions.forEach((partitionObj, i) => createPartitionCard(partitionObj, i));
    syncFinancialActions(partitionContainer);
};

const renderOverview = () => renderFinancialOverview(overviewPage, totalBalance, partitions);

const addPartition = () => changeFinancialRecords(async commit => {
    const partitionName = partitionInputName.value.trim();
    const rawPartitionAmount = partitionInputAmount.value;
    const partitionAmount = parseAmount(rawPartitionAmount);
    if (partitionName && hasAmount(rawPartitionAmount) && isValidAmount(partitionAmount)) {
        // check if the allocated amount gets beyond the balance
        let total = 0;
        partitions.forEach((partition) => {
            total += partition.remainingAmount;
        })
        if (partitionAmount + total <= totalBalance) { // intentionally allowed 0 amount allocation
            partitions.push({ name: partitionName, allocatedAmount: partitionAmount, remainingAmount: partitionAmount, expenses: [] });
            await commit({ partitions: JSON.stringify(partitions) });
            renderAllPartitions();
            partitionInputName.value = "";
            partitionInputAmount.value = "";

            setTimeout(() => {   //add a delay for button animation
                partitionModal.classList.add("hide");
            }, 200)
            dashboardScroll.start();
        } else {
            showToast("Opps! No enough balance.", "error");
        }
    }
});

partitionModal.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("input")) {
        addPartition()
    }
})

partitionModal.addEventListener("click", (e) => {
    if (e.target.classList.contains("save-partition-btn")) {
        addPartition()
    }

    if (e.target.classList.contains("cancel-partition-btn")) {
        setTimeout(() => {   //add a delay for button animation
            partitionModal.classList.add("hide");
            dashboardScroll.start();
        }, 200)
    }
});

// Save expense inside the active partition
const saveExpense = () => changeFinancialRecords(async commit => {
    const expenseName = expenseInput.value.trim();
    const rawExpenseAmount = expenseInputAmount.value;
    const expenseAmount = parseAmount(rawExpenseAmount);

    if (activePartitionIndex === null || activePartitionIndex < 0 || activePartitionIndex >= partitions.length) {
        // No valid target partition selected
        showToast("Please open the Add button inside a partition to add an expense.", "error");

        setTimeout(() => {
            expenseModal.classList.add("hide");
        }, 200)
        dashboardScroll.start();

        return;
    }

    if (!expenseName || !hasAmount(rawExpenseAmount) || !isValidAmount(expenseAmount)) {
        showToast("Invalid expense name or amount.", "error");
        return;
    }

    //check if the allocation exceeds the partition amount
    let total = 0;
    partitions[activePartitionIndex].expenses.forEach((expense) => {
        total += expense.expenseRemainingAmount
    })
    if (total + expenseAmount <= partitions[activePartitionIndex].remainingAmount) {
        partitions[activePartitionIndex].expenses.push({
            expenseName: expenseName,
            expenseAllocatedAmount: expenseAmount,
            expenseRemainingAmount: expenseAmount,
            expenseDetails: [],
            expenseDetailsTotal: 0
        });
        await commit({ partitions: JSON.stringify(partitions) });

        renderAllPartitions();
        activePartitionIndex = null;
        expenseInput.value = "";
        expenseInputAmount.value = "";
        setTimeout(() => {
            expenseModal.classList.add("hide");
            dashboardScroll.start();
        }, 200)

    } else {
        showToast("Opps! No enough balance in the current partition.", "error");
    }
});

saveExpenseBtn.addEventListener("click", () => {
    saveExpense()
});

document.querySelector(".modal-content").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("input")) {
        saveExpense()
    }
})


// Cancel expense modal
cancelExpenseBtn?.addEventListener("click", () => {
    setTimeout(() => {
        expenseModal.classList.add("hide");
    }, 200)
    dashboardScroll.start();
    activePartitionIndex = null;
});

// Delete an expense from a partition
const deleteExpense = (partitionIndex, expenseIndex, expected) => changeFinancialRecords(async commit => {
    const p = partitions[partitionIndex];
    if (!p) return;
    p.expenses.splice(expenseIndex, 1);
    await commit({ partitions: JSON.stringify(partitions) });
    renderAllPartitions();
}, expected);

// Expense details (open modal when expense clicked)
const expenseTitle = document.getElementById("modal-expense-name");

function watchInlineEdits(container, selector, save) {
    let enterTarget;
    container.addEventListener("keydown", event => {
        if (event.key !== "Enter" || !event.target.matches(selector)) return;
        event.preventDefault();
        enterTarget = event.target;
        enterTarget.blur();
        enterTarget = null;
        save(event);
    });
    container.addEventListener("blur", event => {
        if (event.target !== enterTarget && event.target.matches(selector)) save(event);
    }, true);
}

watchInlineEdits(expenseTitle, "#modal-expense-name", async () => {
    if (await updateExpenseTitle()) showToast("Edited expense name", "info");
});

let expenseReturnFocus;
let expenseClosing = false;

const openExpense = (expenseName, partitionIndex, expenseIndex, { focusEntry, returnFocus } = {}) => {
    console.log(`Card clicked: ${expenseName} in partition ${partitionIndex} expenseIndex ${expenseIndex}`);
    const { allocatedAmount, remainingAmount } = getExpenseFinancialSummary(partitions[partitionIndex].expenses[expenseIndex]);

    //In case of allocated ring, there should be no change (both value should be same)
    allocatedProgressRing.setAttribute('data-spent', `${allocatedAmount}`)
    allocatedProgressRing.setAttribute('data-total', `${allocatedAmount}`)

    //In case of remaining ring, only data-spent should be changed
    remainingProgressionRing.setAttribute('data-total', `${allocatedAmount}`)
    remainingProgressionRing.setAttribute('data-spent', `${remainingAmount}`)

    if (!expenseDetails_Model) return;
    expenseDetails_Model.classList.remove("hide");
    dashboardScroll.stop();
    expenseTitle.innerText = `${expenseName}`;

    expenseDetails_Model.style.transition = "transform 0.2s ease";
    expenseDetails_Model.style.transform = "translate(350%, -50%)";
    expenseDetails_Model.offsetHeight;
    expenseDetails_Model.style.transform = "translate(50%, -50%)";


    activePartitionIndex = partitionIndex;
    activeExpenseIndex = expenseIndex;
    renderAllExpenseDetails()

    loadProgressionBars()

    expenseReturnFocus = returnFocus;
    history.pushState({ modal: true }, "");
    const target = focusEntry
        ? expenseDetails_Model.querySelector(`[data-sub-index="${focusEntry[0]}"] [data-spent-index="${focusEntry[1]}"]`)
        : null;
    if (target) {
        target.classList.add("history-entry-target");
        if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "nearest" });
    } else {
        closeModalBtn.focus({ preventScroll: true });
    }
};

const updateExpenseTitle = () => changeFinancialRecords(async commit => {
    const newName = expenseTitle.innerText.trim();

     const expense = partitions[activePartitionIndex]
                  .expenses[activeExpenseIndex];

    //update in memory
    if (expense.expenseName === newName) return false;
    
    expense.expenseName = newName;

    await commit({ partitions: JSON.stringify(partitions) });

    renderAllPartitions();   // update card title outside modal
    return true;
});

function closeExpense() {
    if (expenseClosing) return;
    expenseClosing = true;
    // Browser Back closes the expense route, including any unfinished
    // dialog opened from that expense. Use the existing cancellation paths.
    const expenseDialogs = document.querySelectorAll(
        "#modal-content-pad [data-overlay], .spend-modal, .credit-modal, .delete-overlay, .confirm-overlay"
    );
    for (const dialog of expenseDialogs) {
        if (!dialog.classList.contains("hide")) dialog.querySelector(dialog.dataset.dismiss)?.click();
    }
    expenseDetails_Model.style.transition = "transform 0.2s ease";
    expenseDetails_Model.style.transform = "translate(350%, -50%)";
    setTimeout(() => {
        expenseDetails_Model.classList.add("hide");
        expenseClosing = false;
        dashboardScroll.start();
        renderAllPartitions();
        showCurrentView();
        queueMicrotask(() => {
            if (expenseReturnFocus && !historyPage.hidden) {
                expenseReturnFocus();
            } else if (!overviewPage.hidden) {
                partitionContainer.querySelector(
                    `[data-partition-index="${activePartitionIndex}"] [data-expense-index="${activeExpenseIndex}"] .expense-details`
                )?.focus({ preventScroll: true });
            }
            expenseReturnFocus = undefined;
        });
    }, reducedMotion.matches ? 0 : 220);
}

const historyView = createHistoryView(historyPage, {
    getRecords: () => ({ partitions, snapshot: loadedFinancialSnapshot }),
    openEntry: openHistoryEntry
});

const analyticsView = createAnalyticsView(analyticsPage, {
    getRecords: () => ({ partitions, snapshot: loadedFinancialSnapshot }),
    openHistory: openAnalyticsHistory,
    withCurrentScope: withCurrentAnalyticsScope,
    openPartition: openAnalyticsPartition
});

let analyticsReturn;
let activeView;

function showCurrentView(focusHeading = false) {
    const hash = Object.hasOwn(views, window.location.hash) ? window.location.hash : "#overview";
    const view = views[hash];
    for (const page of Object.values(views)) page.hidden = page !== view;
    for (const link of viewNav.querySelectorAll("a")) {
        if (link.hash === hash) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    }
    if (loadedFinancialSnapshot) {
        if (view === historyPage) historyView.refresh();
        if (view === analyticsPage) analyticsView.refresh();
    }
    if (focusHeading) {
        if (view === analyticsPage && analyticsReturn?.from === activeView) {
            const { scroll, focus } = analyticsReturn;
            (focus?.isConnected ? focus : view.querySelector("h1")).focus({ preventScroll: true });
            view.scrollTop = scroll;
        } else view.querySelector("h1").focus({ preventScroll: true });
    }
    if (view === analyticsPage) analyticsReturn = undefined;
    activeView = view;
}

async function withCurrentAnalyticsScope(filters, snapshot, action) {
    try {
        const verify = async () => {
            if (canWriteFinancialRecords()) await requireFinancialCheckpoint(financialCheckpoint, snapshot);
            if (analyticsPage.hidden) return;
            requireCurrentFinancialSnapshot(localStorage, snapshot);
            if (loadedFinancialSnapshot !== snapshot) throw new BackupError("The selected records changed.", "conflict");
            if (["partition", "expense", "subDetail", "transactionKey"].some(level =>
                filters[level] && !resolveHistoryPath(partitions, filters[level]))) {
                throw new BackupError("The selected category changed.", "conflict");
            }
            action();
        };
        if (navigator.locks) await withFinancialLock(navigator.locks, verify);
        else await verify();
    } catch {
        reloadFinancialRecords("Saved records changed. Sumio refreshed Analytics. Choose the scope again.");
    }
}

function openAnalyticsHistory(filters, snapshot) {
    const focus = document.activeElement;
    const scroll = analyticsPage.scrollTop;
    return withCurrentAnalyticsScope(filters, snapshot, () => {
        analyticsReturn = { focus, scroll, from: historyPage };
        historyView.applyFilters(filters, snapshot);
        history.pushState(null, "", "#history");
        showCurrentView(true);
        historyPage.scrollTop = 0;
    });
}

function openAnalyticsPartition(key, snapshot) {
    const focus = document.activeElement;
    const scroll = analyticsPage.scrollTop;
    return withCurrentAnalyticsScope({ partition: key }, snapshot, () => {
        const card = partitionContainer.querySelector(`[data-partition-index="${key}"]`);
        if (!card) return;
        analyticsReturn = { focus, scroll, from: overviewPage };
        history.pushState(null, "", "#overview");
        showCurrentView(false);
        card.scrollIntoView({ block: "start", behavior: "instant" });
        card.querySelector(".add-expense-btn")?.focus({ preventScroll: true });
    });
}

async function openHistoryEntry(transaction, snapshot) {
    if (!snapshot || historyPage.hidden || !expenseDetails_Model.classList.contains("hide")) return;
    const key = transaction.key;
    const entry = resolveHistoryPath(partitions, key);
    const [partitionIndex, expenseIndex, subIndex, entryIndex] = key.split("/").map(Number);
    let checked = false;
    try {
        const verifyAndOpen = async () => {
            if (canWriteFinancialRecords()) await requireFinancialCheckpoint(financialCheckpoint, snapshot);
            if (historyPage.hidden || !expenseDetails_Model.classList.contains("hide")) return;
            requireCurrentFinancialSnapshot(localStorage, snapshot);
            if (loadedFinancialSnapshot !== snapshot || !entry || resolveHistoryPath(partitions, key) !== entry) {
                throw new BackupError("The selected record changed.", "conflict");
            }
            checked = true;
            const expense = partitions[partitionIndex].expenses[expenseIndex];
            openExpense(expense.expenseName, partitionIndex, expenseIndex, {
                focusEntry: [subIndex, entryIndex],
                returnFocus: () => historyView.restoreFocus(resolveHistoryPath(partitions, key) === entry ? key : null)
            });
        };
        if (navigator.locks) await withFinancialLock(navigator.locks, verifyAndOpen);
        else await verifyAndOpen();
    } catch {
        if (checked) {
            reloadFinancialRecords("Sumio reloaded because it could not display the selected record.");
        } else {
            reloadFinancialRecords("Saved records changed. Sumio refreshed History. Choose the transaction again.");
        }
    }
}

viewNav.addEventListener("click", event => {
    const link = event.target.closest("a");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (link.getAttribute("aria-current") === "page") return;
    history.pushState(null, "", link.hash);
    showCurrentView(true);
});

window.addEventListener("popstate", event => {
    if (!expenseDetails_Model.classList.contains("hide")) {
        if (!event.state?.modal) closeExpense();
        return;
    }
    // A forward visit to an expense's history entry can outlive its source.
    if (event.state?.modal) history.replaceState(null, "");
    showCurrentView(true);
});

if (history.state?.modal) history.replaceState(null, "");
showCurrentView();

// close expense-details modal if it exists
const closeModalBtn = document.getElementById("close-modal-btn");
if (closeModalBtn) {
    closeModalBtn.addEventListener("click", () => history.back());
}

// Expense Datails Model 
// circular progress bar 
const loadProgressionBars = () => {
    document.querySelectorAll(".progress-ring").forEach((ring, index) => {
        const circle = ring.querySelector(".progress-ring__circle");
        const text = ring.parentElement.querySelector(".progress-text");

        // Set consistent rotation immediately
        circle.style.transform = "rotate(-90deg)";
        circle.style.transformOrigin = "35px 35px";

        const spent = Number(ring.dataset.spent);
        const total = Number(ring.dataset.total);
        const progress = total > 0 ? Math.min(spent / total, 1) : 0;

        const radius = 30;
        const circumference = 2 * Math.PI * radius;

        // Setup
        circle.style.strokeDasharray = `${circumference}`;
        const offset = circumference * (1 - progress);
        if (reducedMotion.matches) {
            circle.style.strokeDashoffset = offset;
            text.textContent = "₹" + Math.floor(spent).toLocaleString("en-IN");
            return;
        }
        circle.style.strokeDashoffset = circumference;
        text.textContent = "0";

        // Force layout calculation
        void circle.offsetWidth;

        // Start animation
        circle.style.strokeDashoffset = offset;

        // Animate counter
        let start = null;
        const duration = 500;

        function animateCounter(timestamp) {
            if (!start) start = timestamp;
            const progress = Math.min((timestamp - start) / duration, 1);

            // Ease out cubic
            const easeProgress = 1 - Math.pow(1 - progress, 3);
            //  Decrease from total → spent
            const current = Math.floor(
                total - easeProgress * (total - spent)
            );

            text.textContent = "₹" + current.toLocaleString('en-IN');

            if (progress < 1) {
                requestAnimationFrame(animateCounter);
            } else {
                text.textContent = "₹" + spent.toLocaleString('en-IN');
            }
        }

        requestAnimationFrame(animateCounter);
    });
}

//globals
let activeSubDetailIndex = null;
let activeSubDetailElement = null;

// Show spend modal (evenmt delegation)
document.querySelector(".detail").addEventListener("click", (e) => {
    const subDetailEl = e.target.closest(".sub-details");
    if (!subDetailEl) return;

    const subIndex = Number(subDetailEl.dataset.subIndex);

    if (e.target.classList.contains("spend-btn")) {
        console.log("Spend clicked on subDetail:", subIndex);
        activeSubDetailIndex = subIndex;
        activeSubDetailElement = subDetailEl;
        document.querySelector(".spend-modal").classList.remove("hide");

    }

    if (e.target.classList.contains("credit-btn")) {
        console.log("Credit clicked on subDetail:", subIndex);
        activeSubDetailIndex = subIndex;
        activeSubDetailElement = subDetailEl;
        document.querySelector(".credit-modal").classList.remove("hide");
    }
});

const deleteSVG = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" fill="currentColor"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"><path d="M667.8 362.1H304V830c0 28.2 23 51 51.3 51h312.4c28.4 0 51.4-22.8 51.4-51V362.2h-51.3z" fill="none"></path><path d="M750.3 295.2c0-8.9-7.6-16.1-17-16.1H289.9c-9.4 0-17 7.2-17 16.1v50.9c0 8.9 7.6 16.1 17 16.1h443.4c9.4 0 17-7.2 17-16.1v-50.9z" fill="none"></path><path d="M733.3 258.3H626.6V196c0-11.5-9.3-20.8-20.8-20.8H419.1c-11.5 0-20.8 9.3-20.8 20.8v62.3H289.9c-20.8 0-37.7 16.5-37.7 36.8V346c0 18.1 13.5 33.1 31.1 36.2V830c0 39.6 32.3 71.8 72.1 71.8h312.4c39.8 0 72.1-32.2 72.1-71.8V382.2c17.7-3.1 31.1-18.1 31.1-36.2v-50.9c0.1-20.2-16.9-36.8-37.7-36.8z m-293.5-41.5h145.3v41.5H439.8v-41.5z m-146.2 83.1H729.5v41.5H293.6v-41.5z m404.8 530.2c0 16.7-13.7 30.3-30.6 30.3H355.4c-16.9 0-30.6-13.6-30.6-30.3V382.9h373.6v447.2z" fill="currentColor"></path><path d="M511.6 798.9c11.5 0 20.8-9.3 20.8-20.8V466.8c0-11.5-9.3-20.8-20.8-20.8s-20.8 9.3-20.8 20.8v311.4c0 11.4 9.3 20.7 20.8 20.7zM407.8 798.9c11.5 0 20.8-9.3 20.8-20.8V466.8c0-11.5-9.3-20.8-20.8-20.8s-20.8 9.3-20.8 20.8v311.4c0.1 11.4 9.4 20.7 20.8 20.7zM615.4 799.6c11.5 0 20.8-9.3 20.8-20.8V467.4c0-11.5-9.3-20.8-20.8-20.8s-20.8 9.3-20.8 20.8v311.4c0 11.5 9.3 20.8 20.8 20.8z" fill="currentColor"></path></g></svg>`


function renderSpendTimestamp(createdAt) {
    const { timestamp } = readTransactionTimestamp(createdAt);
    if (timestamp === null) return "";
    const date = new Date(timestamp);

    const day = date.toLocaleDateString("en-GB", {
        day: "numeric", month: "short", year: "numeric"
    });
    const time = date.toLocaleTimeString("en-US", {
        hour: "numeric", minute: "2-digit", hour12: true
    });

    return `<time class="spend-timestamp" datetime="${date.toISOString()}">${day} · ${time}</time>`;
}

function renderSpendEntry(listContainer, entry, index) {
    listContainer.insertAdjacentHTML("beforeend", `
        <div class="individual-detail" data-spent-index="${index}" tabindex="0">
            <div class="spend-detail-span-box">
                <span class="spend-detail-span">- ₹</span><span class="spend-detail-span amount-span" contenteditable="${Boolean(canWriteFinancialRecords())}">${entry.amount.toLocaleString('en-IN')}</span>
                <span class="spend-detail-span remark-parentheses-open">(</span>
                <span class="spend-detail-span remark-span" contenteditable="${Boolean(canWriteFinancialRecords())}"> ${escapeHTML(entry.remark)}</span>
                <span class="spend-detail-span remark-parentheses-close">)</span>
                ${renderSpendTimestamp(entry.createdAt)}
            </div>
            <button type="button" class="clear-detail-btn" aria-label="Delete spend">${deleteSVG}</button>
        </div>
        <div class="line"></div>`);
}

const addExpenseEntry = () => changeFinancialRecords(async commit => {
    if (
        activePartitionIndex === null ||
        activeExpenseIndex === null ||
        activeSubDetailIndex === null
    ) {
        showToast("No active sub detail selected", "error");
        return;
    }
    const spendingAmount = parseFloat(document.getElementById("spending-amount").value);
    const remarks = document.getElementById("remark").value;
    let remaining = Number(remainingProgressionRing.getAttribute('data-spent'))
    const listContainer = activeSubDetailElement.querySelector(".sub-detail-list")

    if (!isNaN(spendingAmount) && spendingAmount > 0 && spendingAmount <= remaining) {
        remaining -= spendingAmount;

        //subtract from totalBalance
        totalBalance -= spendingAmount

        // add to total of expense details
        partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseDetailsTotal += spendingAmount;

        //subtract from partition remaining amount
        partitions[activePartitionIndex].remainingAmount -= spendingAmount

        partitions[activePartitionIndex]
            .expenses[activeExpenseIndex].expenseRemainingAmount = remaining


        const subDetail = partitions[activePartitionIndex]
            .expenses[activeExpenseIndex]
            .expenseDetails[activeSubDetailIndex];
        const entry = {
            amount: spendingAmount,
            remark: remarks,
            createdAt: new Date().toISOString()
        };
        subDetail.subDetailList.push(entry);

        //update
        subDetail.subDetailTotal += spendingAmount;
        await commit({ partitions: JSON.stringify(partitions), totalBalance: String(totalBalance) });
        remainingProgressionRing.setAttribute('data-spent', `${remaining}`);
        loadProgressionBars();
        renderSpendEntry(listContainer, entry, subDetail.subDetailList.length - 1);
        renderAllPartitions();
        activeSubDetailElement.querySelector('.sub-detail-total').textContent = `Total: ₹${subDetail.subDetailTotal.toLocaleString("en-IN")}`;

        //Close modal and Clear input fields
        document.querySelector(".spend-modal").classList.add("hide");
        document.getElementById("spending-amount").value = "";
        document.getElementById("remark").value = "";
    } else {
        showToast("Invalid or excessive amount!", "error");
    }
});

// Add expense entry
document.getElementById("enter-spend-btn").addEventListener("click", () => {
    addExpenseEntry();
});

document.querySelector(".spend-modal-inner").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("input")) {
        addExpenseEntry();
    }
})

const addCreditAmount = () => changeFinancialRecords(async commit => {
    if (
        activePartitionIndex === null ||
        activeExpenseIndex === null ||
        activeSubDetailIndex === null ||
        !activeSubDetailElement
    ) {
        showToast("No active sub detail selected", "error");
        return;
    }

    const rawCreditedAmount = document.getElementById("crediting-amount").value;
    const creditedAmount = parseAmount(rawCreditedAmount);
    if (!hasAmount(rawCreditedAmount) || !Number.isFinite(creditedAmount) || creditedAmount <= 0) {
        showToast("Invalid credit amount!", "error");
        return;
    }

    const previousAllocatedAmount = Number(allocatedProgressRing.getAttribute("data-total"));
    const previousRemainingAmount = Number(remainingProgressionRing.getAttribute("data-spent"));
    //update in storage data
    const currExpense = partitions[activePartitionIndex].expenses[activeExpenseIndex];
    currExpense.expenseAllocatedAmount += creditedAmount;
    currExpense.expenseRemainingAmount += creditedAmount;
    partitions[activePartitionIndex].remainingAmount += creditedAmount;
    partitions[activePartitionIndex].allocatedAmount += creditedAmount;
    totalBalance += creditedAmount;


    const listContainer = activeSubDetailElement.querySelector(".sub-detail-list")

    const subDetail = partitions[activePartitionIndex]
        .expenses[activeExpenseIndex]
        .expenseDetails[activeSubDetailIndex];
    const now = new Date();
    const creditRemark = `Credited on ${now.toDateString()}`;
    subDetail.subDetailList.push(
        {
            amount: creditedAmount,
            remark: creditRemark,
            iscreditAmount: true,
            createdAt: now.toISOString()
        }
    )

    await commit({ partitions: JSON.stringify(partitions), totalBalance: String(totalBalance) });
    allocatedProgressRing.setAttribute('data-total', `${previousAllocatedAmount + creditedAmount}`)
    allocatedProgressRing.setAttribute('data-spent', `${previousAllocatedAmount + creditedAmount}`)

    remainingProgressionRing.setAttribute('data-spent', `${previousRemainingAmount + creditedAmount}`)
    remainingProgressionRing.setAttribute('data-total', `${previousAllocatedAmount + creditedAmount}`)

    listContainer.insertAdjacentHTML(
        "beforeend", `<div class="individual-credit-detail" data-spent-index = "${(subDetail.subDetailList.length) - 1}">
                        <span class="credit-detail-span"> ₹${creditedAmount.toLocaleString('en-IN')} <br> ${escapeHTML(creditRemark)}</span>
                        <button type="button" class="clear-credit-detail-btn" aria-label="Delete credit">
                            <svg xmlns="http://www.w3.org/2000/svg"  height="20px" viewBox="0 -960 960 960" width="20px" fill="currentColor"><path d="m336-280-56-56 144-144-144-143 56-56 144 144 143-144 56 56-144 143 144 144-56 56-143-144-144 144Z"/></svg>
                        </button>
                    </div>`
    );

    loadProgressionBars()
    renderAllPartitions();

    document.getElementById("crediting-amount").value = "";
    document.querySelector(".credit-modal").classList.add("hide");
});

// delete credited detail amount
document.querySelector(".detail").addEventListener("click", (e) => {
    const clearBtn = e.target.closest(".clear-credit-detail-btn");
    if (!clearBtn) return;
    changeFinancialRecords(async commit => {

        const subDetailEl = clearBtn.closest(".sub-details");
        const creditEl = clearBtn.closest(".individual-credit-detail");

        if (!subDetailEl || !creditEl) return;

        const subDetailIndex = Number(subDetailEl.dataset.subIndex);
        const currSubListIndex = Number(creditEl.dataset.spentIndex);

        const currSubDetail =
            partitions[activePartitionIndex]
                ?.expenses[activeExpenseIndex]
                ?.expenseDetails[subDetailIndex];

        if (!currSubDetail) return;

        const entry = currSubDetail.subDetailList[currSubListIndex];
        if (!entry || typeof entry.amount !== "number") return;

        const deletableAmount = entry.amount;


        const previousAllocatedAmount = Number(allocatedProgressRing.getAttribute("data-total"))
        const previousRemainingAmount = Number(remainingProgressionRing.getAttribute("data-spent"))
        // Data updates

        // Partition
        partitions[activePartitionIndex].allocatedAmount -= deletableAmount;
        partitions[activePartitionIndex].remainingAmount -= deletableAmount;

        // Expense
        const expense = partitions[activePartitionIndex].expenses[activeExpenseIndex];
        expense.expenseRemainingAmount -= deletableAmount;

        expense.expenseAllocatedAmount -= deletableAmount;

        // Total balance
        totalBalance -= deletableAmount;

        // Remove entry
        currSubDetail.subDetailList.splice(currSubListIndex, 1);


        await commit({ partitions: JSON.stringify(partitions), totalBalance: String(totalBalance) });
        allocatedProgressRing.setAttribute('data-total', `${previousAllocatedAmount - deletableAmount}`)
        allocatedProgressRing.setAttribute('data-spent', `${previousAllocatedAmount - deletableAmount}`)

        remainingProgressionRing.setAttribute('data-spent', `${previousRemainingAmount - deletableAmount}`)
        remainingProgressionRing.setAttribute('data-total', `${previousAllocatedAmount - deletableAmount}`)


        loadProgressionBars();
        renderAllPartitions();
        renderAllExpenseDetails();
    });
});

//Add credit amount
document.getElementById("enter-credit-btn").addEventListener("click", () => {
    addCreditAmount();
})
document.querySelector(".credit-modal-inner").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("input")) {
        addCreditAmount();
    }
})


// Cancel spend
document.getElementById("cancel-spend-btn").addEventListener("click", () => {
    document.querySelector(".spend-modal").classList.add("hide");
});
// Cancel credit
document.getElementById("cancel-credit-btn").addEventListener("click", () => {
    document.querySelector(".credit-modal").classList.add("hide");
});


// ADD MONEY FROM PARTITION BALANCE 
document.querySelector(".add-from-partition").addEventListener("click", (e) => {
    setTimeout(() => {
        document.querySelector(".add-from-partition-modal-outer").classList.remove("hide");
        const unassigned = getPartitionUnassignedFunds(partitions[activePartitionIndex]);
        document.getElementById("modal-unassigned").innerText = `Unassigned Balance: ₹${unassigned.toLocaleString('en-IN')}`;
    }, 100)

})

document.querySelector(".add-from-partition-modal-outer").addEventListener("click", (e) => {
    if (e.target.classList.contains("cancel-from-section") || e.target.classList.contains("add-from-partition-modal-outer")) {
        document.querySelector(".add-from-partition-modal-outer").classList.add("hide");

    }

    if (e.target.classList.contains("add-from-section")) {
        addFromPartitionBalance();
        document.querySelector(".add-from-partition-modal-outer").classList.add("hide");
    }
})
document.querySelector(".add-from-partition-modal-outer").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("input")) {
        addFromPartitionBalance();
        document.querySelector(".add-from-partition-modal-outer").classList.add("hide");
    }
})

const addFromPartitionBalance = () => changeFinancialRecords(async commit => {
    if (
        activePartitionIndex === null ||
        activeExpenseIndex === null ||
        !partitions[activePartitionIndex]?.expenses[activeExpenseIndex]
    ) {
        showToast("No active expense selected", "error");
        return;
    }

    const rawAmountAdded = document.getElementById("add-from-section-input").value;
    const amountAdded = parseAmount(rawAmountAdded);
    const partition = partitions[activePartitionIndex];
    const currentUnassigned = getPartitionUnassignedFunds(partition);

    if (!hasAmount(rawAmountAdded) || !Number.isFinite(amountAdded) || amountAdded <= 0 || amountAdded > currentUnassigned) {
        showToast("Invalid or excessive amount!", "error");
        return;
    }

    //update in storage
    partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseAllocatedAmount += amountAdded;
    partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseRemainingAmount += amountAdded;

    await commit({ partitions: JSON.stringify(partitions) });

    //update progresion rings
    allocatedProgressRing.setAttribute('data-total', `${partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseAllocatedAmount}`);
    allocatedProgressRing.setAttribute('data-spent', `${partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseAllocatedAmount}`);

    remainingProgressionRing.setAttribute('data-total', `${partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseAllocatedAmount}`);
    remainingProgressionRing.setAttribute('data-spent', `${partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseRemainingAmount}`);


    renderAllPartitions();
    loadProgressionBars();
    document.getElementById("add-from-section-input").value = "";
});

// Add-subdetail button
const addSubDetailModal = document.querySelector(".add-sub-detail-modal")
const addSubDetailBtn = document.querySelector(".add-sub-detail-btn")
const detail = document.querySelector(".detail")

if (addSubDetailBtn) {
    addSubDetailBtn.addEventListener("click", () => {
        setTimeout(() => {
            document.getElementById("input-sub-detail-name").value = "";
            addSubDetailModal.classList.remove("hide")
        }, 200)
    })
}

const saveSubDetail = () => changeFinancialRecords(async commit => {
    if (
        activePartitionIndex === null ||
        activeExpenseIndex === null
    ) {
        showToast("No active expense selected", "error");
        return;
    }
    const subDetailName = document.getElementById("input-sub-detail-name").value

    //save in the storage
    const subDetailObject = {
        subDetailName: `${subDetailName}`,
        subDetailList: [],
        subDetailTotal: 0
    }
    partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseDetails.push(subDetailObject)

    //save to the local storage back
    await commit({ partitions: JSON.stringify(partitions) });

    const expense =
        partitions[activePartitionIndex].expenses[activeExpenseIndex];

    const subDetailIndex = expense.expenseDetails.length - 1;
    const detailContainer = document.querySelector(".detail");
    createSubExpense(subDetailObject, subDetailIndex, detailContainer);


    setTimeout(() => {
        document.getElementById("input-sub-detail-name").value = "";
        addSubDetailModal.classList.add("hide");
    }, 100)
});

document.getElementById("input-sub-detail-name").addEventListener("keydown", (e) => {
    if (e.key == "Enter") {
        e.preventDefault();
        saveSubDetail()
    }
})

enterSubDetailName.addEventListener('click', (e) => {
    saveSubDetail();
})


const svg = `<svg width="20px" height="20px" class="cross" viewBox="0 -0.5 25 25" fill="none" xmlns="http://www.w3.org/2000/svg"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <path d="M6.96967 16.4697C6.67678 16.7626 6.67678 17.2374 6.96967 17.5303C7.26256 17.8232 7.73744 17.8232 8.03033 17.5303L6.96967 16.4697ZM13.0303 12.5303C13.3232 12.2374 13.3232 11.7626 13.0303 11.4697C12.7374 11.1768 12.2626 11.1768 11.9697 11.4697L13.0303 12.5303ZM11.9697 11.4697C11.6768 11.7626 11.6768 12.2374 11.9697 12.5303C12.2626 12.8232 12.7374 12.8232 13.0303 12.5303L11.9697 11.4697ZM18.0303 7.53033C18.3232 7.23744 18.3232 6.76256 18.0303 6.46967C17.7374 6.17678 17.2626 6.17678 16.9697 6.46967L18.0303 7.53033ZM13.0303 11.4697C12.7374 11.1768 12.2626 11.1768 11.9697 11.4697C11.6768 11.7626 11.6768 12.2374 11.9697 12.5303L13.0303 11.4697ZM16.9697 17.5303C17.2626 17.8232 17.7374 17.8232 18.0303 17.5303C18.3232 17.2374 18.3232 16.7626 18.0303 16.4697L16.9697 17.5303ZM11.9697 12.5303C12.2626 12.8232 12.7374 12.8232 13.0303 12.5303C13.3232 12.2374 13.3232 11.7626 13.0303 11.4697L11.9697 12.5303ZM8.03033 6.46967C7.73744 6.17678 7.26256 6.17678 6.96967 6.46967C6.67678 6.76256 6.67678 7.23744 6.96967 7.53033L8.03033 6.46967ZM8.03033 17.5303L13.0303 12.5303L11.9697 11.4697L6.96967 16.4697L8.03033 17.5303ZM13.0303 12.5303L18.0303 7.53033L16.9697 6.46967L11.9697 11.4697L13.0303 12.5303ZM11.9697 12.5303L16.9697 17.5303L18.0303 16.4697L13.0303 11.4697L11.9697 12.5303ZM13.0303 11.4697L8.03033 6.46967L6.96967 7.53033L11.9697 12.5303L13.0303 11.4697Z" class="cross"></path> </g></svg>`
const createSubExpense = (subDetailObject, subDetailIndex, container) => {

    const subDetailContent = `
        <div class="sub-details" data-sub-index="${subDetailIndex}">
            <div class="sub-detail-name">
                <h4 contenteditable="${Boolean(canWriteFinancialRecords())}" class="sub-detail-title">${escapeHTML(subDetailObject.subDetailName)}</h4>
                <button type="button" class="delete-sub-detail-btn" aria-label="Delete sub-detail">${svg}</button>
            </div>
            <div class="sub-detail-list"></div>
            <h5 class="sub-detail-total">
                Total: ₹${(subDetailObject.subDetailTotal).toLocaleString('en-IN')}
            </h5>
            <div class="sub-detail-btns">
                <button class="spend-btn">Spend</button>
                <button class="credit-btn">Credit</button>
            </div>
        </div>
    `;

    // console.log(container)
    container.insertAdjacentHTML("beforeend", subDetailContent);

    const subDetailEl = container.querySelector(`.sub-details[data-sub-index="${subDetailIndex}"]`)

    const listContainer = subDetailEl.querySelector(".sub-detail-list")

    let idx = 0

    subDetailObject.subDetailList.forEach((expenseEntry) => {
        if (!expenseEntry.iscreditAmount) {
            renderSpendEntry(listContainer, expenseEntry, idx++);
        } else {
            listContainer.insertAdjacentHTML(
                "beforeend", `<div class="individual-credit-detail" data-spent-index = "${idx++}">
                        <span class="credit-detail-span"> ₹${(expenseEntry.amount).toLocaleString('en-IN')} <br> ${escapeHTML(expenseEntry.remark)}</span>
                        <button type="button" class="clear-credit-detail-btn" aria-label="Delete credit">
                            <svg xmlns="http://www.w3.org/2000/svg"  height="20px" viewBox="0 -960 960 960" width="20px" fill="currentColor"><path d="m336-280-56-56 144-144-144-143 56-56 144 144 143-144 56 56-144 143 144 144-56 56-143-144-144 144Z"/></svg>
                        </button>
                    </div> `

            )
        }

    })

};


// for inline name editing
const updateSubDetailTitle = (e) => changeFinancialRecords(async commit => {
    const newName = e.target.innerText.trim();
    const subDetailEl = e.target.closest(".sub-details");
    if (!subDetailEl) return;

    const subIndex = Number(subDetailEl.dataset.subIndex);

    // Update data
    const subDetail = partitions[activePartitionIndex]
        .expenses[activeExpenseIndex]
        .expenseDetails[subIndex];
    
    if(subDetail.subDetailName === newName) return false;

    subDetail.subDetailName = newName;

    await commit({ partitions: JSON.stringify(partitions) });
    return true;
});

const updateEntryRemark = (e) => changeFinancialRecords(async commit => {
    const newRemark = e.target.innerText.trim();
    const subDetailEl = e.target.closest(".sub-details");
    if (!subDetailEl) return;

    const subIndex = Number(subDetailEl.dataset.subIndex);

    const subList = partitions[activePartitionIndex]
        .expenses[activeExpenseIndex]
        .expenseDetails[subIndex].subDetailList;

    const remarkIndex = Number(e.target.closest(".individual-detail").dataset.spentIndex);

    //update in storage
    if(subList[remarkIndex].remark === newRemark) {
        return false;
    } 
    subList[remarkIndex].remark = newRemark;
    await commit({ partitions: JSON.stringify(partitions) });
    return true;
});

const updateEntryAmount = (e) => changeFinancialRecords(async commit => {
    let remaining = Number(remainingProgressionRing.getAttribute('data-spent'));
    const subDetailEl = e.target.closest(".sub-details");
    if (!subDetailEl) return;

    const subIndex = Number(subDetailEl.dataset.subIndex);

    const subList = partitions[activePartitionIndex]
        .expenses[activeExpenseIndex]
        .expenseDetails[subIndex].subDetailList;
    
    const amountIndex = Number(e.target.closest(".individual-detail").dataset.spentIndex);
    const previousAmount = subList[amountIndex].amount;

    remaining += previousAmount;
    const newAmount = parseAmount(e.target.innerText);

    if (!isNaN(newAmount) && newAmount >= 0 && newAmount <= remaining) {
        if(previousAmount === newAmount) return false;         
        remaining -= newAmount;

        //update storage
        subList[amountIndex].amount = newAmount;
    
        partitions[activePartitionIndex]
            .expenses[activeExpenseIndex]
            .expenseDetails[subIndex].subDetailTotal +=  newAmount - previousAmount;

        // subtract from total of expense details
        partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseDetailsTotal += newAmount - previousAmount;    

        //add to partition remaining amount
        partitions[activePartitionIndex].remainingAmount += previousAmount - newAmount;

        //add to totalBalance
        totalBalance += previousAmount - newAmount;

        partitions[activePartitionIndex]
            .expenses[activeExpenseIndex].expenseRemainingAmount = remaining
    } else {
        showToast("Invalid or execessive amount", "error");
        return;
    }
    
    await commit({ partitions: JSON.stringify(partitions), totalBalance: String(totalBalance) });
    remainingProgressionRing.setAttribute('data-spent', `${remaining}`);
    renderAllPartitions();
    renderAllExpenseDetails();
    return true;
});

watchInlineEdits(detail, ".sub-detail-title, .remark-span, .amount-span", async event => {
    if (event.target.matches(".sub-detail-title") && await updateSubDetailTitle(event)) {
        showToast("Edited sub-detail name", "info");
    } else if (event.target.matches(".remark-span") && await updateEntryRemark(event)) {
        showToast("Edited remark", "info");
    } else if (event.target.matches(".amount-span") && await updateEntryAmount(event)) {
        showToast("Edited amount", "info");
    }
});

const renderAllExpenseDetails = () => {
    const detailContainer = document.querySelector(".detail");
    detailContainer.innerHTML = ""; // clear old

    const expenseDetails = partitions[activePartitionIndex]
        .expenses[activeExpenseIndex]
        .expenseDetails

    if (expenseDetails) {
        expenseDetails.forEach((subDetailObject, i) => {
            createSubExpense(subDetailObject, i, detailContainer);
        });
    }



    loadProgressionBars()
    syncFinancialActions(expenseDetails_Model);
};


cancelSubDetailName.addEventListener("click", () => {
    setTimeout(() => {
        addSubDetailModal.classList.add("hide");
    }, 200);
})

document.querySelector(".btn-delete-delete-entry")?.addEventListener("click", () => {
    if (!pendingDelete) return;
    const { expected } = pendingDelete;
    changeFinancialRecords(async commit => {
        if (!pendingDelete) return;

        const { currSubDetail, deletableAmount, currSubListIndex } = pendingDelete;
        //subtract from sub detail total and expense total
        currSubDetail.subDetailTotal -= deletableAmount
        partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseDetailsTotal -= deletableAmount;

        //add to partition balance
        partitions[activePartitionIndex].remainingAmount += deletableAmount

        //add to active expense balance
        partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseRemainingAmount += deletableAmount

        totalBalance += deletableAmount

        // remove from the list
        currSubDetail.subDetailList.splice(currSubListIndex, 1)

        await commit({ partitions: JSON.stringify(partitions), totalBalance: String(totalBalance) });
        pendingDelete = null;
        remainingProgressionRing.setAttribute('data-spent', `${partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseRemainingAmount}`);

        document.querySelector(".delete-overlay").classList.add("hide");

        showToast("Entry deleted 🗑️", "info");

        loadProgressionBars();
        renderAllPartitions();
        renderAllExpenseDetails();
    }, expected);
});

// Clear individual expense
let pendingDelete = null;

function openDeleteModal({ currSubDetail, deletableAmount, currSubListIndex }) {
    pendingDelete = { currSubDetail, deletableAmount, currSubListIndex, expected: loadedFinancialSnapshot };

    document.querySelector(".delete-info").innerHTML = `
      <strong>₹${deletableAmount.toLocaleString('en-IN')}</strong> from 
      <strong>${escapeHTML(currSubDetail.subDetailName)}</strong><br>
      <span>(${escapeHTML(currSubDetail.subDetailList[currSubListIndex].remark)})</span>
    `;

    document.querySelector(".delete-overlay").classList.remove("hide");
}


document.querySelector(".delete-overlay")?.addEventListener("click", (e) => {
    if (e.target.classList.contains("delete-overlay") || e.target.classList.contains("btn-cancel-delete-entry")) {
        document.querySelector(".delete-overlay").classList.add("hide");
    }
})

document.querySelector(".detail").addEventListener("click", (e) => {
    if (e.target.closest(".clear-detail-btn")) {
        const subDetailIndex = Number(e.target.closest('[data-sub-index]').dataset.subIndex);
        const currSubListIndex = Number(e.target.closest('[data-spent-index]').dataset.spentIndex);
        const currSubDetail = partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseDetails[subDetailIndex]

        const deletableAmount = currSubDetail.subDetailList[currSubListIndex].amount;
        openDeleteModal({ currSubDetail, deletableAmount, currSubListIndex });
    }
});


// delete sub-details
document.querySelector(".detail").addEventListener("click", async (e) => {
    if (e.target.closest(".delete-sub-detail-btn")) {
        const subDetail = e.target.closest("[data-sub-index]");
        const subIndex = Number(subDetail.dataset.subIndex);
        const storedSubDetail = partitions[activePartitionIndex]
            ?.expenses[activeExpenseIndex]
            ?.expenseDetails[subIndex];

        // A sub-detail with entries represents recorded financial history.
        // Do not delete that history without reversing its balance effects.
        if (storedSubDetail?.subDetailList?.length) {
            showToast("Delete the entries before deleting this sub-detail.", "error");
            return;
        }

        const expected = loadedFinancialSnapshot;
        if (!await confirmDelete()) return;
        changeFinancialRecords(async commit => {
            partitions[activePartitionIndex].expenses[activeExpenseIndex].expenseDetails.splice(subIndex, 1);
            await commit({ partitions: JSON.stringify(partitions) });
            renderAllExpenseDetails();
        }, expected);
    }
});

const confirmOverlay = document.querySelector(".confirm-overlay");

function confirmDelete() {
    return new Promise((resolve) => {
        confirmOverlay.classList.remove('hide');

        const onClick = (e) => {
            if (e.target.classList.contains("btn-delete")) {
                cleanup();
                resolve(true);
            }
            else if (e.target.classList.contains("btn-cancel") || e.target === confirmOverlay) {
                cleanup();
                resolve(false);
            }
        };

        function cleanup() {
            confirmOverlay.classList.add("hide");
            dashboardScroll.start();
            confirmOverlay.removeEventListener("click", onClick);
        }

        confirmOverlay.addEventListener("click", onClick);
    })
}


// install as PWA
let deferredPrompt;

window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;

    document.getElementById("install-btn").classList.remove("hide");
});

document.getElementById("install-btn").addEventListener("click", async () => {
    if (!deferredPrompt) return;

    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    document.getElementById("install-btn").classList.add("hide");
});



//slide bar (drawer)
const drawerOverlay = document.querySelector(".drawer-overlay");
const drawer = document.querySelector(".drawer");
const hamburger = document.querySelector(".hamburger");
const drawerCloseBtn = document.querySelector(".drawer-cross-btn");

function openDrawer() {
    drawerOverlay.classList.remove("hide");
    drawer.classList.remove("close");
    drawer.classList.add("open");
    hamburger.setAttribute("aria-expanded", "true");
    dashboardScroll.stop();
}

function closeDrawer() {
    drawer.classList.remove("open");
    drawer.classList.add("close");
    hamburger.setAttribute("aria-expanded", "false");
    drawerOverlay.classList.add("hide");
    dashboardScroll.start();
    if (document.querySelector(".theme-box").classList.contains("open")) {
        themeBox.classList.remove("open");
        themeBox.inert = true;
        themeBtn.setAttribute("aria-expanded", "false");
    }
}

drawerOverlay.addEventListener("click", closeDrawer);
hamburger.addEventListener("click", openDrawer);
drawerCloseBtn.addEventListener("click", closeDrawer);



function downloadBackup(data, filename = "sumio-data-backup.json") {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const backupElement = (name) => document.getElementById(`backup-${name}`);
const backupDialog = backupElement("dialog");
const restoreButton = backupElement("confirm");
let pendingBackup;
let restoreRecovery;
let restoreInProgress = false;
let reviewRequest = 0;

function backupMessage(name, message = "") {
    const element = backupElement(name);
    element.textContent = message;
    element.hidden = !message;
}

const withFinancialRead = (read) => navigator.locks ? withFinancialLock(navigator.locks, read) : read();

async function exportSavedBackup() {
    try {
        const data = await withFinancialRead(() => backupFromSnapshot(readBackupSnapshot(localStorage)));
        downloadBackup(data);
        if (backupDialog.open) backupMessage("status", "Current backup download started.");
        else showToast("Backup download started.", "success");
    } catch {
        if (backupDialog.open) backupMessage("status", "The saved records could not be read for export.");
        else showToast("The saved records could not be read for export.", "error");
    }
}

document.getElementById("export-btn").addEventListener("click", exportSavedBackup);
backupElement("export").addEventListener("click", exportSavedBackup);

async function reviewBackup(file) {
    const request = ++reviewRequest;
    pendingBackup = null;
    backupElement("title").textContent = "Review backup";
    backupMessage("filename", file.name);
    backupMessage("notice");
    backupMessage("error");
    backupMessage("status");
    backupElement("summary").hidden = true;
    restoreButton.disabled = true;
    if (!drawerOverlay.classList.contains("hide")) closeDrawer();
    backupDialog.showModal();

    try {
        const data = parseBackup(await file.text());
        if (!backupDialog.open || request !== reviewRequest) return;
        const before = await withFinancialRead(() => readBackupSnapshot(localStorage));
        if (!backupDialog.open || request !== reviewRequest) return;
        const preview = getBackupPreview(data);
        backupElement("wallet").textContent = `₹${preview.walletBalance.toLocaleString("en-IN", { maximumSignificantDigits: 21 })}`;
        backupElement("partitions").textContent = preview.partitionCount;
        backupElement("expenses").textContent = preview.expenseCount;
        backupElement("spends").textContent = preview.spendCount;
        backupElement("credits").textContent = preview.creditCount;
        const notice = ["Restoring this backup replaces the financial records saved on this device."];
        if (preview.undatedSpendCount) {
            notice.push(`Spends with no saved date will remain undated (${preview.undatedSpendCount}).`);
        }
        if (preview.invalidTimestampCount) {
            notice.push(`Unrecognized timestamps will be kept as supplied (${preview.invalidTimestampCount}).`);
        }
        backupMessage("notice", notice.join(" "));
        backupElement("summary").hidden = false;
        pendingBackup = { data, before };
        restoreButton.disabled = setupStatus !== "ready" || !canWriteFinancialRecords();
        if (restoreButton.disabled) backupMessage("status", setupMessages[setupStatus] ?? readOnlyMessage);
    } catch (error) {
        if (backupDialog.open && request === reviewRequest) {
            backupMessage("error", error.code === "invalid" ? error.message : "The selected backup could not be read.");
        }
    }
}

document.getElementById("import-btn").addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = () => {
        const file = input.files[0];
        if (file) reviewBackup(file);
    };
    input.click();
});

backupElement("cancel").addEventListener("click", () => backupDialog.close());
backupDialog.addEventListener("cancel", (event) => {
    if (restoreRecovery || restoreInProgress) event.preventDefault();
});
backupDialog.addEventListener("close", () => {
    if (!backupDialog.open) pendingBackup = null;
});

restoreButton.addEventListener("click", async () => {
    if (!pendingBackup || restoreInProgress) return;
    const { data, before } = pendingBackup;
    restoreInProgress = true;
    restoreButton.disabled = true;
    backupElement("cancel").disabled = true;
    backupMessage("error");
    try {
        await withFinancialWrite(async () => {
            if (!loadedFinancialSnapshot) throw new BackupError("Reload Sumio before restoring a backup.", "conflict");
            await requireFinancialCheckpoint(financialCheckpoint, loadedFinancialSnapshot);
            requireCurrentFinancialSnapshot(localStorage, loadedFinancialSnapshot);
            await saveCoordinatedSnapshot(localStorage, financialCheckpoint, before, snapshotFromBackup(data), "restore");
            loadedFinancialSnapshot = undefined;
        });
        try {
            sessionStorage.setItem(restoreNoticeKey, "complete");
        } catch {
            // The restore is already saved when session storage is unavailable.
        }
        window.location.reload();
    } catch (error) {
        if (error.code === "recovery") {
            window.location.reload();
            return;
        }
        backupMessage("error", error.code ? error.message : "The browser could not complete the restore.");
        restoreInProgress = false;
        restoreButton.disabled = error.code === "conflict" || error.code === "unsupported";
        backupElement("cancel").disabled = false;
    }
});

function showRestoreRecovery(recovery, setupFailure) {
    restoreRecovery = recovery;
    backupElement("title").textContent = "Restore recovery";
    if (recovery.status === "unsupported") backupElement("export").hidden = true;
    const messages = {
        unsupported: setupMessages[setupFailure] ?? readOnlyMessage,
        conflict: recovery.canKeep
            ? "The saved records differ from the interrupted change. Export a copy before choosing to keep the saved records."
            : "Sumio could not verify the saved records. Close other Sumio tabs and retry recovery.",
        pending: "The browser could not finish recovery. Free some browser storage and retry recovery."
    };
    backupMessage("notice", messages[recovery.status]);
    backupElement("cancel").hidden = true;
    restoreButton.hidden = true;
    backupElement("original").hidden = !recovery.original;
    backupElement("retry").hidden = false;
    backupElement("keep").hidden = !recovery.canKeep;
    if (!backupDialog.open) backupDialog.showModal();
}

backupElement("retry").addEventListener("click", () => window.location.reload());
backupElement("original").addEventListener("click", () => {
    try {
        downloadBackup(backupFromSnapshot(restoreRecovery.original), "sumio-original-backup.json");
        backupMessage("status", "Original backup download started.");
    } catch {
        backupMessage("status", "The original records could not be read for export.");
    }
});
backupElement("keep").addEventListener("click", async () => {
    try {
        await withFinancialWrite(() => keepFinancialSnapshot(localStorage, financialCheckpoint, restoreRecovery), { recovery: true });
        window.location.reload();
    } catch {
        backupMessage("error", "The recovery state could not be cleared. Reload to check it again.");
    }
});

// reset app data
function clearAllData() {
    const warningModal = document.querySelector(".reset-overlay");
    warningModal.classList.remove("hide");
    dashboardScroll.stop();
    const resetModal = document.querySelector(".reset-modal");
    const expected = loadedFinancialSnapshot;
    resetModal.onclick = (e) => {
        if (e.target.classList.contains("btn-reset")) {
            changeFinancialRecords(async commit => {
                await commit({ partitions: "[]", totalBalance: "0", [BACKUP_FIELDS_KEY]: null });
                window.location.reload();
            }, expected);
        }

        if (e.target.classList.contains("btn-cancel")) {
            setTimeout(() => {
                warningModal.classList.add("hide");
            }, 100)
            dashboardScroll.start();
        }
    };
}

document.getElementById("reset-btn").addEventListener("click", () => {
    clearAllData();
})


// toast logic
let toastTimeout;

function showToast(message, type = "info", duration = 2000) {
    const toast = document.getElementById("toast");
    const text = document.getElementById("toast-text");
    clearTimeout(toastTimeout);
    toast.className = `toast ${type} show`;
    text.textContent = message;
    toastTimeout = setTimeout(() => {
        toast.classList.remove("show");
        text.textContent = "";
    }, duration);
}

//about section
const aboutModal = document.querySelector(".about-modal");
const aboutClose = document.querySelector(".about-close");

document.getElementById("about-btn").addEventListener("click", () => {
    aboutModal.classList.remove("hide");
    dashboardScroll.stop();
})

aboutClose.addEventListener("click", () => {
    aboutModal.classList.add("hide");
    dashboardScroll.start();
})

aboutModal.addEventListener("click", (e) => {
    if (e.target === aboutModal) {
        aboutModal.classList.add("hide");
        dashboardScroll.start();
    }
})


//theme change functionality
const themeBox = document.querySelector(".theme-box");
const themeBtn = document.getElementById("theme-btn");

themeBtn.addEventListener("click", () => {
    const expanded = themeBox.classList.toggle("open");
    themeBox.inert = !expanded;
    themeBtn.setAttribute("aria-expanded", String(expanded));
});


for (const theme of ["dark", "ivory"]) {
    document.getElementById(theme).addEventListener("click", () => {
        document.documentElement.dataset.theme = theme;
        document.getElementById("theme-icon").innerHTML = theme === "ivory" ? lightModeIcon : darkModeIcon;
        document.getElementById("theme-color-meta").content = theme === "ivory" ? "#F7F4ED" : "#141413";
        try {
            localStorage.setItem("theme", theme);
        } catch {
            showToast("The browser couldn’t save your theme preference.", "info");
        }
    });
}

manageAppShell();
syncFinancialActions();
