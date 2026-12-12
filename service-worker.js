const CACHE_NAME = "sumio-dev-v5.8.0";

self.addEventListener("message", (event) => {
  if (event.data === "sumio:financial-lock-v1") {
    event.ports[0]?.postMessage(event.data);
  }
});

/* ================= STATIC ASSETS ================= */
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",

  // CSS
  "./style.css",
  "./edit_amount_window.css",
  "./expense_model.css",
  "./expense_details_box.css",
  "./spend_credit_modals.css",
  "./partition_modal.css",
  "./add_subdetail_modal.css",
  "./delete_confirmation.css",
  "./delete_overlay.css",
  "./slider.css",
  "./app_reset_modal.css",
  "./toast.css",
  "./about.css",
  "./add_from_partition_modal.css",
  "./details.css",
  "./partition_card.css",
  "./expense_container.css",
  "./progress_circle.css",
  "./helpers.css",
  "./initial_messages.css",
  "./theme-dark.css",
  "./theme-ivory.css",
  "./backup.css",
  "./overview.css",
  "./history.css",
  "./analytics.css",
  "./insights.css",
  "./app-shell.css",

  // JS
  "./script.js",
  "./app-shell.js",
  "./pwa-setup.js",
  "./finance.js",
  "./analytics.js",
  "./overview.js",
  "./history.js",
  "./analytics-view.js",
  "./spending-analytics.js",
  "./charts.js",
  "./heatmap.js",
  "./insights.js",
  "./insights-view.js",
  "./date-ranges.js",
  "./backup.js",
  "./financial-coordination.js",

  // Assets
  "./icons/icon-48.png",
  "./icons/icon-72.png",
  "./icons/icon-96.png",
  "./icons/icon-144.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./small_sigma_3.png"
];

/* ================= INSTALL ================= */
self.addEventListener("install", (event) => {
  console.log("[SW] Installing...");
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  // Wait for older clients to close before activating this cache.
});

/* ================= ACTIVATE ================= */
self.addEventListener("activate", (event) => {
  console.log("[SW] Activating...");
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.map(key => {
          if (key !== CACHE_NAME) {
            console.log("[SW] Deleting old cache:", key);
            return caches.delete(key);
          }
        })
      )
    ).then(() => self.clients.claim())
  );
});

/* ================= FETCH ================= */
self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") return;

  /* CRITICAL: Handle navigation requests FIRST */
  if (request.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE_NAME).then(cache =>
        cache.match("./index.html").then(cached => {
          return cached || fetch(request);
        })
      )
    );
    return;
  }

  /* Only serve assets from this worker's version. */
  event.respondWith(
    caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match(request);
      if (cached) return cached;

      return fetch(request)
        .then(networkResponse => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            networkResponse.type === "basic"
          ) {
            const clone = networkResponse.clone();
            cache.put(request, clone);
          }
          return networkResponse;
        })
        .catch(() => {
          // Optional: silent fail for assets
          return cached;
        });
    })
  );
});
