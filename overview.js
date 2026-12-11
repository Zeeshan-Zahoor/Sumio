import {
    getPartitionAllocatedAmount,
    getPartitionRemainingAmount,
    getPartitionUnassignedFunds,
    getPartitionUtilizationPercentage,
    getTotalRemainingPartitionFunds,
    getUnsectionedFunds,
    getWalletBalance
} from "./finance.js";
import { projectTransactions, summarizeTransactions } from "./analytics.js";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 3 });
const percent = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 });

export function formatOverviewAmount(value) {
    return Number.isFinite(value) ? money.format(value) : "Unavailable";
}

export function getPartitionOverview(partition) {
    const utilization = getPartitionUtilizationPercentage(partition);
    return {
        allocated: getPartitionAllocatedAmount(partition),
        remaining: getPartitionRemainingAmount(partition),
        unassigned: getPartitionUnassignedFunds(partition),
        utilization: Number.isFinite(utilization) ? utilization : null,
        progress: Number.isFinite(utilization) ? Math.min(100, Math.max(0, utilization)) : 0
    };
}

export function getFinancialOverview(totalBalance, partitions) {
    const balance = getWalletBalance(totalBalance);
    const partitioned = getTotalRemainingPartitionFunds(partitions);
    const unsectioned = getUnsectionedFunds(totalBalance, partitions);
    const sections = Array.isArray(partitions) ? partitions : [];
    const distribution = sections.map((partition, index) => ({
        key: index,
        name: (typeof partition === "string" ? partition : partition?.name) || "Unnamed section",
        amount: getPartitionRemainingAmount(partition),
        color: String(index % 5)
    }));
    distribution.push({ key: "unsectioned", name: "Un-sectioned", amount: unsectioned, color: "free" });

    // Allow ordinary floating-point subtraction noise at zero. Keep the saved
    // selector values in the text and use zero just for drawing the geometry.
    const tolerance = Math.max(Math.abs(balance), Math.abs(partitioned)) * Number.EPSILON * 4;
    const canChart = balance > 0 && Number.isFinite(partitioned) &&
        distribution.every(item => Number.isFinite(item.amount) &&
            item.amount >= (item.key === "unsectioned" ? -tolerance : 0));
    let activity = null;
    try {
        activity = summarizeTransactions(projectTransactions(sections));
    } catch (error) {
        // An aggregate outside the Number range should not block the wallet or its actions.
        if (!(error instanceof RangeError)) throw error;
    }
    return {
        balance, partitioned, unsectioned, distribution, canChart,
        hasEmptyDistribution: balance === 0 && distribution.every(item => item.amount === 0),
        activity
    };
}

export function formatPartitionUtilization(utilization) {
    return utilization === null ? "No allocation" : `${percent.format(utilization)}% used`;
}

export function renderFinancialOverview(root, totalBalance, partitions) {
    const summary = getFinancialOverview(totalBalance, partitions);
    const { balance, partitioned, unsectioned, activity, distribution, canChart, hasEmptyDistribution } = summary;
    const set = (id, value) => { root.querySelector(`#${id}`).textContent = value; };
    set("total-balance", formatOverviewAmount(balance));
    set("partitioned-funds", formatOverviewAmount(partitioned));
    set("un-sectioned", formatOverviewAmount(unsectioned));
    set("overview-spending", formatOverviewAmount(activity?.totalRecordedSpending));
    set("overview-credits", formatOverviewAmount(activity?.totalRecordedCredits));
    set("overview-spend-count", activity ? `${activity.spendCount} ${activity.spendCount === 1 ? "spend" : "spends"}` : "");
    set("overview-credit-count", activity ? `${activity.creditCount} ${activity.creditCount === 1 ? "entry" : "entries"}` : "");
    set("overview-activity-note", !activity ? "Recorded totals exceed the supported amount range."
        : activity.spendCount || activity.creditCount
        ? "From entries currently saved in Sumio."
        : "Spends and credits will appear here as you record them.");
    set("overview-chart-status", canChart ? "" : hasEmptyDistribution
        ? "No funds to chart yet."
        : "These balances can’t be shown as shares of the wallet.");

    const segments = root.querySelector(".wallet-segments");
    segments.replaceChildren();
    if (canChart) {
        for (const [amount, className] of [[partitioned, "fund-sectioned"], [unsectioned, "fund-unsectioned"]]) {
            const segment = root.ownerDocument.createElement("span");
            segment.className = className;
            segment.style.flexGrow = String(Math.max(0, amount) / balance);
            segments.append(segment);
        }
    }

    const arcs = root.querySelector("#overview-arcs");
    const legend = root.querySelector("#overview-legend");
    const doc = root.ownerDocument;
    arcs.replaceChildren();
    arcs.removeAttribute("data-highlight");
    legend.replaceChildren();
    let offset = 0;
    const visibleColors = distribution.filter(item => item.amount > 0).map(item => item.color);
    const colorsRepeat = new Set(visibleColors).size < visibleColors.length;
    let highlightedArc;
    const highlight = arc => {
        highlightedArc?.removeAttribute("data-current");
        highlightedArc = arc;
        arcs.toggleAttribute("data-highlight", Boolean(arc));
        arc?.setAttribute("data-current", "");
    };

    for (const item of distribution) {
        if (hasEmptyDistribution) break;
        const row = doc.createElement("li");
        const dot = doc.createElement("span");
        const name = doc.createElement("span");
        const amount = doc.createElement("strong");
        dot.className = "fund-dot";
        dot.dataset.color = item.color;
        name.textContent = item.name;
        amount.textContent = formatOverviewAmount(item.amount);
        row.append(dot, name, amount);
        legend.append(row);

        if (!canChart || item.amount <= 0) continue;
        const arc = doc.createElementNS("http://www.w3.org/2000/svg", "circle");
        const length = Math.min(100 - offset, (item.amount / balance) * 100);
        if (length <= 0) continue;
        arc.dataset.color = item.color;
        arc.setAttribute("cx", "56");
        arc.setAttribute("cy", "56");
        arc.setAttribute("r", "45");
        arc.setAttribute("pathLength", "100");
        arc.setAttribute("stroke-dasharray", `${length} ${100 - length}`);
        arc.setAttribute("stroke-dashoffset", String(-offset));
        arcs.append(arc);
        offset += length;

        // When colours repeat, a legend row can identify its exact arc by pointer or keyboard.
        if (colorsRepeat) {
            row.tabIndex = 0;
            const select = () => highlight(arc);
            const clear = () => {
                if (highlightedArc === arc && !row.matches(":hover, :focus")) highlight(null);
            };
            row.addEventListener("mouseenter", select);
            row.addEventListener("focus", select);
            row.addEventListener("mouseleave", clear);
            row.addEventListener("blur", clear);
        }
    }
}
