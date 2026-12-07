const state = { overview: null, hours: 24 };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function escapeHtml(value) { return String(value ?? '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' }[c])); }
function formatNumber(value, digits = 0) { return value == null || Number.isNaN(Number(value)) ? '—' : Number(value).toFixed(digits); }
function formatTime(value) { return value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'; }
function formatRelative(value) { if (!value) return '—'; const diff = Math.max(0, Date.now() - new Date(value).getTime()); const mins = Math.round(diff / 60000); return mins < 1 ? 'just now' : `${mins} min ago`; }
async function request(url, options) { const response = await fetch(url, options); const data = await response.json(); if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`); return data; }
function toast(message, bad = false) { const el = $('#toast'); el.textContent = message; el.style.background = bad ? '#ffd9d5' : '#dff7d0'; el.style.color = '#102018'; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 3600); }

function renderStatus(overview) {
  const connected = overview?.mqtt?.connected;
  const label = connected ? 'MQTT live' : overview?.mqtt?.configured ? 'MQTT reconnecting' : 'MQTT not configured';
  $('#connectionStatus').innerHTML = `<span class="status-dot ${connected ? '' : 'off'}"></span><span>${label}</span>`;
  $('#sidebarStatus').textContent = connected ? 'Live telemetry' : 'Preview mode';
  $('.pulse-dot').classList.toggle('off', !connected);
}
function renderMetrics(overview) {
  const latest = overview?.latest; const summary = overview?.summary || {};
  $('#metricTemp').textContent = latest ? `${formatNumber(latest.temperature, 1)}°` : '—';
  $('#metricHumidity').textContent = latest ? `${formatNumber(latest.humidity)}%` : '—';
  $('#metricCo2').textContent = latest ? formatNumber(latest.co2_ppm) : '—';
  $('#metricMode').textContent = latest?.ac_mode || '—';
  $('#metricTempMeta').textContent = latest ? `Updated ${formatRelative(latest.ts)}` : 'Waiting for telemetry';
  $('#metricHumidityMeta').textContent = latest ? `Average ${formatNumber(summary.avg_humidity, 1)}%` : 'Target 40–65%';
  $('#metricCo2Meta').textContent = latest ? `Peak ${formatNumber(summary.max_co2)} ppm` : 'Target below 1000 ppm';
  $('#metricModeMeta').textContent = overview?.latestPrediction ? `ML: ${overview.latestPrediction.predicted_mode || overview.latestPrediction.mode} · ${overview.latestPrediction.source}` : 'ML prediction: —';
  $('#tempBar').style.width = `${Math.min(100, Math.max(0, ((latest?.temperature || 0) - 15) / 25 * 100))}%`;
  $('#humidityBar').style.width = `${Math.min(100, Math.max(0, (latest?.humidity || 0)))}%`;
  $('#co2Bar').style.width = `${Math.min(100, Math.max(0, (latest?.co2_ppm || 0) / 20))}%`;
  $('#presenceValue').textContent = latest ? latest.presence ? 'Detected' : 'Room empty' : '—';
  $('#lightValue').textContent = latest ? `${formatNumber(latest.light_lux)} lux` : '—';
  $('#ventilationValue').textContent = latest ? latest.ventilation_on ? 'Running' : 'Off' : '—';
  $('#lastPacket').textContent = latest ? formatRelative(latest.ts) : '—';
  $('#demoNotice').style.display = overview?.latest ? 'none' : 'flex';
}
function renderAlerts(overview) {
  const alerts = overview?.alerts || [];
  $('#alertCount').textContent = alerts.length;
  $('#alertsList').innerHTML = alerts.length ? alerts.map((a) => `<div class="alert-row ${escapeHtml(a.severity)}"><i class="alert-icon"></i><div><strong>${escapeHtml(a.title)}</strong><p>${escapeHtml(a.detail)}</p></div></div>`).join('') : '<div class="empty-alert">All systems are within the current operating envelope.</div>';
}
function renderCommands(overview) {
  const commands = overview?.commands || [];
  $('#lastCommand').textContent = commands[0] ? `${commands[0].command} · ${commands[0].status}` : 'No commands yet';
  $('#commandHistory').innerHTML = commands.length ? commands.map((c) => `<div class="command-row"><strong>${escapeHtml(c.command)}</strong><span>${escapeHtml(c.status)}</span><small>${formatTime(c.created_at)}</small></div>`).join('') : '<div class="empty-state">No command history yet.</div>';
}
function drawChart(rows) {
  const canvas = $('#trendChart'); const empty = $('#chartEmpty'); const wrap = canvas.parentElement; const width = Math.max(300, wrap.clientWidth); const height = 260; const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio; canvas.height = height * ratio; canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d'); ctx.scale(ratio, ratio); ctx.clearRect(0, 0, width, height);
  const ordered = [...rows].reverse(); if (!ordered.length) { empty.style.display = 'grid'; return; } empty.style.display = 'none';
  const pad = { l: 32, r: 15, t: 17, b: 25 }; const innerW = width - pad.l - pad.r; const innerH = height - pad.t - pad.b;
  ctx.strokeStyle = 'rgba(173,205,220,.1)'; ctx.lineWidth = 1; ctx.font = '10px DM Mono'; ctx.fillStyle = '#5e7080';
  for (let i = 0; i < 4; i++) { const y = pad.t + innerH * i / 3; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(width - pad.r, y); ctx.stroke(); ctx.fillText(`${35 - i * 10}°`, 0, y + 3); }
  const points = (key, min, max) => ordered.map((row, index) => ({ x: pad.l + innerW * (ordered.length === 1 ? 0 : index / (ordered.length - 1)), y: pad.t + innerH * (1 - (Number(row[key] || 0) - min) / (max - min)) }));
  const line = (pts, color) => { ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); pts.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y)); ctx.stroke(); };
  line(points('temperature', 5, 35), '#f5a65b');
  line(points('co2_ppm', 0, 2000), '#69d5aa');
  $('#chartRange').textContent = `${formatTime(ordered[0].ts)} → ${formatTime(ordered.at(-1).ts)}`;
  $('#readingCount').textContent = `${ordered.length} readings`;
}
function renderHistory(rows) { $('#historyBody').innerHTML = rows?.length ? rows.slice(0, 100).map((row) => `<tr><td>${formatTime(row.ts)}</td><td>${formatNumber(row.temperature, 1)} °C</td><td>${formatNumber(row.humidity)}%</td><td>${formatNumber(row.co2_ppm)} ppm</td><td>${row.presence ? 'Detected' : 'Empty'}</td><td>${escapeHtml(row.ac_mode)}</td><td>${escapeHtml(row.source)}</td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">No readings in this window.</td></tr>'; }
function renderEvaluation(evaluation) {
  if (!evaluation?.available) { $('#modelBadge').textContent = 'Not trained'; $('#evaluationContent').innerHTML = '<div class="empty-state">Train the model to see accuracy, class-level metrics, confusion matrix, and feature importance.</div>'; return; }
  $('#modelBadge').textContent = `${evaluation.samples} samples`;
  const report = evaluation.classification_report || {};
  const rows = ['OFF', 'ECO', 'COOL', 'DRY'].filter((name) => report[name]).map((name) => `<tr><td>${name}</td><td>${formatNumber(report[name].precision, 2)}</td><td>${formatNumber(report[name].recall, 2)}</td><td>${formatNumber(report[name]['f1-score'], 2)}</td><td>${report[name].support || 0}</td></tr>`).join('');
  const matrix = (evaluation.confusion_matrix || []).map((row, i) => `<tr><th>${evaluation.labels[i]}</th>${row.map((value) => `<td>${value}</td>`).join('')}</tr>`).join('');
  const maxImportance = Math.max(...(evaluation.feature_importance || []).map((x) => x.importance), 0.01);
  const importance = (evaluation.feature_importance || []).slice(0, 6).map((item) => `<div class="importance-row"><span>${escapeHtml(item.feature)}</span><div class="importance-bar"><i style="width:${item.importance / maxImportance * 100}%"></i></div><span>${(item.importance * 100).toFixed(1)}%</span></div>`).join('');
  $('#evaluationContent').innerHTML = `<div class="eval-top"><strong class="eval-accuracy">${(evaluation.accuracy * 100).toFixed(1)}%</strong><small>hold-out accuracy<br>${evaluation.test_samples} test rows</small></div><table class="metrics-table"><thead><tr><th>Mode</th><th>Precision</th><th>Recall</th><th>F1</th><th>Support</th></tr></thead><tbody>${rows}</tbody></table><div class="matrix-wrap"><p class="eyebrow">Confusion matrix · actual × predicted</p><table class="matrix-table"><thead><tr><th></th>${evaluation.labels.map((label) => `<th>${label}</th>`).join('')}</tr></thead><tbody>${matrix}</tbody></table></div><div class="importance"><p class="eyebrow">Feature importance</p>${importance}</div>`;
}
function render(overview) { state.overview = overview; renderStatus(overview); renderMetrics(overview); renderAlerts(overview); renderCommands(overview); drawChart(overview.telemetry || []); renderHistory(overview.telemetry || []); }
async function refresh() { try { render(await request(`/api/overview?hours=${state.hours}`)); } catch (error) { toast(error.message, true); } }

function setupNavigation() { $$('.nav-item').forEach((button) => button.addEventListener('click', () => { $$('.nav-item').forEach((item) => item.classList.remove('active')); button.classList.add('active'); $$('.view').forEach((view) => view.classList.remove('active')); $(`#view-${button.dataset.view}`).classList.add('active'); $('#pageTitle').textContent = { dashboard: 'Room overview', model: 'Model lab', history: 'Telemetry history' }[button.dataset.view]; if (button.dataset.view === 'model') request('/api/ml/evaluation').then(renderEvaluation).catch(() => {}); })); }
function setupActions() {
  $('#refreshBtn').addEventListener('click', refresh);
  $('#seedBtn').addEventListener('click', async () => { $('#seedBtn').disabled = true; try { await request('/api/demo/seed', { method: 'POST' }); toast('Demo telemetry inserted.'); await refresh(); } catch (error) { toast(error.message, true); } finally { $('#seedBtn').disabled = false; } });
  $$('.control-button').forEach((button) => button.addEventListener('click', async () => { const command = button.dataset.command; if (!window.confirm(`Send ${command} to the AC?`)) return; try { await request('/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command }) }); toast(`${command} command published.`); await refresh(); } catch (error) { toast(error.message, true); } }));
  $('#predictionForm').addEventListener('submit', async (event) => { event.preventDefault(); const input = Object.fromEntries(new FormData(event.currentTarget)); ['temperature', 'humidity', 'light_lux', 'co2_ppm', 'idle_min', 'hour'].forEach((key) => { input[key] = Number(input[key]); }); input.presence = Number(input.presence); try { const result = await request('/api/ml/predict', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }); const p = result.prediction; $('#predictionResult').innerHTML = `<div class="result-main"><strong class="result-mode">${escapeHtml(p.predicted_mode)}</strong><div class="result-meta">Source: <b>${escapeHtml(p.source)}</b><br>Confidence: <b>${p.confidence == null ? 'n/a' : `${(p.confidence * 100).toFixed(1)}%`}</b></div></div><span class="compare-pill">Firmware fallback: ${escapeHtml(p.firmware_mode)}${p.predicted_mode === p.firmware_mode ? ' · agrees' : ' · differs'}</span>`; } catch (error) { toast(error.message, true); } });
  $('#trainBtn').addEventListener('click', async () => { $('#trainBtn').disabled = true; $('#trainBtn').textContent = 'Training…'; try { const result = await request('/api/ml/train', { method: 'POST' }); renderEvaluation({ available: true, ...result }); toast(`Model trained at ${(result.accuracy * 100).toFixed(1)}% accuracy.`); } catch (error) { toast(error.message, true); } finally { $('#trainBtn').disabled = false; $('#trainBtn').textContent = 'Train / refresh model'; } });
  $$('.range-button').forEach((button) => button.addEventListener('click', async () => { $$('.range-button').forEach((item) => item.classList.remove('active')); button.classList.add('active'); state.hours = Number(button.dataset.hours); await refresh(); }));
}
function setupLiveEvents() { const events = new EventSource('/api/events'); events.onmessage = (event) => { const message = JSON.parse(event.data); if (message.type === 'telemetry') refresh(); if (message.type === 'mqtt') refresh(); }; events.onerror = () => {}; }
window.addEventListener('resize', () => { if (state.overview) drawChart(state.overview.telemetry || []); });
setupNavigation(); setupActions(); setupLiveEvents(); refresh(); setInterval(refresh, 30000);
