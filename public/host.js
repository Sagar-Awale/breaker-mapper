const els = {
  errorBanner: document.getElementById('error-banner'),
  setupView: document.getElementById('setup-view'),
  activeRunView: document.getElementById('active-run-view'),
  finishedView: document.getElementById('finished-view'),
  lanUrls: document.getElementById('lan-urls'),
  manualUrls: document.getElementById('manual-urls'),
  deviceCount: document.getElementById('device-count'),
  deviceList: document.getElementById('device-list'),
  safetyNoteText: document.getElementById('safety-note-text'),
  safetyCheckbox: document.getElementById('safety-checkbox'),
  firstBreakerLabel: document.getElementById('first-breaker-label'),
  startRunBtn: document.getElementById('start-run-btn'),
  stepHeading: document.getElementById('step-heading'),
  stepInstruction: document.getElementById('step-instruction'),
  activeBreakerReports: document.getElementById('active-breaker-reports'),
  controlsBreakerOff: document.getElementById('controls-breaker-off'),
  controlsBreakerOn: document.getElementById('controls-breaker-on'),
  markOnBtn: document.getElementById('mark-on-btn'),
  nextBreakerLabel: document.getElementById('next-breaker-label'),
  nextBreakerBtn: document.getElementById('next-breaker-btn'),
  finishRunBtn: document.getElementById('finish-run-btn'),
  liveMapContainer: document.getElementById('live-map-container'),
  finalMapContainer: document.getElementById('final-map-container'),
  resetRunBtn: document.getElementById('reset-run-btn'),
};

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showError(message) {
  if (!message) {
    els.errorBanner.classList.add('hidden');
    els.errorBanner.textContent = '';
    return;
  }
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove('hidden');
}

async function postJson(path, body = {}) {
  showError('');
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function renderMapTable(map) {
  if (!map.breakers.length) {
    return '<p class="muted">No breakers recorded yet.</p>';
  }

  const rows = map.breakers
    .map((b) => {
      const sockets =
        b.sockets.length === 0
          ? '<span class="muted">No devices reported</span>'
          : `<ul class="socket-list">${b.sockets
              .map((s) => `<li><strong>${escapeHtml(s.room)}</strong> &mdash; ${escapeHtml(s.socket)}</li>`)
              .join('')}</ul>`;
      return `<tr><td class="breaker-col"><strong>${escapeHtml(b.label)}</strong></td><td>${sockets}</td></tr>`;
    })
    .join('');

  const unmapped =
    map.unmappedDevices.length > 0
      ? `<div class="unmapped-section">
          <h3>Devices that did not lose power</h3>
          <ul class="socket-list">
            ${map.unmappedDevices
              .map((d) => `<li><strong>${escapeHtml(d.room)}</strong> &mdash; ${escapeHtml(d.socket)}</li>`)
              .join('')}
          </ul>
        </div>`
      : '';

  return `<table class="map-table">
    <thead><tr><th>Breaker</th><th>Sockets powered</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>${unmapped}`;
}

function renderUrls(container, urls) {
  container.innerHTML = (urls.length > 0 ? urls : [`${window.location.origin}/device`])
    .map((u) => `<div class="url-box">${escapeHtml(u)}</div>`)
    .join('');
}

function renderState(state) {
  els.safetyNoteText.textContent = state.safetyNote;
  els.safetyCheckbox.checked = Boolean(state.safetyAcknowledged);
  els.startRunBtn.disabled = !state.safetyAcknowledged;

  // Only the polled state carries the addresses.
  if (state.lanDeviceUrls) {
    renderUrls(els.lanUrls, state.lanDeviceUrls);
    renderUrls(els.manualUrls, state.lanManualUrls);
  }

  els.deviceCount.textContent = String(state.devices.length);
  if (state.devices.length === 0) {
    els.deviceList.innerHTML = '<li class="muted">No devices joined yet.</li>';
  } else {
    els.deviceList.innerHTML = state.devices
      .map((d) => {
        const modeLabel = d.batteryApiSupported ? 'Auto battery' : 'Manual button';
        const powerClass = d.charging ? 'ok' : 'lost';
        const powerLabel = d.charging ? 'Charging' : 'Not charging';
        return `<li>
          <div><strong>${escapeHtml(d.room)}</strong> &mdash; ${escapeHtml(d.socket)}</div>
          <div>
            <span class="pill">${modeLabel}</span>
            <span class="pill ${powerClass}">${powerLabel}</span>
          </div>
        </li>`;
      })
      .join('');
  }

  els.setupView.classList.toggle('hidden', state.phase !== 'setup');
  els.activeRunView.classList.toggle(
    'hidden',
    state.phase !== 'breaker_off' && state.phase !== 'breaker_on'
  );
  els.finishedView.classList.toggle('hidden', state.phase !== 'finished');

  if (state.phase === 'breaker_off' || state.phase === 'breaker_on') {
    const active = state.breakers[state.breakers.length - 1];
    els.stepHeading.textContent = active.label;
    if (state.phase === 'breaker_off') {
      els.stepInstruction.textContent = `Turn OFF ${active.label} on the panel, wait a few seconds for devices to report, then turn it back ON.`;
    } else {
      els.stepInstruction.textContent = `${active.label} is back ON. Check that any reconnecting devices have reported, then move to the next breaker or finish.`;
    }

    els.controlsBreakerOff.classList.toggle('hidden', state.phase !== 'breaker_off');
    els.controlsBreakerOn.classList.toggle('hidden', state.phase !== 'breaker_on');
    els.nextBreakerLabel.placeholder = `Breaker ${state.breakers.length + 1}`;

    if (active.sockets.length === 0) {
      els.activeBreakerReports.innerHTML =
        '<li class="muted">No devices have reported losing power on this breaker yet.</li>';
    } else {
      els.activeBreakerReports.innerHTML = active.sockets
        .map(
          (s) =>
            `<li><strong>${escapeHtml(s.room)} &mdash; ${escapeHtml(s.socket)}</strong><span class="pill lost">Power lost</span></li>`
        )
        .join('');
    }

    els.liveMapContainer.innerHTML = renderMapTable(state.map);
  }

  if (state.phase === 'finished') {
    els.finalMapContainer.innerHTML = renderMapTable(state.map);
  }
}

async function refresh() {
  try {
    const res = await fetch('/api/state');
    if (!res.ok) return;
    const state = await res.json();
    renderState(state);
  } catch {
    // Keep last rendered state if a poll hiccups.
  }
}

els.safetyCheckbox.addEventListener('change', async () => {
  if (!els.safetyCheckbox.checked) {
    els.startRunBtn.disabled = true;
    return;
  }
  try {
    const state = await postJson('/api/run/acknowledge-safety');
    renderState(state);
  } catch (err) {
    showError(err.message);
  }
});

els.startRunBtn.addEventListener('click', async () => {
  try {
    const state = await postJson('/api/run/start', {
      breakerLabel: els.firstBreakerLabel.value,
    });
    els.firstBreakerLabel.value = '';
    renderState(state);
  } catch (err) {
    showError(err.message);
  }
});

els.markOnBtn.addEventListener('click', async () => {
  try {
    const state = await postJson('/api/run/breaker-on');
    renderState(state);
  } catch (err) {
    showError(err.message);
  }
});

els.nextBreakerBtn.addEventListener('click', async () => {
  try {
    const state = await postJson('/api/run/next-breaker', {
      breakerLabel: els.nextBreakerLabel.value,
    });
    els.nextBreakerLabel.value = '';
    renderState(state);
  } catch (err) {
    showError(err.message);
  }
});

els.finishRunBtn.addEventListener('click', async () => {
  try {
    const state = await postJson('/api/run/finish');
    renderState(state);
  } catch (err) {
    showError(err.message);
  }
});

els.resetRunBtn.addEventListener('click', async () => {
  try {
    const state = await postJson('/api/run/reset');
    renderState(state);
  } catch (err) {
    showError(err.message);
  }
});

refresh();
setInterval(refresh, 1500);
