import { projectTransactions } from "./analytics.js";
import { renderSpendingRing, renderTrendChart } from "./charts.js";
import { getDateRange, shiftDays, startOfLocalDay, toLocalDateInput } from "./date-ranges.js";
import { categoryLevels, createHistoryIndex, formatAmount, getCategoryLabels, getHistoryCategories, resolveHistoryPath } from "./history.js";
import { createSpendingCalendar, renderFinancialInsights } from "./insights-view.js";
import { selectFinancialInsights } from "./insights.js";
import { selectSpendingAnalytics } from "./spending-analytics.js";

const dates = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const shortMonth = new Intl.DateTimeFormat(undefined, { month: "short", year: "2-digit" });
const count = new Intl.NumberFormat();
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const average = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const rangeLabel = ({ start, end }) => start === shiftDays(end, -1)
    ? dates.format(start) : dates.formatRange(start, shiftDays(end, -1));
const scopeKeys = key => Object.fromEntries(
    categoryLevels.slice(0, key.split("/").length).map((level, i) => [level, key.split("/").slice(0, i + 1).join("/")])
);
const spendCount = value => `${count.format(value)} ${value === 1 ? "spend" : "spends"}`;
const initialLimit = 5;

export function createAnalyticsView(root, { getRecords, openHistory, withCurrentScope, openPartition }) {
    const el = id => root.querySelector("#analytics-" + id);
    const form = el("filters");
    const calendar = createSpendingCalendar(root.querySelector(".spending-calendar"));
    const input = name => form.elements.namedItem(name);
    const period = input("period");
    const nowDate = toLocalDateInput(Date.now());
    input("from").value = toLocalDateInput(getDateRange("month").start);
    input("through").value = nowDate;
    let index = [];
    let labels;
    let sources = {};
    let renderedSnapshot;
    let midnightTimer;
    let renderedDay;
    let dirty = true;
    let offset = 0;
    let selectedPoint = null;
    let selectedCategory = null;
    let visibleCategories = initialLimit;

    function updateCategories(partitions) {
        let parent = "";
        const all = ["All partitions", "All expenses", "All sub-details"];
        const prompt = ["", "Choose a partition", "Choose an expense"];
        categoryLevels.forEach((level, i) => {
            const select = input(level);
            const options = parent === null ? [] : getHistoryCategories(index, level, parent);
            select.replaceChildren(new Option(parent === null ? prompt[i] : all[i], ""));
            select.disabled = parent === null;
            let selected = "";
            for (const { key, label } of options) {
                select.add(new Option(label, key));
                if (sources[level] && sources[level] === resolveHistoryPath(partitions, key)) selected = key;
            }
            select.value = selected;
            if (!selected) delete sources[level];
            parent = selected || null;
        });
    }

    function updateScope(key) {
        const { partitions } = getRecords();
        sources = Object.fromEntries(Object.entries(scopeKeys(key)).map(([level, path]) =>
            [level, resolveHistoryPath(partitions, path)]));
        updateCategories(partitions);
        el("categories").open = true;
        resetSelections();
        refresh();
        input(categoryLevels[key.split("/").length - 1]).focus();
    }

    function statistic(label, value, note, action) {
        const card = document.createElement("div");
        const title = document.createElement("dt");
        const data = document.createElement("dd");
        title.textContent = label;
        if (action) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "analytics-metric-link";
            button.textContent = value + " ↗";
            button.setAttribute("aria-label", label + ", " + value + ". View in History");
            button.onclick = action;
            data.append(button);
        } else data.textContent = value;
        card.append(title, data);
        if (note) {
            const extra = document.createElement("dd");
            extra.textContent = note;
            card.append(extra);
        }
        return card;
    }

    function renderTrend(result, drill) {
        const { points, unit, label } = result.trend;
        const selection = el("selection");
        const plot = el("plot");
        const hasPoints = points.some(point => point.count > 0);
        el("trend-caption").textContent = hasPoints
            ? `${label} · ${formatAmount(result.datedSpending)} in dated spends` : "";
        plot.hidden = !hasPoints;
        selection.hidden = !hasPoints;
        el("trend-empty").hidden = hasPoints;
        if (!hasPoints) {
            plot.replaceChildren();
            return;
        }
        let pointIndex = points.findIndex(point => point.start === selectedPoint);
        if (pointIndex < 0) pointIndex = points.findLastIndex(point => point.count);
        if (pointIndex < 0) pointIndex = points.length - 1;
        const describe = point => `${rangeLabel(point)}, ${formatAmount(point.amount)}, ${spendCount(point.count)}`;
        const value = el("point-value");
        function report(index) {
            const point = points[index];
            pointIndex = index;
            selectedPoint = point.start;
            value.firstElementChild.textContent = formatAmount(point.amount);
            value.lastElementChild.textContent = `${rangeLabel(point)} · ${spendCount(point.count)}`;
            el("point-prev").disabled = index === 0;
            el("point-next").disabled = index === points.length - 1;
            el("point-history").onclick = () => drill({ type: "spend" }, point);
        }
        const highlight = renderTrendChart(plot, points, {
            mode: el("mode").value, selected: pointIndex, describe,
            shortDate: point => (unit === "month" ? shortMonth : shortDate).format(point.start), select: report
        });
        for (const [id, step] of [["point-prev", -1], ["point-next", 1]]) el(id).onclick = () => {
            const next = pointIndex + step;
            if (next < 0 || next >= points.length) return;
            highlight(next);
            report(next);
            if (el(id).disabled) el(step < 0 ? "point-next" : "point-prev").focus({ preventScroll: true });
        };
        report(pointIndex);
    }

    function renderBreakdown(result, drill, selectScope) {
        const { breakdown, summary: { totalRecordedSpending: total } } = result;
        const level = el("level").value;
        el("distribution").hidden = !breakdown.length;
        el("breakdown-empty").hidden = !!breakdown.length;
        el("ranking").replaceChildren();
        const displayed = breakdown.slice(0, visibleCategories);
        const groups = breakdown.slice(0, initialLimit).map((group, color) => ({ ...group, color }));
        const remainder = breakdown.slice(initialLimit);
        if (remainder.length) {
            // Sum the underlying records with the shared decimal accumulator.
            const topKeys = new Set(groups.map(group => group.key));
            const others = result.breakdownRemainder(topKeys);
            groups.push({ totalRecordedSpending: others, color: "other" });
        }
        const highlight = renderSpendingRing(el("ring"), groups, total);
        el("ring-total").textContent = formatAmount(total);
        const more = el("more");
        more.hidden = breakdown.length <= initialLimit;
        more.textContent = visibleCategories >= breakdown.length ? "Show fewer categories" : "Show more categories";
        more.onclick = () => {
            visibleCategories = visibleCategories >= breakdown.length ? initialLimit : visibleCategories + 15;
            if (!displayed.slice(0, visibleCategories).some(group => group.key === selectedCategory)) selectedCategory = null;
            renderBreakdown(result, drill, selectScope);
        };
        const buttons = [];
        function select(key) {
            selectedCategory = key;
            const i = displayed.findIndex(group => group.key === key);
            for (const [j, button] of buttons.entries()) button.setAttribute("aria-pressed", String(i === j));
            highlight(i < 0 ? null : Math.min(i, initialLimit));
            el("category-actions").hidden = i < 0;
            el("category-scope").onclick = () => selectScope(key);
            el("category-history").onclick = () => drill({ ...scopeKeys(key), type: "spend" });
        }
        for (const [i, group] of displayed.entries()) {
            const li = document.createElement("li");
            const button = document.createElement("button");
            button.type = "button";
            button.className = "analytics-ranking-row";
            button.dataset.color = i < initialLimit ? i : "other";
            const path = scopeKeys(group.key);
            const context = categoryLevels.slice(0, categoryLevels.indexOf(level)).map(parent => labels[parent].get(path[parent]));
            const name = labels[level].get(group.key);
            const dot = document.createElement("span");
            dot.className = "analytics-dot";
            const category = document.createElement("span");
            const label = document.createElement("strong");
            label.textContent = name;
            category.append(label);
            const note = document.createElement("small");
            note.textContent = [...context, spendCount(group.spendCount)].join(" · ");
            category.append(note);
            const values = document.createElement("span");
            values.className = "analytics-rank-value";
            const amount = document.createElement("strong");
            amount.textContent = formatAmount(group.totalRecordedSpending);
            const share = document.createElement("small");
            const ratio = total > 0 ? group.totalRecordedSpending / total : null;
            share.textContent = ratio === null ? "—" : ratio > 0 && ratio < .001 ? "<0.1%" : percent.format(ratio);
            values.append(amount, share);
            button.append(dot, category, values);
            button.onclick = () => select(selectedCategory === group.key ? null : group.key);
            button.onpointerenter = () => highlight(Math.min(i, initialLimit));
            button.onpointerleave = () => select(selectedCategory);
            button.onfocus = () => highlight(Math.min(i, initialLimit));
            button.onblur = () => select(selectedCategory);
            buttons.push(button);
            li.append(button);
            el("ranking").append(li);
        }
        select(selectedCategory);
    }

    function renderComparison(comparison) {
        const values = el("comparison-values");
        values.hidden = !comparison;
        el("comparison-caption").textContent = comparison
            ? comparison.equalElapsed ? "Recorded spending over equal elapsed days" : "Recorded spending only"
            : "Choose a dated period to compare.";
        const note = el("comparison-note");
        if (!comparison) {
            note.textContent = "All-recorded totals can include entries without dates.";
            return;
        }
        const { current, prior, currentAmount, previousAmount, difference, percent: change, hasRecordedActivity } = comparison;
        const sign = difference > 0 ? "+" : difference < 0 ? "−" : "";
        values.replaceChildren(
            statistic("Selected period", formatAmount(currentAmount), rangeLabel(current)),
            statistic("Previous period", formatAmount(previousAmount), rangeLabel(prior)),
            statistic("Difference", sign + formatAmount(Math.abs(difference)), change === null
                ? previousAmount === 0 ? "No percentage with a zero baseline" : "Percentage unavailable"
                : (change > 0 ? "+" : "") + percent.format(change / 100))
        );
        note.textContent = hasRecordedActivity
            ? "These ranges compare saved records. Activity outside Sumio is unknown."
            : "One or both ranges have no dated records in this scope. Historical coverage is uncertain.";
    }

    function resetSelections() {
        dirty = true;
        selectedPoint = null;
        selectedCategory = null;
        visibleCategories = initialLimit;
    }

    function refresh() {
        if (root.hidden) return;
        const { partitions, snapshot } = getRecords();
        if (!snapshot) return;
        const now = new Date();
        const today = startOfLocalDay(now);
        clearTimeout(midnightTimer);
        midnightTimer = setTimeout(refresh, getDateRange("today", { now }).end - now + 50);
        if (snapshot !== renderedSnapshot) {
            index = createHistoryIndex(projectTransactions(partitions));
            labels = getCategoryLabels(index);
            updateCategories(partitions);
            renderedSnapshot = snapshot;
            resetSelections();
        }
        if (!dirty && renderedDay === today) return;
        dirty = false;
        renderedDay = today;
        const filters = { offset, aggregation: el("aggregation").value, level: el("level").value };
        for (const name of ["period", "from", "through", ...categoryLevels]) filters[name] = input(name).value;
        const categories = Object.fromEntries(categoryLevels.filter(level => filters[level]).map(level => [level, filters[level]]));
        const browse = filters.period !== "custom" && filters.period !== "all";
        el("browse").hidden = !browse;
        el("custom").hidden = filters.period !== "custom";
        const next = browse ? getDateRange(filters.period, { now, offset: offset + 1 }) : null;
        const previous = browse ? getDateRange(filters.period, { now, offset: offset - 1 }) : null;
        el("earlier").disabled = !Number.isFinite(previous?.start) || new Date(previous.start).getFullYear() < 1;
        el("later").disabled = !next || next.start > today;
        const notice = el("notice");
        let result;
        try {
            result = selectSpendingAnalytics(index, filters, now);
        } catch (error) {
            if (!(error instanceof RangeError)) throw error;
        }
        const valid = result && !result.invalidRange && (result.range || filters.period === "all");
        el("report").hidden = !valid;
        el("history").disabled = !valid;
        notice.hidden = !!valid;
        const scope = result?.requested ? rangeLabel(result.requested) : filters.period === "all" ? "All recorded entries" : "";
        const elapsed = result?.range && result.range.end < result.requested.end ? " · Through today" : "";
        const names = categoryLevels.filter(level => categories[level]).map(level => labels[level].get(categories[level]));
        el("scope").textContent = [scope + elapsed, ...names].filter(Boolean).join(" · ");
        if (!valid) {
            notice.textContent = !result ? "These totals exceed Sumio’s supported range. Try a narrower selection."
                : result.invalidRange ? "Choose a start and end date, with the end on or after the start."
                : "This period starts in the future. Choose an elapsed period.";
            return;
        }
        const isCurrent = () => renderedSnapshot === snapshot && getRecords().snapshot === snapshot && !root.hidden;
        const selectScope = key => {
            if (isCurrent()) withCurrentScope(scopeKeys(key), snapshot, () => updateScope(key));
        };
        const drill = (extra, range = result.range) => {
            if (!isCurrent()) return;
            const date = range ? { period: "custom", from: toLocalDateInput(range.start), through: toLocalDateInput(shiftDays(range.end, -1)) } : { period: "all" };
            openHistory({ ...categories, ...date, ...extra }, snapshot);
        };
        el("history").onclick = () => drill({});
        const { summary, undated } = result;
        const stats = [
            statistic("Recorded spending", formatAmount(summary.totalRecordedSpending), spendCount(summary.spendCount)),
            statistic("Recorded credits", formatAmount(summary.totalRecordedCredits),
                `${count.format(summary.creditCount)} ${summary.creditCount === 1 ? "credit" : "credits"}`)
        ];
        if (summary.largestSpend) stats.push(
            statistic("Average spend", average.format(summary.averageSpendAmount)),
            statistic("Largest spend", formatAmount(summary.largestSpend.amount), "", () =>
                drill({ transactionKey: summary.largestSpend.key, type: "spend", sort: "highest" }))
        );
        if (result.dailyAverage !== null) stats.push(statistic("Daily average", average.format(result.dailyAverage),
            `${count.format(result.elapsedDays)} elapsed calendar ${result.elapsedDays === 1 ? "day" : "days"}`));
        el("summary").replaceChildren(...stats);
        const trendStats = [];
        if (result.highestDay) trendStats.push(statistic("Highest-spending day", formatAmount(result.highestDay.amount),
            dates.format(result.highestDay.start), () => drill({ type: "spend" }, result.highestDay)));
        if (result.elapsedDays !== null) trendStats.push(statistic("Days with recorded spends", count.format(result.recordedDays),
            `${count.format(result.daysWithoutRecords)} elapsed ${result.daysWithoutRecords === 1 ? "day" : "days"} without a recorded spend`));
        el("trend-stats").hidden = !trendStats.length;
        el("trend-stats").replaceChildren(...trendStats);
        const disclosure = [];
        if (undated.count) {
            const missing = undated.count - undated.invalid;
            disclosure.push(`${spendCount(undated.count)} (${formatAmount(undated.amount)}) have no usable date: ${count.format(missing)} missing, ${count.format(undated.invalid)} unrecognized. ${filters.period === "all"
                ? "All-recorded totals and the breakdown include them. The trend excludes them."
                : "They appear in all-recorded totals only and are excluded from this period and its comparison."}`);
        }
        if (result.futureSpends) disclosure.push(`${spendCount(result.futureSpends)} dated after today appear in all-recorded totals but outside the trend.`);
        el("undated").hidden = !disclosure.length;
        el("undated").textContent = disclosure.join(" ");
        renderTrend(result, drill);
        renderBreakdown(result, drill, selectScope);
        renderComparison(result.comparison);
        calendar.refresh({ index, range: result.range, categories, now, drill,
            scopeKey: JSON.stringify([filters.period, result.range, categories]) });
        renderFinancialInsights(root.querySelector("#financial-insights"), selectFinancialInsights(result, partitions), {
            categoryName: key => Object.entries(scopeKeys(key)).map(([level, path]) => labels[level].get(path)).join(" › "),
            categoryDrill: key => drill({ ...scopeKeys(key), type: "spend" }),
            drill,
            openPartition: key => { if (isCurrent()) openPartition(key, snapshot); }
        });
    }

    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("change", event => {
        const name = event.target.name;
        if (name === "period") offset = 0;
        if (categoryLevels.includes(name)) {
            const { partitions } = getRecords();
            sources[name] = resolveHistoryPath(partitions, event.target.value);
            for (const child of categoryLevels.slice(categoryLevels.indexOf(name) + 1)) delete sources[child];
            updateCategories(partitions);
        }
        resetSelections();
        refresh();
    });
    for (const [id, shift] of [["earlier", -1], ["later", 1]]) el(id).onclick = () => {
        offset += shift;
        resetSelections();
        refresh();
        if (el(id).disabled) el(shift < 0 ? "later" : "earlier").focus({ preventScroll: true });
    };
    for (const id of ["mode", "aggregation", "level"]) el(id).onchange = () => {
        if (id === "level") {
            selectedCategory = null;
            visibleCategories = initialLimit;
        }
        dirty = true;
        refresh();
    };
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    return { refresh };
}
