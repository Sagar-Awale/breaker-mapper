import crypto from 'node:crypto';

export const SAFETY_NOTE =
  'Only use the switches on the panel. Never open the panel or touch any wiring. Check first that nobody relies on powered medical equipment.';

const WINDOW_TOLERANCE_MS = 2000;

/**
 * Core guided-run state machine and breaker-to-socket map builder.
 *
 * Extension points:
 * - Persistence: pass initial state or subscribe to state changes to save runs to disk.
 * - Attribution: override or extend `_resolveBreakerForEvent` for custom matching rules.
 */
export class MappingSession {
  constructor({ now = () => Date.now() } = {}) {
    this._now = now;
    this.reset();
  }

  reset() {
    this.phase = 'setup'; // 'setup' | 'breaker_off' | 'breaker_on' | 'finished'
    this.safetyAcknowledged = false;
    this.createdAt = this._now();
    this.finishedAt = null;
    this.devices = new Map(); // deviceId -> device record
    this.breakers = []; // ordered list of breaker step records
    this.activeBreakerIndex = -1;
    this.seenEventIds = new Set();
  }

  acknowledgeSafety() {
    this.safetyAcknowledged = true;
    return this.getState();
  }

  registerDevice({ id, room, socket, capabilities = {}, charging, clientSentAt } = {}) {
    const cleanRoom = String(room || '').trim();
    const cleanSocket = String(socket || '').trim();
    if (!cleanRoom || !cleanSocket) {
      throw new Error('Room and socket name are required.');
    }

    const serverNow = this._now();
    const deviceId = id ? String(id).trim() : crypto.randomUUID();
    const clockOffsetMs =
      typeof clientSentAt === 'number' && Number.isFinite(clientSentAt)
        ? serverNow - clientSentAt
        : 0;

    const existing = this.devices.get(deviceId);
    const device = {
      id: deviceId,
      room: cleanRoom,
      socket: cleanSocket,
      batteryApiSupported: Boolean(capabilities.batteryApiSupported),
      charging: typeof charging === 'boolean' ? charging : existing ? existing.charging : true,
      clockOffsetMs,
      registeredAt: existing ? existing.registeredAt : serverNow,
      lastSeenAt: serverNow,
    };

    this.devices.set(deviceId, device);
    return device;
  }

  startRun({ breakerLabel } = {}) {
    if (!this.safetyAcknowledged) {
      throw new Error('Safety note must be acknowledged before starting a run.');
    }
    if (this.phase !== 'setup') {
      throw new Error(`Cannot start run from phase "${this.phase}".`);
    }
    return this._openNextBreaker(breakerLabel);
  }

  markBreakerOn() {
    if (this.phase !== 'breaker_off') {
      throw new Error('No breaker is currently switched off.');
    }
    const breaker = this.getActiveBreaker();
    breaker.onAt = this._now();
    this.phase = 'breaker_on';
    return this.getState();
  }

  nextBreaker({ breakerLabel } = {}) {
    if (this.phase !== 'breaker_on' && this.phase !== 'breaker_off') {
      throw new Error(`Cannot advance breaker from phase "${this.phase}".`);
    }
    const current = this.getActiveBreaker();
    const now = this._now();
    if (current.onAt === null) {
      current.onAt = now;
    }
    current.closedAt = now;
    return this._openNextBreaker(breakerLabel);
  }

  finishRun() {
    if (this.phase !== 'breaker_on' && this.phase !== 'breaker_off') {
      throw new Error(`Cannot finish run from phase "${this.phase}".`);
    }
    const current = this.getActiveBreaker();
    const now = this._now();
    if (current.onAt === null) {
      current.onAt = now;
    }
    current.closedAt = now;
    this.phase = 'finished';
    this.finishedAt = now;
    return this.getState();
  }

  getActiveBreaker() {
    if (this.activeBreakerIndex < 0 || this.activeBreakerIndex >= this.breakers.length) {
      return null;
    }
    return this.breakers[this.activeBreakerIndex];
  }

  ingestReports(events = []) {
    if (!Array.isArray(events)) {
      throw new Error('Reports payload must be an array.');
    }

    const acceptedIds = [];
    const results = [];
    const serverNow = this._now();

    for (const raw of events) {
      if (!raw || typeof raw !== 'object') continue;
      const eventId = raw.id ? String(raw.id) : crypto.randomUUID();
      const deviceId = String(raw.deviceId || '');
      const type = raw.type;

      if (!deviceId || !this.devices.has(deviceId)) {
        results.push({ id: eventId, status: 'unknown_device' });
        continue;
      }

      if (type !== 'power_lost' && type !== 'power_restored') {
        results.push({ id: eventId, status: 'invalid_type' });
        continue;
      }

      const device = this.devices.get(deviceId);
      device.lastSeenAt = serverNow;

      if (this.seenEventIds.has(eventId)) {
        acceptedIds.push(eventId);
        results.push({ id: eventId, status: 'duplicate' });
        continue;
      }

      this.seenEventIds.add(eventId);
      acceptedIds.push(eventId);

      const occurredAt =
        typeof raw.occurredAt === 'number' && Number.isFinite(raw.occurredAt)
          ? raw.occurredAt
          : serverNow;
      const adjustedAt = occurredAt + device.clockOffsetMs;

      device.charging = type === 'power_restored';

      let breakerId = null;
      if (type === 'power_lost') {
        const breaker = this._resolveBreakerForEvent(adjustedAt);
        if (breaker) {
          breakerId = breaker.id;
          if (!breaker.deviceIds.includes(deviceId)) {
            breaker.deviceIds.push(deviceId);
          }
        }
      }

      results.push({ id: eventId, status: 'accepted', breakerId });
    }

    return { acceptedIds, results };
  }

  _openNextBreaker(customLabel) {
    const number = this.breakers.length + 1;
    const label = String(customLabel || '').trim() || `Breaker ${number}`;
    const breaker = {
      id: `breaker-${number}`,
      number,
      label,
      offAt: this._now(),
      onAt: null,
      closedAt: null,
      deviceIds: [],
    };
    this.breakers.push(breaker);
    this.activeBreakerIndex = this.breakers.length - 1;
    this.phase = 'breaker_off';
    return this.getState();
  }

  /**
   * Matches a power_lost timestamp (adjusted to server clock) to the breaker
   * whose off-window contains it. This ensures delayed reports queued while
   * the Wi-Fi router was offline are still attributed to the right breaker.
   */
  _resolveBreakerForEvent(adjustedAt) {
    const newestFirst = [...this.breakers].reverse();
    const offWithin = (slackMs) => (b) =>
      adjustedAt >= b.offAt - slackMs &&
      adjustedAt <= (b.onAt ?? Number.POSITIVE_INFINITY) + slackMs;
    const runEnd = this.finishedAt ?? Number.POSITIVE_INFINITY;

    return (
      // 1. The breaker that was off at that moment.
      newestFirst.find(offWithin(0)) ??
      // 2. The same, allowing for clocks that differ a little.
      newestFirst.find(offWithin(WINDOW_TOLERANCE_MS)) ??
      // 3. A button tapped late, after the power was back: the last breaker before the tap.
      newestFirst.find((b) => adjustedAt >= b.offAt && adjustedAt <= runEnd) ??
      null
    );
  }

  getMap() {
    const mappedDeviceIds = new Set();
    const breakers = this.breakers.map((b) => {
      const sockets = b.deviceIds
        .map((id) => this.devices.get(id))
        .filter(Boolean)
        .map((d) => {
          mappedDeviceIds.add(d.id);
          return {
            deviceId: d.id,
            room: d.room,
            socket: d.socket,
          };
        });

      return {
        id: b.id,
        number: b.number,
        label: b.label,
        sockets,
      };
    });

    const unmappedDevices = [...this.devices.values()]
      .filter((d) => !mappedDeviceIds.has(d.id))
      .map((d) => ({
        deviceId: d.id,
        room: d.room,
        socket: d.socket,
      }));

    return {
      generatedAt: this.finishedAt ?? this._now(),
      phase: this.phase,
      breakers,
      unmappedDevices,
    };
  }

  getState() {
    return {
      phase: this.phase,
      safetyNote: SAFETY_NOTE,
      safetyAcknowledged: this.safetyAcknowledged,
      activeBreaker: this.getActiveBreaker(),
      devices: [...this.devices.values()],
      breakers: this.breakers.map((b) => ({
        ...b,
        sockets: b.deviceIds
          .map((id) => this.devices.get(id))
          .filter(Boolean)
          .map((d) => ({ deviceId: d.id, room: d.room, socket: d.socket })),
      })),
      map: this.getMap(),
    };
  }
}
