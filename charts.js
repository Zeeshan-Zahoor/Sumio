const svgNS = "http://www.w3.org/2000/svg";

function graphic(tag, attributes) {
    const node = document.createElementNS(svgNS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
}

function label(text, axis, position) {
    const node = document.createElement("span");
    node.className = "analytics-axis-label";
    node.textContent = text;
    node.style.setProperty("--position", position + "%");
    node.style.setProperty("--position-number", position / 100);
    node.dataset.axis = axis;
    return node;
}

const tinyMoney = new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", notation: "scientific", maximumSignificantDigits: 2
});
const compactMoney = new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", notation: "compact", maximumSignificantDigits: 2
});

// Geometry has no financial responsibility. The focusable overlay and value
// panel expose the same points without requiring users to interpret SVG marks.
export function renderTrendChart(root, points, { mode, selected, describe, shortDate, select }) {
    root.replaceChildren();
    if (!points.length) return;
    const max = Math.max(...points.map(point => point.amount));
    const yAt = amount => max ? 100 - amount / max * 92 : 100;
    const step = 100 / points.length;
    const xAt = index => (index + .5) * step;
    const plot = document.createElement("div");
    plot.className = "analytics-plot";
    const svg = graphic("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" });
    for (const fraction of max ? [0, .5, 1] : [0]) {
        const y = yAt(max * fraction);
        svg.append(graphic("line", { x1: 0, x2: 100, y1: y, y2: y, class: "analytics-gridline" }));
        const amount = max * fraction;
        const format = amount > 0 && (amount < .01 || amount >= 1e15) ? tinyMoney : compactMoney;
        root.append(label(format.format(amount), "money", y));
    }
    if (mode === "line") {
        const coords = points.map((point, i) => `${xAt(i)},${yAt(point.amount) - 1}`).join(" ");
        svg.append(graphic("polygon", { points: `${xAt(0)},100 ${coords} ${xAt(points.length - 1)},100`, class: "analytics-area" }));
        svg.append(graphic("polyline", { points: coords, class: "analytics-line" }));
    }
    const marks = document.createElement("div");
    marks.className = "analytics-marks";
    let buttons = [];
    function update(index) {
        for (const [i, button] of buttons.entries()) {
            button.tabIndex = i === index ? 0 : -1;
            button.setAttribute("aria-pressed", String(i === index));
            svg.querySelector(`[data-point="${i}"]`)?.classList.toggle("is-selected", i === index);
        }
    }
    buttons = points.map((point, i) => {
        const y = yAt(point.amount);
        if (mode === "bar") {
            const width = Math.min(14, step * .65);
            svg.append(graphic("rect", {
                x: xAt(i) - width / 2, width, y: Math.min(99.3, y), height: Math.max(.7, 100 - y),
                class: point.amount ? "analytics-bar" : "analytics-bar analytics-zero", "data-point": i
            }));
        }
        const button = document.createElement("button");
        button.type = "button";
        button.className = "analytics-point";
        button.setAttribute("aria-label", describe(point));
        if (mode === "line") {
            button.style.setProperty("--dot", (y - 1) + "%");
            button.classList.add("analytics-point-dot");
        }
        const choose = () => { update(i); select(i); };
        button.addEventListener("click", choose);
        button.addEventListener("focus", choose);
        button.addEventListener("keydown", event => {
            const targets = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: points.length - 1 };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            buttons[Math.max(0, Math.min(points.length - 1, targets[event.key]))].focus({ preventScroll: true });
        });
        return button;
    });
    marks.append(...buttons);
    plot.append(svg, marks);
    const axis = document.createElement("div");
    axis.className = "analytics-date-axis";
    const ticks = points.length === 1 ? [0] : [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
    for (const i of ticks) axis.append(label(shortDate(points[i]), "date", xAt(i)));
    root.append(plot, axis);
    update(selected);
    return update;
}

export function renderSpendingRing(root, groups, total) {
    const ring = graphic("svg", { viewBox: "0 0 120 120", "aria-hidden": "true" });
    const circle = attributes => graphic("circle", { cx: 60, cy: 60, r: 48, pathLength: 100, ...attributes });
    ring.append(circle({ class: "analytics-ring-track" }));
    let offset = 0;
    groups.forEach((group, index) => {
        const share = total > 0 ? group.totalRecordedSpending / total * 100 : 0;
        if (!share) return;
        ring.append(circle({
            "data-slice": index, class: "analytics-slice", "data-color": group.color,
            "stroke-dasharray": `${share} ${100 - share}`, "stroke-dashoffset": -offset
        }));
        offset += share;
    });
    root.replaceChildren(ring);
    return index => ring.querySelectorAll("[data-slice]").forEach(slice => {
        slice.classList.toggle("is-dimmed", index !== null && Number(slice.dataset.slice) !== index);
    });
}
