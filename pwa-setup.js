const compatibilityMessage = "sumio:financial-lock-v1";
const timeout = Symbol("timeout");

function within(promise, milliseconds) {
    let timer;
    return Promise.race([
        promise,
        new Promise(resolve => { timer = setTimeout(() => resolve(timeout), milliseconds); })
    ]).finally(() => clearTimeout(timer));
}

// Return the controller that actually passed the compatibility handshake.
// The caller must still check its identity and verify the financial checkpoint.
export async function prepareFinancialWorker(workers, hasStorageCapabilities, registration, {
    setupTimeout = 10000, handshakeTimeout = 1000
} = {}) {
    if (!workers || !hasStorageCapabilities) return { status: "unsupported" };

    const waitForController = new AbortController();
    let controller = workers.controller;
    if (!controller) {
        const controlled = new Promise(resolve => {
            workers.addEventListener("controllerchange", () => {
                if (workers.controller) resolve(workers.controller);
            }, { signal: waitForController.signal });
        });
        try {
            controller = await within(Promise.race([
                controlled,
                registration.then(() => controlled)
            ]), setupTimeout);
        } catch {
            return { status: "registration-failed" };
        } finally {
            waitForController.abort();
        }
        if (controller === timeout) return { status: "waiting-for-worker" };
    }

    const { port1, port2 } = new MessageChannel();
    try {
        const response = new Promise((resolve, reject) => {
            port1.onmessage = ({ data }) => resolve(data);
            try {
                controller.postMessage(compatibilityMessage, [port2]);
            } catch (error) {
                reject(error);
            }
        });
        if (await within(response, handshakeTimeout) === compatibilityMessage && controller === workers.controller) {
            return { status: "ready", controller };
        }
    } catch {
        // An old or replaced worker cannot authorize saving.
    } finally {
        port1.close();
        port2.close();
    }
    return { status: "incompatible-worker" };
}

export function watchWaitingWorker(workers, registration, render) {
    function refresh() {
        render(Boolean(workers.controller && registration.waiting && registration.waiting !== workers.controller));
    }
    function watchInstalling() {
        registration.installing?.addEventListener("statechange", refresh);
        refresh();
    }
    registration.addEventListener("updatefound", watchInstalling);
    workers.addEventListener("controllerchange", refresh);
    watchInstalling();
}
