# Decisions

1. **Zero-dependency Node.js runtime (`node:http`, `node:test`, vanilla ESM frontend)**
   - Chose built-in Node.js (v20+) HTTP server and test runner with plain HTML/CSS/JS pages instead of Express, WebSockets, or a frontend build step. This keeps the framework small, fast to run on any laptop, and easy to inspect or extend with zero `npm install` step.

2. **Shared `DeviceAgent` module (`src/client/device-agent.js`) for browser and tests**
   - Put the battery watcher (`navigator.getBattery()`) and persistent offline report queue in a single dependency-injected ES module served directly to browsers at `/client/device-agent.js` and imported directly by `test/breaker-mapper.test.js`. Simulated devices in tests exercise the exact same queueing, retry, and Battery API/manual logic as real phones and laptops.

3. **HTTP polling + offline `localStorage` queue instead of WebSockets**
   - Because flipping a breaker may cut power to the Wi-Fi router, persistent connections drop mid-run. Plain HTTP `POST /api/reports` with a `localStorage`-backed queue, automatic retries on a timer and the browser `online` event, and server-side event ID deduplication naturally survives router outages without reconnection state complexity.

4. **Timestamp-window attribution with clock-offset calibration**
   - When a device registers, the server records `clockOffsetMs = serverNow - clientSentAt`. Each breaker step records its `[offAt, onAt]` window. When a delayed `power_lost` report arrives after Wi-Fi returns, the server picks the breaker that was off at that moment, then one that was off within two seconds of it, then the last breaker started before it (for a button tapped late). This attributes delayed reports to the right breaker even if the user already moved on.

5. **Dynamic breaker-by-breaker guided run**
   - Fuse boxes have different numbers of breakers and labels. Instead of requiring a fixed count upfront, the guided run starts at Breaker 1 (with optional custom labels) and lets the user advance to the next breaker or finish when done.

6. **Printable HTML map (`/map`) with `@media print` CSS**
   - Rendered a dedicated high-contrast table view with print-specific CSS that hides navigation buttons, so the user can print directly from the browser and keep the map next to the fuse box without needing a PDF library.

7. **Devices join over HTTPS with a certificate made at start-up**
   - Browsers expose `navigator.getBattery()` and the screen wake lock only on `https` pages (or `localhost`). Over plain `http` on the home Wi-Fi, no phone or laptop could report by itself. No public authority issues certificates for a home address, so `src/certificate.js` makes a self-signed one for this computer's addresses at each start, using only `node:crypto`. The key stays in memory. The cost is a browser warning the first time a device joins, which the main page and the README explain.
   - The same pages stay available over plain `http` for browsers without battery status (Safari, Firefox, every browser on iPhone and iPad), where the user taps a button and a warning would bring nothing.
   - The device page keeps the screen on while joined, because a locked phone stops watching its battery.
