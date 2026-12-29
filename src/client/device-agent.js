/**
 * Device-side power watcher and offline-resilient report queue.
 * Runs in modern browsers (ES module) and in Node.js for simulated device tests.
 */

export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function makeEventId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultStorage() {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      return globalThis.localStorage;
    }
  } catch {
    // Fall back to in-memory storage if localStorage is blocked.
  }
  return createMemoryStorage();
}

export class DeviceAgent {
  constructor({
    baseUrl = '',
    fetchFn = (...args) => globalThis.fetch(...args),
    storage = defaultStorage(),
    getBattery = typeof globalThis.navigator?.getBattery === 'function'
      ? () => globalThis.navigator.getBattery()
      : null,
    now = () => Date.now(),
    retryIntervalMs = 2000,
    storageKey = 'breaker-mapper-device',
    onStatusChange = () => {},
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this._fetch = fetchFn;
    this._storage = storage;
    this._getBattery = getBattery;
    this._now = now;
    this._retryIntervalMs = retryIntervalMs;
    this._storageKey = storageKey;
    this._onStatusChange = onStatusChange;

    this.deviceId = null;
    this.room = '';
    this.socket = '';
    this.mode = 'unknown'; // 'battery' | 'manual'
    this.charging = true;
    this.connectionState = 'idle'; // 'idle' | 'online' | 'offline'
    this.queue = [];

    this._flushing = false;
    this._retryTimer = null;
    this._battery = null;
    this._onBatteryChange = null;
    this._onWindowOnline = null;

    this._loadPersistedState();
  }

  _loadPersistedState() {
    try {
      const raw = this._storage.getItem(this._storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed.deviceId) this.deviceId = parsed.deviceId;
      if (parsed.room) this.room = parsed.room;
      if (parsed.socket) this.socket = parsed.socket;
      if (Array.isArray(parsed.queue)) this.queue = parsed.queue;
    } catch {
      // Ignore corrupt storage and start clean.
    }
  }

  _persistState() {
    try {
      this._storage.setItem(
        this._storageKey,
        JSON.stringify({
          deviceId: this.deviceId,
          room: this.room,
          socket: this.socket,
          queue: this.queue,
        })
      );
    } catch {
      // Best effort persistence.
    }
  }

  _emitStatus() {
    this._onStatusChange({
      deviceId: this.deviceId,
      room: this.room,
      socket: this.socket,
      mode: this.mode,
      charging: this.charging,
      connectionState: this.connectionState,
      queuedCount: this.queue.length,
    });
  }

  /** The browser's battery, or null if this browser or address does not expose it. */
  async _readBattery() {
    if (typeof this._getBattery !== 'function') return null;
    try {
      const battery = await this._getBattery();
      return typeof battery?.charging === 'boolean' ? battery : null;
    } catch {
      return null;
    }
  }

  async register({ room, socket }) {
    const cleanRoom = String(room || '').trim();
    const cleanSocket = String(socket || '').trim();
    if (!cleanRoom || !cleanSocket) {
      throw new Error('Room and socket name are required.');
    }

    const battery = await this._readBattery();
    if (battery) this.charging = battery.charging;
    const response = await this._fetch(`${this.baseUrl}/api/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: this.deviceId || undefined,
        room: cleanRoom,
        socket: cleanSocket,
        capabilities: { batteryApiSupported: battery !== null },
        charging: battery?.charging,
        clientSentAt: this._now(),
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Registration failed (${response.status}): ${errText}`);
    }

    const data = await response.json();
    this.deviceId = data.device.id;
    this.room = data.device.room;
    this.socket = data.device.socket;
    this.connectionState = 'online';
    this._persistState();
    this._emitStatus();

    // Flush any reports that were queued before re-registering.
    if (this.queue.length > 0) {
      await this.flush();
    }

    return data.device;
  }

  async startWatching() {
    this._startRetryLoop();

    const battery = await this._readBattery();
    if (battery) {
      this._battery = battery;
      this.mode = 'battery';
      this.charging = battery.charging;

      this._onBatteryChange = () => {
        const nextCharging = Boolean(battery.charging);
        if (nextCharging === this.charging) return;
        if (!nextCharging) {
          this.reportPowerLost('battery');
        } else {
          this.reportPowerRestored('battery');
        }
      };

      battery.addEventListener('chargingchange', this._onBatteryChange);
      this._emitStatus();
      return { mode: 'battery', charging: this.charging };
    }

    this.mode = 'manual';
    this._emitStatus();
    return { mode: 'manual', charging: this.charging };
  }

  reportPowerLost(source = 'manual') {
    this.charging = false;
    return this._enqueue('power_lost', source);
  }

  reportPowerRestored(source = 'manual') {
    this.charging = true;
    return this._enqueue('power_restored', source);
  }

  _enqueue(type, source) {
    if (!this.deviceId) {
      throw new Error('Device must be registered before reporting power events.');
    }

    const event = {
      id: makeEventId(),
      deviceId: this.deviceId,
      type,
      source,
      occurredAt: this._now(),
    };

    this.queue.push(event);
    this._persistState();
    this._emitStatus();

    // Attempt immediate delivery; if the router lost power, it stays queued.
    this.flush().catch(() => {});
    return event;
  }

  async flush() {
    if (this._flushing || this.queue.length === 0) {
      return { sent: 0, remaining: this.queue.length };
    }

    this._flushing = true;
    try {
      const batch = [...this.queue];
      const response = await this._fetch(`${this.baseUrl}/api/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: batch }),
      });

      if (!response.ok) {
        this.connectionState = 'offline';
        this._emitStatus();
        return { sent: 0, remaining: this.queue.length };
      }

      const data = await response.json();
      const accepted = new Set(Array.isArray(data.acceptedIds) ? data.acceptedIds : []);
      this.queue = this.queue.filter((ev) => !accepted.has(ev.id));
      this.connectionState = 'online';
      this._persistState();
      this._emitStatus();
      return { sent: accepted.size, remaining: this.queue.length };
    } catch {
      this.connectionState = 'offline';
      this._emitStatus();
      return { sent: 0, remaining: this.queue.length };
    } finally {
      this._flushing = false;
    }
  }

  _startRetryLoop() {
    if (this._retryTimer) return;
    if (this._retryIntervalMs > 0) {
      this._retryTimer = setInterval(() => {
        if (this.queue.length > 0) {
          this.flush().catch(() => {});
        }
      }, this._retryIntervalMs);
      if (typeof this._retryTimer.unref === 'function') {
        this._retryTimer.unref();
      }
    }

    if (typeof globalThis.window?.addEventListener === 'function') {
      this._onWindowOnline = () => {
        this.flush().catch(() => {});
      };
      globalThis.window.addEventListener('online', this._onWindowOnline);
    }
  }

  stop() {
    if (this._retryTimer) {
      clearInterval(this._retryTimer);
      this._retryTimer = null;
    }
    if (this._battery && this._onBatteryChange) {
      this._battery.removeEventListener('chargingchange', this._onBatteryChange);
      this._onBatteryChange = null;
    }
    if (this._onWindowOnline && typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('online', this._onWindowOnline);
      this._onWindowOnline = null;
    }
  }
}
