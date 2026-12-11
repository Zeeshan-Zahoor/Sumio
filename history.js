import { projectTransactions, summarizeTransactions } from "./analytics.js";
import { getDateRange, isInDateRange, startOfLocalDay } from "./date-ranges.js";

export const categoryLevels = Object.freeze(["partition", "expense", "subDetail"]);
const categoryFallback = {
    partition: "Unnamed partition", expense: "Unnamed expense", subDetail: "Unnamed sub-detail"
};
const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const countFormat = new Intl.NumberFormat();
const moneyFormat = new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 20
});
const preciseMoneyFormat = new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", notation: "scientific", maximumSignificantDigits: 17
});
const averageMoneyFormat = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
export function formatAmount(amount) {
    if (!Number.isFinite(amount)) return "Unavailable";
    const [decimal, exponent = "0"] = String(amount).split("e");
    const places = (decimal.split(".")[1]?.length ?? 0) - Number(exponent);
    return (places > 20 ? preciseMoneyFormat : moneyFormat).format(amount);
}

const searchText = value => value.normalize("NFC").toLocaleLowerCase();
const categoryName = (context, level) => context.name.trim() || categoryFallback[level];

export function createHistoryIndex(transactions) {
    return Object.freeze(transactions.map(transaction => Object.freeze({
        transaction,
        instant: transaction.dateStatus === "valid" ? Date.parse(transaction.timestamp) : NaN,
        search: searchText([transaction.remark, ...categoryLevels.map(level => transaction[level].name)].join(" "))
    })));
}

export function filterHistoryRows(index, filters = {}, now = new Date(), dateRange) {
    const { search = "", type = "all", period = "all", from, through, transactionKey } = filters;
    const words = searchText(search).trim().split(/\s+/).filter(Boolean);
    const isDatedPeriod = dateRange !== undefined || (period !== "all" && period !== "undated");
    const range = dateRange ?? (isDatedPeriod ? getDateRange(period, { now, from, through }) : null);
    const invalidRange = isDatedPeriod && !range;
    let excludedUndated = 0;

    const matches = invalidRange ? [] : index.filter(({ transaction, instant, search: indexedText }) => {
        if (transactionKey && transaction.key !== transactionKey) return false;
        if (type !== "all" && transaction.type !== type) return false;
        if (categoryLevels.some(level => filters[level] && filters[level] !== transaction[level].key)) return false;
        if (!words.every(word => indexedText.includes(word))) return false;

        const undated = !Number.isFinite(instant);
        if (period === "undated") return undated;
        if (!isDatedPeriod) return true;
        if (undated) excludedUndated++;
        return isInDateRange(instant, range);
    });

    return { matches, excludedUndated, invalidRange };
}

// Stable ties use projection order. Undated entries are last in either date sort.
export function selectHistory(index, filters = {}, now = new Date()) {
    const { matches, excludedUndated, invalidRange } = filterHistoryRows(index, filters, now);
    const { sort = "newest" } = filters;
    const byAmount = sort === "highest" || sort === "lowest";
    matches.sort((first, second) => {
        if (byAmount) {
            const difference = first.transaction.amount - second.transaction.amount;
            return sort === "highest" ? -difference : difference;
        }
        const a = Number.isFinite(first.instant);
        const b = Number.isFinite(second.instant);
        if (!a || !b) return Number(b) - Number(a);
        return sort === "oldest" ? first.instant - second.instant : second.instant - first.instant;
    });

    const transactions = matches.map(row => row.transaction);
    let summary;
    try {
        summary = summarizeTransactions(transactions);
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        const spendCount = transactions.filter(transaction => transaction.type === "spend").length;
        summary = { spendCount, creditCount: transactions.length - spendCount, averageSpendAmount: null };
    }
    return { matches, summary, byAmount, excludedUndated, invalidRange };
}

export function groupHistoryRows(rows, byAmount, now = new Date()) {
    if (byAmount) return [{ heading: null, rows }];
    const { start: today } = getDateRange("today", { now });
    const { start: yesterday } = getDateRange("yesterday", { now });
    const groups = [];
    for (const row of rows) {
        const day = Number.isFinite(row.instant) ? startOfLocalDay(row.instant) : null;
        if (groups.at(-1)?.day !== day) {
            const heading = day === null ? "Undated" : day === today ? "Today"
                : day === yesterday ? "Yesterday" : dayFormat.format(day);
            groups.push({ day, heading, rows: [] });
        }
        groups.at(-1).rows.push(row);
    }
    return groups;
}

// Duplicate sibling names are numbered in their original snapshot order.
export function getHistoryCategories(index, level, parentKey = "") {
    const contexts = new Map();
    for (const { transaction } of index) {
        const context = transaction[level];
        if (!parentKey || context.key.startsWith(parentKey + "/")) contexts.set(context.key, context);
    }
    const counts = new Map();
    for (const context of contexts.values()) {
        const name = categoryName(context, level);
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const seen = new Map();
    return Array.from(contexts.values(), context => {
        const name = categoryName(context, level);
        const occurrence = (seen.get(name) ?? 0) + 1;
        seen.set(name, occurrence);
        return { key: context.key, label: counts.get(name) > 1 ? `${name} (${occurrence})` : name };
    });
}

export function resolveHistoryPath(partitions, key) {
    const path = key.split("/");
    if (path.length > 4 || !path.every(index => /^(?:0|[1-9]\d*)$/.test(index))) return;
    const [partition, expense, detail, entry] = path;
    const part = partitions[partition];
    if (path.length === 1) return part;
    const category = part?.expenses?.[expense];
    if (path.length === 2) return category;
    const subDetail = category?.expenseDetails?.[detail];
    if (path.length === 3) return subDetail;
    return subDetail?.subDetailList?.[entry];
}

const listPageSize = 50;

export function createHistoryView(root, { getRecords, openEntry }) {
    const element = id => root.querySelector(`#history-${id}`);
    const form = element("filters");
    const list = element("list");
    const controls = Object.fromEntries(
        ["search", "type", "period", "from", "through", "sort", ...categoryLevels]
            .map(name => [name, form.elements.namedItem(name)])
    );
    let index = [];
    let selectedTransaction;
    let pendingFilters;
    let matching = [];
    let renderedSnapshot;
    let sourceCategories = {};
    let categoryLabels = {};
    let currentPage = 0;
    let projected = false;
    let resultsDirty = true;
    let renderedDay;
    let midnightTimer;
    let rowButtons = new Map();
    let byAmount;

    function renderSelect(level, partitions, parent, preferredSource) {
        const select = controls[level];
        const categories = parent === null ? [] : getHistoryCategories(index, level, parent);
        const option = (label, value) => new Option(label, value);
        const prompts = { partition: "All partitions", expense: "Choose a partition first", subDetail: "Choose an expense first" };
        const all = { partition: "All partitions", expense: "All expenses", subDetail: "All sub-details" };
        select.replaceChildren(option(parent === null ? prompts[level] : all[level], ""));
        select.disabled = parent === null;
        let selectedKey = "";
        for (const { key, label } of categories) {
            select.add(option(label, key));
            if (preferredSource && preferredSource === resolveHistoryPath(partitions, key)) selectedKey = key;
        }
        select.value = selectedKey;
        sourceCategories[level] = selectedKey ? preferredSource : undefined;
    }

    function refreshCategories(partitions, preferred = sourceCategories) {
        renderSelect("partition", partitions, "", preferred.partition);
        renderSelect("expense", partitions, controls.partition.value || null, preferred.expense);
        renderSelect("subDetail", partitions, controls.expense.value || null, preferred.subDetail);
    }

    function createRow({ transaction, instant }) {
        const row = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "history-row";
        button.dataset.transactionKey = transaction.key;
        button.dataset.type = transaction.type;
        button.innerHTML = `<span class="history-row-content"><strong></strong><span class="history-context"></span><span class="history-time"></span></span>
            <span class="history-row-value"><strong></strong><span></span></span><span class="history-chevron" aria-hidden="true">›</span>`;
        const typeLabel = transaction.type === "credit" ? "Credit" : "Spend";
        button.querySelector(".history-row-content strong").textContent = transaction.remark.trim() || typeLabel;
        const context = button.querySelector(".history-context");
        context.textContent = categoryLevels.map(level => categoryLabels[level].get(transaction[level].key)).join(" › ");
        const time = button.querySelector(".history-time");
        if (Number.isFinite(instant)) {
            const stamp = document.createElement("time");
            stamp.dateTime = transaction.timestamp;
            stamp.textContent = (byAmount ? dayFormat.format(instant) + " · " : "") + timeFormat.format(instant);
            time.append(stamp);
        } else {
            time.textContent = transaction.dateStatus === "invalid" ? "Unrecognized date" : "No saved date";
        }
        const value = button.querySelector(".history-row-value");
        value.firstElementChild.textContent = (transaction.type === "credit" ? "+" : "−") + formatAmount(transaction.amount);
        value.lastElementChild.textContent = typeLabel;
        const snapshot = renderedSnapshot;
        button.addEventListener("click", () => openEntry(transaction, snapshot));
        rowButtons.set(transaction.key, button);
        row.append(button);
        return row;
    }

    function renderPage(now = new Date()) {
        const start = currentPage * listPageSize;
        const end = Math.min(start + listPageSize, matching.length);
        rowButtons = new Map();
        const fragment = document.createDocumentFragment();
        if (end > start) {
            for (const { heading, rows } of groupHistoryRows(matching.slice(start, end), byAmount, now)) {
                if (heading) {
                    const title = document.createElement("h3");
                    title.className = "history-day";
                    title.textContent = heading;
                    fragment.append(title);
                }
                const entries = document.createElement("ul");
                entries.className = "history-rows";
                entries.append(...rows.map(createRow));
                fragment.append(entries);
            }
        }
        list.replaceChildren(fragment);
        element("pagination").hidden = matching.length <= listPageSize;
        element("previous").disabled = !start;
        element("next").disabled = end >= matching.length;
        element("page").textContent = matching.length > listPageSize
            ? `${countFormat.format(start + 1)}–${countFormat.format(end)} of ${countFormat.format(matching.length)}` : "";
    }

    function refresh() {
        if (root.hidden) return;
        const now = new Date();
        const today = startOfLocalDay(now);
        clearTimeout(midnightTimer);
        midnightTimer = setTimeout(refresh, getDateRange("today", { now }).end - now + 50);
        const { partitions, snapshot } = getRecords();
        if (!projected || renderedSnapshot !== snapshot) {
            // Exact entry keys are meaningful only in the source snapshot.
            selectedTransaction = undefined;
            index = createHistoryIndex(projectTransactions(partitions));
            categoryLabels = getCategoryLabels(index);
            refreshCategories(partitions);
            renderedSnapshot = snapshot;
            projected = true;
            resultsDirty = true;
        }

        if (pendingFilters) {
            const { filters, snapshot: origin } = pendingFilters;
            pendingFilters = undefined;
            if (origin === snapshot) {
                for (const [name, input] of Object.entries(controls)) {
                    if (!categoryLevels.includes(name)) input.value = filters[name] ?? input.options?.[0]?.value ?? "";
                }
                const sources = Object.fromEntries(categoryLevels.map(level => [
                    level, resolveHistoryPath(partitions, filters[level] ?? "")
                ]));
                refreshCategories(partitions, sources);
                form.querySelector("details").open = categoryLevels.some(level => filters[level]);
                selectedTransaction = filters.transactionKey;
                currentPage = 0;
                resultsDirty = true;
            }
        }
        if (!resultsDirty && renderedDay === today) return;
        resultsDirty = false;
        renderedDay = today;
        element("custom").hidden = controls.period.value !== "custom";
        const filters = Object.fromEntries(Object.entries(controls).map(([name, input]) => [name, input.value]));
        const result = selectHistory(index, { ...filters, transactionKey: selectedTransaction }, now);
        ({ matches: matching, byAmount } = result);
        const { summary } = result;
        currentPage = Math.min(currentPage, Math.max(0, Math.ceil(matching.length / listPageSize) - 1));
        element("spending").textContent = formatAmount(summary.totalRecordedSpending);
        element("credits").textContent = formatAmount(summary.totalRecordedCredits);
        element("spend-count").textContent = `${countFormat.format(summary.spendCount)} ${summary.spendCount === 1 ? "spend" : "spends"}`;
        element("credit-count").textContent = `${countFormat.format(summary.creditCount)} ${summary.creditCount === 1 ? "credit" : "credits"}`;
        element("average").textContent = summary.averageSpendAmount === null ? "—"
            : averageMoneyFormat.format(summary.averageSpendAmount);
        element("summary-note").textContent = summary.totalRecordedSpending === undefined
            ? "The total exceeds Sumio’s supported range. Individual entries remain available." : "";
        element("date-note").textContent = result.excludedUndated
            ? `${countFormat.format(result.excludedUndated)} matching ${result.excludedUndated === 1 ? "entry has" : "entries have"} no usable date and cannot appear in this period.`
            : "";
        element("results-status").textContent = selectedTransaction ? "Selected spend · " + matching.length
            : `${countFormat.format(matching.length)} ${matching.length === 1 ? "transaction" : "transactions"}`;
        const empty = element("empty");
        empty.hidden = matching.length !== 0;
        empty.textContent = result.invalidRange
            ? "Choose a start and end date, with the end on or after the start."
            : index.length ? "No transactions match these filters." : "Recorded spends and credits will appear here.";
        renderPage(now);
    }

    function filterChanged(event) {
        selectedTransaction = undefined;
        const name = event.target.name;
        const { partitions } = getRecords();
        if (categoryLevels.includes(name)) {
            sourceCategories[name] = resolveHistoryPath(partitions, event.target.value);
            const levelIndex = categoryLevels.indexOf(name);
            for (const dependent of categoryLevels.slice(levelIndex + 1)) sourceCategories[dependent] = undefined;
            refreshCategories(partitions);
        }
        currentPage = 0;
        resultsDirty = true;
        refresh();
    }

    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("input", event => { if (event.target === controls.search) filterChanged(event); });
    form.addEventListener("change", event => { if (event.target !== controls.search) filterChanged(event); });
    form.addEventListener("reset", () => {
        selectedTransaction = undefined;
        sourceCategories = {};
        currentPage = 0;
        resultsDirty = true;
        queueMicrotask(() => {
            refreshCategories(getRecords().partitions);
            refresh();
        });
    });
    for (const [id, direction] of [["previous", -1], ["next", 1]]) {
        element(id).addEventListener("click", () => {
            const nextPage = currentPage + direction;
            if (nextPage < 0 || nextPage * listPageSize >= matching.length) return;
            currentPage = nextPage;
            renderPage();
            element("results-title").focus();
        });
    }
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

    return {
        refresh,
        applyFilters(filters, snapshot) { pendingFilters = { filters, snapshot }; },
        restoreFocus(key) {
            (rowButtons.get(key) ?? element("results-title")).focus({ preventScroll: true });
        }
    };
}

// Labels in rows use the same sibling distinctions as the category selectors.
export function getCategoryLabels(index) {
    const partitions = getHistoryCategories(index, "partition");
    const expensesByPartition = new Map(partitions.map(({ key }) => [key, []]));
    const detailsByExpense = new Map();
    for (const row of index) {
        const { partition, expense } = row.transaction;
        expensesByPartition.get(partition.key).push(row);
        if (!detailsByExpense.has(expense.key)) detailsByExpense.set(expense.key, []);
        detailsByExpense.get(expense.key).push(row);
    }
    const toLabels = options => options.map(({ key, label }) => [key, label]);
    return {
        partition: new Map(toLabels(partitions)),
        expense: new Map(Array.from(expensesByPartition, ([key, rows]) => toLabels(getHistoryCategories(rows, "expense", key))).flat()),
        subDetail: new Map(Array.from(detailsByExpense, ([key, rows]) => toLabels(getHistoryCategories(rows, "subDetail", key))).flat())
    };
}
