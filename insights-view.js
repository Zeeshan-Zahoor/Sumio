import { shiftDays, startOfMonth } from "./date-ranges.js";
import { selectSpendingCalendar } from "./heatmap.js";
import { formatAmount } from "./history.js";
import { INSIGHT_RULES } from "./insights.js";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const monthName = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const count = new Intl.NumberFormat();
const currencyAverage = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const share = ratio => ratio > 0 && ratio < .001 ? "<0.1%" : percent.format(ratio);
const span = range => shortDate.formatRange(range.start, shiftDays(range.end, -1));
const counts = (value, singular) => `${count.format(value)} ${singular}${value === 1 ? "" : "s"}`;
const element = (tag, text) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
};

export function createSpendingCalendar(root) {
    const el = id => root.querySelector("#calendar-" + id);
    const grid = el("days");
    let context;
    let month;
    let selected;
    let scopeKey;
    let calendar;

    function select(day, focus = false) {
        selected = day?.start;
        for (const button of grid.querySelectorAll("button")) {
            const active = Number(button.dataset.day) === selected;
            button.setAttribute("aria-pressed", String(active));
            button.tabIndex = active ? 0 : -1;
            if (active && focus) button.focus({ preventScroll: true });
        }
        el("selection").hidden = !day;
        if (!day) return;
        el("date").textContent = date.format(day.start);
        el("spending").textContent = formatAmount(day.spending);
        el("spends").textContent = counts(day.spendCount, "spend");
        el("credits").textContent = formatAmount(day.credits);
        el("credit-count").textContent = counts(day.creditCount, "credit");
        el("count").textContent = counts(day.spendCount + day.creditCount, "transaction");
        el("history").disabled = day.spendCount + day.creditCount === 0;
        el("history").onclick = () => context.drill({}, day);
    }

    function render() {
        const { index, range, categories, now } = context;
        calendar = selectSpendingCalendar(index, { month, range, categories }, now);
        const available = calendar.days.filter(day => "spending" in day);
        el("month").textContent = monthName.format(calendar.start);
        el("next").disabled = startOfMonth(month, 1) > calendar.today;
        el("previous").disabled = new Date(startOfMonth(month, -1)).getFullYear() < 1;
        el("empty").hidden = available.length > 0;
        el("empty").textContent = "No elapsed dates in this month match the selected period.";
        const days = document.createDocumentFragment();
        for (let i = 0; i < calendar.leading; i++) days.append(element("span"));
        for (const day of calendar.days) {
            const enabled = "spending" in day;
            const cell = element(enabled ? "button" : "span");
            cell.className = "calendar-cell";
            cell.dataset.status = day.status;
            if (day.intensity) cell.dataset.intensity = day.intensity;
            const label = enabled ? `${date.format(day.start)}. Recorded spending ${formatAmount(day.spending)}, ${counts(day.spendCount, "spend")}. Recorded credits ${formatAmount(day.credits)}, ${counts(day.creditCount, "credit")}.`
                : `${date.format(day.start)}. ${day.status === "future" ? "Future date" : "Outside the selected period"}.`;
            const number = element("span", String(new Date(day.start).getDate()));
            number.setAttribute("aria-hidden", "true");
            const marker = element("span", day.intensity ? "▮".repeat(day.intensity) : day.status === "zero" ? "·" : day.status === "future" ? "–" : "×");
            marker.className = "calendar-marker";
            marker.setAttribute("aria-hidden", "true");
            cell.append(number, marker);
            if (day.start === calendar.today) cell.setAttribute("aria-current", "date");
            if (enabled) {
                cell.type = "button";
                cell.dataset.day = day.start;
                cell.setAttribute("aria-label", label);
                cell.onclick = () => select(day);
            } else {
                cell.append(Object.assign(element("span", label), { className: "analytics-sr" }));
            }
            days.append(cell);
        }
        const focusedDay = grid.contains(document.activeElement);
        grid.replaceChildren(days);
        const legend = calendar.bands.map((limit, i) => {
            const previous = i ? calendar.bands[i - 1] : 0;
            const item = element("li", `${"▮".repeat(i + 1)} >${formatAmount(previous)} to ${formatAmount(limit)}`);
            item.dataset.intensity = i + 1;
            return item;
        });
        el("legend").replaceChildren(...legend);
        el("legend").hidden = !legend.length;
        el("no-spend").hidden = !available.length || !!legend.length;
        select(available.find(day => day.start === selected) ?? available.at(-1), focusedDay);
    }

    function browse(step, focusTarget) {
        const next = step ? startOfMonth(month, step) : startOfMonth(context.now);
        if (next > context.now || new Date(next).getFullYear() < 1) return;
        month = next;
        selected = undefined;
        render();
        if (focusTarget?.disabled) el("today").focus({ preventScroll: true });
    }

    for (const [id, step] of [["previous", -1], ["next", 1], ["today", 0]]) {
        el(id).onclick = () => browse(step, el(id));
    }
    grid.addEventListener("keydown", event => {
        const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const step = steps[event.key];
        if (!step || !event.target.matches("button")) return;
        event.preventDefault();
        const next = shiftDays(Number(event.target.dataset.day), step);
        const day = calendar.days.find(entry => entry.start === next && "spending" in entry);
        if (day) select(day, true);
    });

    const monday = new Date(2024, 0, 1);
    el("weekdays").replaceChildren(...Array.from({ length: 7 }, (_, i) => element("span", weekday.format(shiftDays(monday, i)))));
    return {
        refresh(options) {
            context = options;
            if (scopeKey !== options.scopeKey) {
                scopeKey = options.scopeKey;
                month = startOfMonth(options.range ? shiftDays(options.range.end, -1) : options.now);
                selected = undefined;
            }
            render();
        }
    };
}

export function renderFinancialInsights(root, insights, { categoryName, categoryDrill, drill, openPartition }) {
    const activity = root.querySelector("#insights-spending");
    const balances = root.querySelector("#insights-current");
    const currentList = balances.querySelector("ul");
    function card(title, detail, action, actionLabel = "View in History") {
        const item = element("li");
        item.append(element("h4", title), element("p", detail));
        if (action) {
            const button = element("button", actionLabel + " ↗");
            button.type = "button";
            button.className = "analytics-control";
            button.onclick = action;
            button.setAttribute("aria-label", `${actionLabel}: ${title}`);
            item.append(button);
        }
        return item;
    }
    const content = insights.spending.map(fact => {
        switch (fact.kind) {
            case "category":
                return card(`Leading category · ${categoryName(fact.key)}`,
                    `${formatAmount(fact.totalRecordedSpending)} accounts for ${share(fact.share)} of recorded spending.${fact.concentrated ? ` Concentration threshold: ${share(INSIGHT_RULES.concentrationShare)}.` : ""}`,
                    () => categoryDrill(fact.key));
            case "comparison": {
                const delta = (fact.difference > 0 ? "+" : "−") + formatAmount(Math.abs(fact.difference));
                const change = fact.percent !== null ? `${share(fact.percent / 100)} change.`
                    : fact.previousAmount === 0 ? "Percentage unavailable with a zero baseline." : "Percentage unavailable.";
                return card("Recorded change between periods", `${span(fact.current)}: ${formatAmount(fact.currentAmount)}. ${span(fact.prior)}: ${formatAmount(fact.previousAmount)}. Difference ${delta}. ${change}`);
            }
            case "frequency": {
                const day = fact.busiestDay;
                const busiest = day ? ` Most spends on ${shortDate.format(day.start)} (${counts(day.count, "spend")}).` : "";
                return card("Spending frequency", `Spends were recorded on ${count.format(fact.recordedDays)} of ${counts(fact.elapsedDays, "elapsed day")}. ${counts(fact.daysWithoutRecords, "day")} without a recorded spend. ${currencyAverage.format(fact.dailyAverage)} per elapsed day on average.${busiest}`,
                    day ? () => drill({ type: "spend" }, day) : null);
            }
            case "day":
                return card(`Highest-spending day · ${shortDate.format(fact.start)}`,
                    `${formatAmount(fact.amount)} across ${counts(fact.count, "spend")} · ${share(fact.share)} of dated spending in this scope.`,
                    () => drill({ type: "spend" }, fact));
            case "spend":
                return card("Largest recorded spend", `${formatAmount(fact.transaction.amount)} · ${share(fact.share)} of recorded spending in this scope.`,
                    () => drill({ transactionKey: fact.transaction.key, type: "spend", sort: "highest" }));
        }
    });
    activity.replaceChildren(...content);
    activity.hidden = !content.length;
    root.querySelector("#insights-empty").hidden = !!content.length;
    currentList.replaceChildren(...insights.current.map(fact => {
        const name = fact.occurrence > 1 ? `${fact.name} (${fact.occurrence})` : fact.name;
        const utilization = fact.full ? "100% used · fully utilized" : `${Math.floor(fact.utilization * 10) / 10}% used`;
        return card(name, `${utilization} of ${formatAmount(fact.allocated)} allocated · ${formatAmount(fact.remaining)} remaining${fact.unassigned === null ? "" : ` · ${formatAmount(fact.unassigned)} unassigned`}. Threshold ${INSIGHT_RULES.partitionThreshold}%.`,
            () => openPartition(fact.key), "View partition");
    }));
    balances.hidden = !insights.current.length;
}
