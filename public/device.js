import { DeviceAgent } from '/client/device-agent.js';

const els = {
  errorBox: document.getElementById('error-box'),
  registerSection: document.getElementById('register-section'),
  registerForm: document.getElementById('register-form'),
  roomInput: document.getElementById('room-input'),
  socketInput: document.getElementById('socket-input'),
  watchSection: document.getElementById('watch-section'),
  deviceLocation: document.getElementById('device-location'),
  powerPill: document.getElementById('power-pill'),
  modePill: document.getElementById('mode-pill'),
  connectionPill: document.getElementById('connection-pill'),
  modeDescription: document.getElementById('mode-description'),
  queueStatus: document.getElementById('queue-status'),
  manualControls: document.getElementById('manual-controls'),
  lostPowerBtn: document.getElementById('lost-power-btn'),
  restoredPowerBtn: document.getElementById('restored-power-btn'),
  fallbackManual: document.getElementById('fallback-manual'),
  fallbackLostBtn: document.getElementById('fallback-lost-btn'),
  fallbackRestoredBtn: document.getElementById('fallback-restored-btn'),
};

function showError(msg) {
  if (!msg) {
    els.errorBox.classList.add('hidden');
    els.errorBox.textContent = '';
    return;
  }
  els.errorBox.textContent = msg;
  els.errorBox.classList.remove('hidden');
}

function updateUi(status) {
  els.deviceLocation.textContent = `${status.room} — ${status.socket}`;

  els.powerPill.textContent = status.charging ? 'Charging' : 'Not charging';
  els.powerPill.className = `pill ${status.charging ? 'ok' : 'lost'}`;

  if (status.mode === 'battery') {
    els.modePill.textContent = 'Automatic battery watcher';
    els.modeDescription.textContent =
      'Watching battery charging status automatically. Leave this screen open while breakers are flipped.';
    els.manualControls.classList.add('hidden');
    els.fallbackManual.classList.remove('hidden');
  } else if (status.mode === 'manual') {
    els.modePill.textContent = 'Manual button';
    els.modeDescription.textContent = window.isSecureContext
      ? 'This browser does not expose battery charging status. Tap the button below the moment this device stops charging.'
      : 'Tap the button below the moment this device stops charging. In Chrome or Edge, open the https address shown on the main laptop instead and this device reports by itself.';
    els.manualControls.classList.remove('hidden');
    els.fallbackManual.classList.add('hidden');
    els.lostPowerBtn.classList.toggle('hidden', !status.charging);
    els.restoredPowerBtn.classList.toggle('hidden', status.charging);
  }

  if (status.connectionState === 'offline') {
    els.connectionPill.textContent = 'Offline (will retry)';
    els.connectionPill.className = 'pill warn';
  } else {
    els.connectionPill.textContent = 'Connected';
    els.connectionPill.className = 'pill ok';
  }

  if (status.queuedCount > 0) {
    els.queueStatus.textContent = `${status.queuedCount} report(s) saved on this device and waiting for Wi-Fi to return.`;
  } else {
    els.queueStatus.textContent = 'All reports sent.';
  }
}

const agent = new DeviceAgent({
  baseUrl: window.location.origin,
  onStatusChange: updateUi,
});

// A phone that locks its screen stops watching, so keep the screen on while joined.
async function keepScreenOn() {
  if (els.watchSection.classList.contains('hidden') || document.visibilityState !== 'visible') return;
  try {
    await navigator.wakeLock?.request('screen');
  } catch {
    // Not allowed right now, for example in battery saver mode.
  }
}
document.addEventListener('visibilitychange', keepScreenOn);

// Pre-fill saved room/socket if this device reloads mid-run.
if (agent.room) els.roomInput.value = agent.room;
if (agent.socket) els.socketInput.value = agent.socket;

els.registerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  try {
    await agent.register({
      room: els.roomInput.value,
      socket: els.socketInput.value,
    });
    await agent.startWatching();
    els.registerSection.classList.add('hidden');
    els.watchSection.classList.remove('hidden');
    await keepScreenOn();
  } catch (err) {
    showError(err.message);
  }
});

els.lostPowerBtn.addEventListener('click', () => agent.reportPowerLost('manual'));
els.restoredPowerBtn.addEventListener('click', () => agent.reportPowerRestored('manual'));
els.fallbackLostBtn.addEventListener('click', () => agent.reportPowerLost('manual'));
els.fallbackRestoredBtn.addEventListener('click', () => agent.reportPowerRestored('manual'));
