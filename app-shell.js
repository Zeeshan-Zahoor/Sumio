const focusable = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable='true']";
const editable = "input:not([type=button],[type=checkbox],[type=radio],[type=submit],[type=file]), textarea, [contenteditable='true']";

export function manageAppShell() {
    const { body } = document;
    const overlays = [...document.querySelectorAll("[data-overlay]")];
    const backup = document.getElementById("backup-dialog");
    const drawer = document.getElementById("settings-drawer");
    const toast = document.getElementById("toast");
    const drawerBackdrop = document.querySelector(".drawer-overlay");
    const inert = new Set();
    const returnFocus = new Map();
    const visible = element => element?.getClientRects().length && !element.closest("[inert]");
    let active;
    let backupOpen = false;
    let lastFocus;
    let previousFocus;

    function syncOverlays() {
        const drawerOpen = drawer.classList.contains("open");
        const next = overlays.findLast(overlay => overlay === drawer ? drawerOpen : !overlay.closest(".hide"));
        body.toggleAttribute("data-overlay-open", Boolean(next || backup.open));
        if (active === next && backupOpen === backup.open) return;
        backupOpen = backup.open;

        for (const element of inert) element.inert = false;
        inert.clear();
        drawer.inert = !drawerOpen;
        active?.removeAttribute("aria-modal");

        const closing = active && !active.contains(next) && (active === drawer ? !drawerOpen : active.classList.contains("hide"));
        if (closing) {
            const opener = active === drawer ? document.querySelector(".hamburger") : returnFocus.get(active);
            if (!backup.open && (document.activeElement === body || active.contains(document.activeElement))) {
                const target = visible(opener) ? opener : !next ? document.querySelector("main:not([hidden]) h1") : null;
                target?.focus({ preventScroll: true });
            }
            returnFocus.delete(active);
        }

        const opening = next && next !== active;
        active = next;
        if (!active || backup.open) return;

        if (opening && !returnFocus.has(active)) {
            const opener = active.contains(lastFocus) ? previousFocus : lastFocus;
            if (opener && !active.contains(opener)) returnFocus.set(active, opener);
        }

        active.setAttribute("role", "dialog");
        active.setAttribute("aria-modal", "true");
        for (let element = active; element !== body; element = element.parentElement) {
            for (const sibling of element.parentElement.children) {
                if (sibling !== element && sibling !== toast && !(active === drawer && sibling === drawerBackdrop) && !sibling.inert) {
                    sibling.inert = true;
                    inert.add(sibling);
                }
            }
        }
        if (!active.contains(document.activeElement)) {
            active.querySelector(active.dataset.dismiss)?.focus({ preventScroll: true });
        }
    }

    const observer = new MutationObserver(syncOverlays);
    for (const overlay of overlays) observer.observe(overlay, { attributes: true, attributeFilter: ["class"] });
    observer.observe(backup, { attributes: true, attributeFilter: ["open"] });
    backup.addEventListener("close", () => {
        syncOverlays();
        if (!active && document.activeElement === body) document.querySelector(".hamburger").focus();
    });

    document.addEventListener("keydown", event => {
        if (!active || backup.open || event.defaultPrevented || event.isComposing) return;
        if (event.key === "Escape") {
            event.preventDefault();
            active.querySelector(active.dataset.dismiss)?.click();
        }
        if (event.key !== "Tab") return;
        const controls = [...active.querySelectorAll(focusable)].filter(control =>
            control.tabIndex >= 0 && !control.disabled && visible(control));
        const first = controls[0];
        const last = controls.at(-1);
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    });

    // Chromium can resize the layout viewport. Safari can resize just the
    // visual viewport. Use the last unobstructed height for either behavior.
    let fullHeight = window.innerHeight;
    let width = window.innerWidth;
    function syncViewport() {
        const height = window.visualViewport?.height ?? window.innerHeight;
        const scale = window.visualViewport?.scale ?? 1;
        const editing = document.activeElement?.matches(editable);
        if (width !== window.innerWidth || !editing && !body.hasAttribute("data-keyboard-open")) {
            width = window.innerWidth;
            fullHeight = window.innerHeight;
        }
        const mobileResize = navigator.maxTouchPoints > 0 || window.innerHeight - height > 100;
        const keyboard = scale === 1 && mobileResize && fullHeight - height > 100 &&
            (editing || body.hasAttribute("data-keyboard-open"));
        body.toggleAttribute("data-keyboard-open", keyboard);
        if (keyboard) body.style.setProperty("--app-height", `${height}px`);
        else body.style.removeProperty("--app-height");
    }
    window.addEventListener("resize", syncViewport);
    window.visualViewport?.addEventListener("resize", syncViewport);
    document.addEventListener("focusin", event => {
        previousFocus = lastFocus;
        lastFocus = event.target;
        syncViewport();
    });
    document.addEventListener("focusout", () => requestAnimationFrame(syncViewport));
}
