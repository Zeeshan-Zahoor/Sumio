// Construct calendar boundaries in device time. Advancing a date with setDate
// follows the local calendar even when a day lasts 23 or 25 hours.
export function startOfLocalDay(value) {
    if (value == null) return NaN;
    const date = new Date(value);
    return date.setHours(0, 0, 0, 0);
}

export function shiftDays(date, days) {
    const shifted = new Date(date);
    shifted.setDate(shifted.getDate() + days);
    return startOfLocalDay(shifted);
}

export function startOfMonth(date, offset = 0) {
    const first = new Date(date);
    first.setDate(1);
    first.setMonth(first.getMonth() + offset);
    return startOfLocalDay(first);
}

function parseLocalDate(value) {
    const match = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return NaN;
    const [y, m, d] = match.slice(1).map(Number);
    if (y < 1) return NaN;
    const date = new Date(0);
    date.setHours(12, 0, 0, 0);
    date.setFullYear(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return NaN;
    return startOfLocalDay(date);
}

// Returns numeric [start, end) local boundaries, or null for invalid input.
export function getDateRange(period, { now = new Date(), from, through, offset = 0 } = {}) {
    if (period === "custom") {
        const start = parseLocalDate(from);
        const last = parseLocalDate(through);
        const end = shiftDays(last, 1);
        return start <= last && Number.isFinite(end) ? { start, end } : null;
    }

    const today = startOfLocalDay(now);
    if (!Number.isFinite(today)) return null;

    switch (period) {
        case "today":
            return { start: shiftDays(today, offset), end: shiftDays(today, offset + 1) };
        case "yesterday":
            return { start: shiftDays(today, -1), end: today };
        case "week": {
            const start = shiftDays(today, offset * 7 - ((new Date(today).getDay() + 6) % 7));
            return { start, end: shiftDays(start, 7) };
        }
        case "month":
            return { start: startOfMonth(today, offset), end: startOfMonth(today, offset + 1) };
        case "previous-month":
            return { start: startOfMonth(today, offset - 1), end: startOfMonth(today, offset) };
        case "year": {
            const january = startOfMonth(today, -new Date(today).getMonth() + offset * 12);
            return { start: january, end: startOfMonth(january, 12) };
        }
        default:
            return null;
    }
}

export function isInDateRange(instant, range) {
    return Number.isFinite(instant) && !!range && instant >= range.start && instant < range.end;
}

// Compare calendar dates without counting hours across daylight-saving changes.
export function countLocalDays(start, end) {
    const ordinal = value => {
        const date = new Date(value);
        const utc = new Date(0);
        return utc.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
    };
    return Math.round((ordinal(end) - ordinal(start)) / 86400000);
}

export function toLocalDateInput(value) {
    const date = new Date(value);
    return [String(date.getFullYear()).padStart(4, "0"), date.getMonth() + 1, date.getDate()]
        .map(part => String(part).padStart(2, "0")).join("-");
}
