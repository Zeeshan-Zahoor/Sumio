import assert from "node:assert/strict";
import test from "node:test";
import { prepareFinancialWorker, watchWaitingWorker } from "../pwa-setup.js";

const limits = { setupTimeout: 10, handshakeTimeout: 10 };
const registry = () => Object.assign(new EventTarget(), { controller: null });
const worker = (reply = true) => ({
    postMessage(message, [port]) {
        port.postMessage(reply === true ? message : reply);
    }
});

test("unsupported prerequisites do not contact the service worker", async () => {
    const workers = { get controller() { throw Error("must not contact worker"); } };
    assert.deepEqual(await prepareFinancialWorker(workers, false), { status: "unsupported" });
    assert.deepEqual(await prepareFinancialWorker(undefined, true), { status: "unsupported" });
});

test("first install waits for control then verifies compatibility without a reload", async () => {
    const workers = registry();
    const pending = prepareFinancialWorker(workers, true, Promise.resolve({}));
    const controller = worker();
    workers.controller = controller;
    workers.dispatchEvent(new Event("controllerchange"));
    assert.deepEqual(await pending, { status: "ready", controller });
});

test("registration failures and a worker that takes too long have distinct recovery states", async () => {
    const workers = registry();
    assert.deepEqual(await prepareFinancialWorker(workers, true, Promise.reject(Error()), limits),
        { status: "registration-failed" });
    assert.deepEqual(await prepareFinancialWorker(workers, true, Promise.resolve({}), limits),
        { status: "waiting-for-worker" });
    workers.controller = worker();
    assert.deepEqual(await prepareFinancialWorker(workers, true, undefined),
        { status: "ready", controller: workers.controller });
});

test("an existing compatible controller supports offline startup without waiting for registration", async () => {
    const workers = registry();
    workers.controller = worker();
    assert.deepEqual(await prepareFinancialWorker(workers, true, new Promise(() => {})),
        { status: "ready", controller: workers.controller });
});

test("unresponsive, mismatched and replaced controllers cannot enable saving", async () => {
    const workers = registry();
    for (const controller of [
        { postMessage() {} },
        { postMessage() { throw Error("postMessage failed"); } },
        worker("old protocol"),
        { postMessage(message, [port]) {
            workers.controller = worker();
            port.postMessage(message);
        } }
    ]) {
        workers.controller = controller;
        assert.deepEqual(await prepareFinancialWorker(workers, true, undefined, limits),
            { status: "incompatible-worker" });
    }
});

test("update notice tracks a genuinely waiting worker and ignores first installation", () => {
    const workers = registry();
    const registration = new EventTarget();
    const notices = [];
    watchWaitingWorker(workers, registration, waiting => notices.push(waiting));
    const installing = new EventTarget();
    registration.installing = installing;
    registration.dispatchEvent(new Event("updatefound"));
    registration.waiting = installing;
    installing.dispatchEvent(new Event("statechange"));
    assert.deepEqual(notices, [false, false, false]);
    workers.controller = worker();
    workers.dispatchEvent(new Event("controllerchange"));
    assert.equal(notices.at(-1), true);
    workers.controller = installing;
    workers.dispatchEvent(new Event("controllerchange"));
    assert.equal(notices.at(-1), false);
});
