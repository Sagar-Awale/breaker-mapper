import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import { startServer } from '../src/server.js';
import { MappingSession, SAFETY_NOTE } from '../src/session.js';
import { DeviceAgent, createMemoryStorage } from '../src/client/device-agent.js';

/**
 * Simulated browser BatteryManager for testing automatic power-loss detection.
 */
class FakeBattery extends EventTarget {
  constructor(initialCharging = true) {
    super();
    this.charging = initialCharging;
  }

  setCharging(next) {
    this.charging = next;
    this.dispatchEvent(new Event('chargingchange'));
  }
}

/**
 * Helper to create a controllable Wi-Fi network that can go down when the router loses power.
 */
function createHomeNetwork() {
  const network = {
    online: true,
    fetchFn: async (url, options) => {
      if (!network.online) {
        throw new TypeError('Network unreachable (Wi-Fi router has no power)');
      }
      return fetch(url, options);
    },
  };
  return network;
}

async function apiPost(baseUrl, path, body = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function apiGet(baseUrl, path) {
  const res = await fetch(`${baseUrl}${path}`);
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, data };
}

describe('Joining over https', () => {
  // Browsers let a page read the battery only over https, so without this no
  // phone could report by itself.
  it('serves the device page over https with a certificate for this computer', async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1' });
    try {
      const certificate = new X509Certificate(app.certificate.cert);
      assert.ok(certificate.verify(certificate.publicKey));
      assert.equal(certificate.checkIP('127.0.0.1'), '127.0.0.1');
      assert.equal(certificate.checkHost('localhost'), 'localhost');
      assert.ok(Date.parse(certificate.validFrom) < Date.now());
      assert.ok(Date.parse(certificate.validTo) > Date.now());

      const page = await new Promise((resolve, reject) => {
        const options = { ca: app.certificate.cert, agent: false };
        https
          .get(`${app.secureUrl}/device`, options, async (res) => {
            const chunks = await res.toArray();
            resolve({ status: res.statusCode, html: Buffer.concat(chunks).toString() });
          })
          .on('error', reject);
      });
      assert.equal(page.status, 200);
      assert.match(page.html, /Join run/);

      const { data: state } = await apiGet(app.baseUrl, '/api/state');
      assert.equal(state.lanDeviceUrls.length, state.lanManualUrls.length);
      for (const url of state.lanDeviceUrls) {
        assert.equal(new URL(url).protocol, 'https:');
        assert.equal(new URL(url).port, String(app.httpsPort));
        assert.ok(certificate.checkIP(new URL(url).hostname));
      }
    } finally {
      await app.close();
    }
  });

  it('shows the real charging state of a device that joins', async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1' });
    const join = async (room, getBattery) => {
      const agent = new DeviceAgent({
        baseUrl: app.baseUrl,
        storage: createMemoryStorage(),
        getBattery,
        retryIntervalMs: 0,
      });
      return agent.register({ room, socket: 'Wall' });
    };
    try {
      const unplugged = await join('Study', async () => new FakeBattery(false));
      assert.deepEqual([unplugged.charging, unplugged.batteryApiSupported], [false, true]);
      const blocked = await join('Attic', async () => {
        throw new Error('Battery access denied');
      });
      assert.deepEqual([blocked.charging, blocked.batteryApiSupported], [true, false]);
    } finally {
      await app.close();
    }
  });
});

describe('Matching a report to a breaker', () => {
  /** Two breakers: the first off from 10 s to 20 s, the second from 21 s to 30 s. */
  function runTwoBreakers() {
    let clock = 0;
    const at = (seconds) => (clock = seconds * 1000);
    const session = new MappingSession({ now: () => clock });
    const { id } = session.registerDevice({ room: 'Hall', socket: 'Wall', clientSentAt: 0 });
    session.acknowledgeSafety();
    at(10);
    session.startRun();
    at(20);
    session.markBreakerOn();
    at(21);
    session.nextBreaker();
    at(30);
    session.markBreakerOn();
    const breakerAt = (seconds) =>
      session.ingestReports([{ deviceId: id, type: 'power_lost', occurredAt: seconds * 1000 }])
        .results[0].breakerId;
    return { session, at, breakerAt };
  }

  it('prefers the breaker that was off at that moment over one that started just after', () => {
    const { breakerAt } = runTwoBreakers();
    assert.equal(breakerAt(19.5), 'breaker-1');
    assert.equal(breakerAt(21.5), 'breaker-2');
    assert.equal(breakerAt(9), 'breaker-1');
  });

  it('gives a late tap to the last breaker before it, even if the report arrives much later', () => {
    const { session, at, breakerAt } = runTwoBreakers();
    at(100);
    session.nextBreaker();
    assert.equal(breakerAt(40), 'breaker-2');
  });

  it('ignores devices that are unplugged before the first breaker or after the run', () => {
    const { session, at, breakerAt } = runTwoBreakers();
    at(35);
    session.finishRun();
    assert.equal(breakerAt(1), null);
    assert.equal(breakerAt(60), null);
    assert.equal(breakerAt(34), 'breaker-2');
  });
});

describe('Breaker mapper end-to-end simulated home', () => {
  it('requires acknowledging the safety note before starting a run', async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1' });
    try {
      const blocked = await apiPost(app.baseUrl, '/api/run/start');
      assert.equal(blocked.status, 400);
      assert.match(blocked.data.error, /safety note/i);

      assert.match(SAFETY_NOTE, /switches/i);
      assert.match(SAFETY_NOTE, /wiring/i);
      assert.match(SAFETY_NOTE, /medical equipment/i);

      const ack = await apiPost(app.baseUrl, '/api/run/acknowledge-safety');
      assert.equal(ack.status, 200);
      assert.equal(ack.data.safetyAcknowledged, true);

      const started = await apiPost(app.baseUrl, '/api/run/start');
      assert.equal(started.status, 200);
      assert.equal(started.data.phase, 'breaker_off');
    } finally {
      await app.close();
    }
  });

  it('normal run: maps battery-API and manual-button devices across breakers and renders printable map', async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1' });
    const agents = [];
    try {
      const kitchenBattery = new FakeBattery(true);
      const kitchenLaptop = new DeviceAgent({
        baseUrl: app.baseUrl,
        storage: createMemoryStorage(),
        getBattery: async () => kitchenBattery,
        retryIntervalMs: 0,
      });
      agents.push(kitchenLaptop);

      // Simulates an iPhone without navigator.getBattery()
      const bedroomIphone = new DeviceAgent({
        baseUrl: app.baseUrl,
        storage: createMemoryStorage(),
        getBattery: null,
        retryIntervalMs: 0,
      });
      agents.push(bedroomIphone);

      await kitchenLaptop.register({ room: 'Kitchen', socket: 'Counter left' });
      const kitchenWatch = await kitchenLaptop.startWatching();
      assert.equal(kitchenWatch.mode, 'battery');

      await bedroomIphone.register({ room: 'Bedroom', socket: 'Bedside' });
      const bedroomWatch = await bedroomIphone.startWatching();
      assert.equal(bedroomWatch.mode, 'manual');

      await apiPost(app.baseUrl, '/api/run/acknowledge-safety');
      await apiPost(app.baseUrl, '/api/run/start', { breakerLabel: 'Breaker 1' });

      // Flip Breaker 1 off -> Kitchen laptop loses power automatically
      kitchenBattery.setCharging(false);
      await kitchenLaptop.flush();
      await apiPost(app.baseUrl, '/api/run/breaker-on');
      kitchenBattery.setCharging(true);
      await kitchenLaptop.flush();

      // Flip Breaker 2 off -> User taps "This device lost power" on iPhone
      await apiPost(app.baseUrl, '/api/run/next-breaker', { breakerLabel: 'Breaker 2' });
      bedroomIphone.reportPowerLost('manual');
      await bedroomIphone.flush();
      await apiPost(app.baseUrl, '/api/run/breaker-on');
      bedroomIphone.reportPowerRestored('manual');
      await bedroomIphone.flush();

      await apiPost(app.baseUrl, '/api/run/finish');

      const { data: map } = await apiGet(app.baseUrl, '/api/map');
      assert.equal(map.phase, 'finished');
      assert.equal(map.breakers.length, 2);
      assert.deepEqual(
        map.breakers[0].sockets.map((s) => `${s.room}: ${s.socket}`),
        ['Kitchen: Counter left']
      );
      assert.deepEqual(
        map.breakers[1].sockets.map((s) => `${s.room}: ${s.socket}`),
        ['Bedroom: Bedside']
      );
      assert.equal(map.unmappedDevices.length, 0);

      // Verify printable HTML map includes both breakers and sockets
      const { status, data: html } = await apiGet(app.baseUrl, '/map');
      assert.equal(status, 200);
      assert.match(html, /Fuse Box Breaker Map/);
      assert.match(html, /Breaker 1/);
      assert.match(html, /Kitchen/);
      assert.match(html, /Counter left/);
      assert.match(html, /Breaker 2/);
      assert.match(html, /Bedroom/);
      assert.match(html, /Bedside/);
    } finally {
      for (const a of agents) a.stop();
      await app.close();
    }
  });

  it('two sockets on one breaker: records both sockets under the same breaker', async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1' });
    const agents = [];
    try {
      const bat1 = new FakeBattery(true);
      const bat2 = new FakeBattery(true);

      const dev1 = new DeviceAgent({
        baseUrl: app.baseUrl,
        storage: createMemoryStorage(),
        getBattery: async () => bat1,
        retryIntervalMs: 0,
      });
      const dev2 = new DeviceAgent({
        baseUrl: app.baseUrl,
        storage: createMemoryStorage(),
        getBattery: async () => bat2,
        retryIntervalMs: 0,
      });
      agents.push(dev1, dev2);

      await dev1.register({ room: 'Living room', socket: 'TV wall' });
      await dev1.startWatching();
      await dev2.register({ room: 'Living room', socket: 'Sofa lamp' });
      await dev2.startWatching();

      await apiPost(app.baseUrl, '/api/run/acknowledge-safety');
      await apiPost(app.baseUrl, '/api/run/start', { breakerLabel: 'Breaker 1' });

      // Both devices lose power simultaneously on Breaker 1
      bat1.setCharging(false);
      bat2.setCharging(false);
      await Promise.all([dev1.flush(), dev2.flush()]);

      await apiPost(app.baseUrl, '/api/run/breaker-on');
      await apiPost(app.baseUrl, '/api/run/finish');

      const { data: map } = await apiGet(app.baseUrl, '/api/map');
      assert.equal(map.breakers.length, 1);
      assert.deepEqual(
        map.breakers[0].sockets.map((s) => `${s.room}: ${s.socket}`),
        ['Living room: TV wall', 'Living room: Sofa lamp']
      );
    } finally {
      for (const a of agents) a.stop();
      await app.close();
    }
  });

  it('breaker with no devices: records empty socket list and preserves unmapped devices', async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1' });
    const agents = [];
    try {
      const bat = new FakeBattery(true);
      const dev = new DeviceAgent({
        baseUrl: app.baseUrl,
        storage: createMemoryStorage(),
        getBattery: async () => bat,
        retryIntervalMs: 0,
      });
      agents.push(dev);

      await dev.register({ room: 'Office', socket: 'Desk' });
      await dev.startWatching();

      await apiPost(app.baseUrl, '/api/run/acknowledge-safety');
      await apiPost(app.baseUrl, '/api/run/start', { breakerLabel: 'Breaker 1' });
      // Nobody loses power on Breaker 1
      await apiPost(app.baseUrl, '/api/run/breaker-on');

      await apiPost(app.baseUrl, '/api/run/next-breaker', { breakerLabel: 'Breaker 2' });
      bat.setCharging(false);
      await dev.flush();
      await apiPost(app.baseUrl, '/api/run/breaker-on');
      await apiPost(app.baseUrl, '/api/run/finish');

      const { data: map } = await apiGet(app.baseUrl, '/api/map');
      assert.equal(map.breakers.length, 2);
      assert.deepEqual(map.breakers[0].sockets, []);
      assert.deepEqual(
        map.breakers[1].sockets.map((s) => `${s.room}: ${s.socket}`),
        ['Office: Desk']
      );

      const { data: html } = await apiGet(app.baseUrl, '/map');
      assert.match(html, /No devices reported/);
    } finally {
      for (const a of agents) a.stop();
      await app.close();
    }
  });

  it('router losing power: queues reports offline and attributes them to the right breaker when Wi-Fi returns', async () => {
    let clock = 1_700_000_000_000;
    const now = () => clock;
    const session = new MappingSession({ now });
    const app = await startServer({ port: 0, host: '127.0.0.1', session });
    const network = createHomeNetwork();
    const agents = [];

    try {
      const hallwayBat = new FakeBattery(true);
      const kitchenBat = new FakeBattery(true);

      const hallwayPhone = new DeviceAgent({
        baseUrl: app.baseUrl,
        fetchFn: network.fetchFn,
        storage: createMemoryStorage(),
        getBattery: async () => hallwayBat,
        now,
        retryIntervalMs: 0,
      });
      const kitchenPhone = new DeviceAgent({
        baseUrl: app.baseUrl,
        fetchFn: network.fetchFn,
        storage: createMemoryStorage(),
        getBattery: async () => kitchenBat,
        now,
        retryIntervalMs: 0,
      });
      agents.push(hallwayPhone, kitchenPhone);

      await hallwayPhone.register({ room: 'Hallway', socket: 'Router outlet' });
      await hallwayPhone.startWatching();
      await kitchenPhone.register({ room: 'Kitchen', socket: 'Fridge wall' });
      await kitchenPhone.startWatching();

      await apiPost(app.baseUrl, '/api/run/acknowledge-safety');

      // Breaker 1 powers both the router and the Hallway outlet.
      clock += 10_000;
      await apiPost(app.baseUrl, '/api/run/start', { breakerLabel: 'Breaker 1' });

      // Flip Breaker 1 off -> Wi-Fi router immediately drops!
      clock += 1_000;
      network.online = false;

      // Hallway phone loses power while offline -> report must be queued locally.
      clock += 500;
      hallwayBat.setCharging(false);
      await hallwayPhone.flush();
      assert.equal(hallwayPhone.queue.length, 1);
      assert.equal(hallwayPhone.connectionState, 'offline');

      // Host turns Breaker 1 back on.
      clock += 10_000;
      await apiPost(app.baseUrl, '/api/run/breaker-on');
      hallwayBat.setCharging(true);
      await hallwayPhone.flush();
      // Still offline while router boots; both power_lost and power_restored are queued.
      assert.equal(hallwayPhone.queue.length, 2);

      // Even if the host moves on to Breaker 2 before the router finishes booting:
      clock += 15_000;
      await apiPost(app.baseUrl, '/api/run/next-breaker', { breakerLabel: 'Breaker 2' });

      // Router finishes rebooting and Wi-Fi comes back!
      clock += 5_000;
      network.online = true;

      // Hallway phone flushes its queued reports from Breaker 1.
      const flushResult = await hallwayPhone.flush();
      assert.equal(flushResult.sent, 2);
      assert.equal(flushResult.remaining, 0);
      assert.equal(hallwayPhone.connectionState, 'online');

      // Kitchen phone loses power on Breaker 2.
      clock += 1_000;
      kitchenBat.setCharging(false);
      await kitchenPhone.flush();
      await apiPost(app.baseUrl, '/api/run/breaker-on');
      await apiPost(app.baseUrl, '/api/run/finish');

      const { data: map } = await apiGet(app.baseUrl, '/api/map');
      assert.equal(map.breakers.length, 2);
      assert.deepEqual(
        map.breakers[0].sockets.map((s) => `${s.room}: ${s.socket}`),
        ['Hallway: Router outlet']
      );
      assert.deepEqual(
        map.breakers[1].sockets.map((s) => `${s.room}: ${s.socket}`),
        ['Kitchen: Fridge wall']
      );
    } finally {
      for (const a of agents) a.stop();
      await app.close();
    }
  });
});
