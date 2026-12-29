function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Renders a clean, high-contrast printable HTML page meant to be printed
 * and kept next to the fuse box.
 */
export function renderPrintableMapHtml(map) {
  const dateLabel = new Date(map.generatedAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

  const rowsHtml =
    map.breakers.length === 0
      ? `<tr><td colspan="2" class="muted">No breakers tested yet.</td></tr>`
      : map.breakers
          .map((b) => {
            const socketsHtml =
              b.sockets.length === 0
                ? `<span class="muted">No devices reported</span>`
                : `<ul class="socket-list">${b.sockets
                    .map(
                      (s) =>
                        `<li><strong>${escapeHtml(s.room)}</strong> &mdash; ${escapeHtml(s.socket)}</li>`
                    )
                    .join('')}</ul>`;
            return `<tr>
              <td class="breaker-col"><strong>${escapeHtml(b.label)}</strong></td>
              <td>${socketsHtml}</td>
            </tr>`;
          })
          .join('\n');

  const unmappedHtml =
    map.unmappedDevices.length > 0
      ? `<section class="unmapped-section">
          <h2>Devices that did not lose power</h2>
          <ul class="socket-list">
            ${map.unmappedDevices
              .map(
                (d) =>
                  `<li><strong>${escapeHtml(d.room)}</strong> &mdash; ${escapeHtml(d.socket)}</li>`
              )
              .join('')}
          </ul>
        </section>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Fuse Box Breaker Map</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body class="print-page">
  <main class="container">
    <header class="map-header">
      <div>
        <h1>Fuse Box Breaker Map</h1>
        <p class="muted">Generated ${escapeHtml(dateLabel)}</p>
      </div>
      <div class="no-print actions">
        <button type="button" class="btn primary" onclick="window.print()">Print map</button>
        <a class="btn" href="/">Back to dashboard</a>
      </div>
    </header>

    <table class="map-table">
      <thead>
        <tr>
          <th>Breaker</th>
          <th>Sockets powered</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    ${unmappedHtml}
  </main>
</body>
</html>`;
}
