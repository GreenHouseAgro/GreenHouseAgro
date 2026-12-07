const express = require('express');
const mqtt = require('mqtt');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const db = require('./db');

const execFileAsync = promisify(execFile);
const app = express();
const PORT = Number(process.env.PORT || 3000);
const TOPIC_TELEMETRY = process.env.MQTT_TELEMETRY_TOPIC || 'smartac/telemetry';
const TOPIC_COMMAND = process.env.MQTT_COMMAND_TOPIC || 'smartac/command';
const mlScript = path.join(__dirname, 'ml', 'ml_service.py');
const trainScript = path.join(__dirname, 'ml', 'train_model.py');
const simulatorScript = path.join(__dirname, 'ml', 'data_simulator.py');
const dataPath = path.join(__dirname, 'ml', 'data', 'mesures.csv');
const evaluationPath = path.join(__dirname, 'ml', 'data', 'evaluation.json');
const clients = new Set();
let mqttClient = null;
let mqttState = { configured: false, connected: false, lastError: null, url: null };
let lastPresenceAt = null;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function number(value, fallback = null) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function firmwareDecision(T, H, idleMin) {
  if (number(idleMin, 999) >= 60) return 'OFF';
  if (number(T, -999) >= 28) return 'COOL';
  if (number(T, -999) >= 24 && number(H, -999) >= 70) return 'DRY';
  if (number(T, -999) >= 25) return 'ECO';
  return 'OFF';
}

function normalizeTelemetry(msg, source = 'api') {
  const now = msg.timestamp || msg.ts || new Date().toISOString();
  const T = number(msg.temperature ?? msg.T);
  const H = number(msg.humidity ?? msg.H);
  const lux = number(msg.light_lux ?? msg.lux);
  const co2 = number(msg.co2_ppm ?? msg.co2);
  const presence = Boolean(msg.presence);
  if (presence) lastPresenceAt = new Date(now).getTime();
  const derivedIdle = presence ? 0 : lastPresenceAt ? Math.max(0, (new Date(now).getTime() - lastPresenceAt) / 60000) : 999;
  const idle_min = number(msg.idle_min, Math.round(derivedIdle));
  const ac_mode = String(msg.ac_mode || msg.mode || 'UNKNOWN').toUpperCase();
  const ventilation_on = Boolean(msg.ventilation_on ?? msg.ventilation);
  const alert_active = Boolean(msg.alert_active ?? msg.alert);
  return {
    ts: new Date(now).toISOString(), temperature: T, humidity: H, light_lux: lux, co2_ppm: co2,
    presence, idle_min, ac_mode, manual_control: Boolean(msg.manual_control), ventilation_on,
    alert_active, source, raw: msg
  };
}

function hasValidSensors(row) {
  return row.temperature != null && row.humidity != null && row.light_lux != null && row.co2_ppm != null &&
    row.temperature > -40 && row.temperature < 125 && row.humidity >= 0 && row.humidity <= 100 &&
    row.light_lux >= 0 && row.co2_ppm >= 0;
}

function runPython(command, payload) {
  return new Promise((resolve) => {
    const child = spawn(process.env.PYTHON || 'python3', [mlScript, command], { cwd: __dirname });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), 12000);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); resolve({ error: error.message }); });
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(stdout.trim())); }
      catch { resolve({ error: stderr || 'ML service returned invalid JSON' }); }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function predictRow(row) {
  const firmware_mode = firmwareDecision(row.temperature, row.humidity, row.idle_min);
  if (!hasValidSensors(row)) return { predicted_mode: firmware_mode, source: 'fallback-invalid-sensors', confidence: null, firmware_mode };
  const result = await runPython('predict', {
    T: row.temperature, H: row.humidity, lux: row.light_lux, co2: row.co2_ppm,
    presence: row.presence ? 1 : 0, idle_min: row.idle_min, hour: new Date(row.ts).getHours()
  });
  if (result.error) return { predicted_mode: firmware_mode, source: 'fallback', confidence: null, firmware_mode, error: result.error };
  return { predicted_mode: result.mode || firmware_mode, source: result.source || 'ml', confidence: result.confidence ?? null, firmware_mode };
}

async function ingestTelemetry(msg, source = 'api') {
  const row = normalizeTelemetry(msg, source);
  const telemetryId = await db.insertTelemetry(row);
  const prediction = await predictRow(row);
  await db.insertPrediction({
    created_at: row.ts, telemetry_id: telemetryId,
    features: { T: row.temperature, H: row.humidity, lux: row.light_lux, co2: row.co2_ppm, presence: row.presence ? 1 : 0, idle_min: row.idle_min, hour: new Date(row.ts).getHours() },
    predicted_mode: prediction.predicted_mode, source: prediction.source,
    firmware_mode: prediction.firmware_mode, confidence: prediction.confidence
  });
  const output = { ...row, id: telemetryId, prediction };
  broadcast({ type: 'telemetry', data: output });
  return output;
}

function broadcast(event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const response of clients) response.write(payload);
}

function mqttUrl() {
  if (process.env.MQTT_URL) return process.env.MQTT_URL;
  if (process.env.MQTT_HOST) return `mqtt://${process.env.MQTT_HOST}:${process.env.MQTT_PORT || 1883}`;
  return null;
}

function connectMqtt() {
  const url = mqttUrl();
  if (!url) return;
  mqttState = { configured: true, connected: false, lastError: null, url: url.replace(/:\/\/.*@/, '://***@') };
  mqttClient = mqtt.connect(url, {
    username: process.env.MQTT_USER || undefined,
    password: process.env.MQTT_PASSWORD || undefined,
    reconnectPeriod: 5000,
    connectTimeout: 8000
  });
  mqttClient.on('connect', () => {
    mqttState.connected = true;
    mqttClient.subscribe(TOPIC_TELEMETRY);
    broadcast({ type: 'mqtt', data: mqttState });
    console.log(`[mqtt] connected; subscribed to ${TOPIC_TELEMETRY}`);
  });
  mqttClient.on('reconnect', () => { mqttState.connected = false; });
  mqttClient.on('close', () => { mqttState.connected = false; });
  mqttClient.on('error', (error) => { mqttState.lastError = error.message; mqttState.connected = false; });
  mqttClient.on('message', async (topic, buffer) => {
    if (topic !== TOPIC_TELEMETRY) return;
    try { await ingestTelemetry(JSON.parse(buffer.toString()), 'mqtt'); }
    catch (error) { console.error('[mqtt] telemetry ingestion failed:', error.message); }
  });
}

function commandAllowed(command) {
  return ['AUTO', 'OFF', 'ECO', 'COOL', 'DRY'].includes(String(command).toUpperCase());
}

app.get('/api/health', async (_req, res) => {
  const latest = await db.latestTelemetry();
  res.json({ ok: true, service: 'greenhouse-agro', database: db.status(), mqtt: mqttState, latest_ts: latest?.ts || null, now: new Date().toISOString() });
});

app.get('/api/overview', async (req, res) => {
  const hours = Math.max(1, Math.min(Number(req.query.hours || 24), 24 * 30));
  const [latest, telemetry, summary, latestPrediction, model, commands] = await Promise.all([
    db.latestTelemetry(), db.listTelemetry(hours, 500), db.summary(hours), db.latestPrediction(), db.latestModelRun(), db.listCommands(8)
  ]);
  const alerts = [];
  if (!mqttState.connected) alerts.push({ severity: 'warning', title: 'MQTT offline', detail: mqttState.configured ? 'Broker configured but not connected.' : 'Set MQTT_HOST or MQTT_URL to receive ESP32 data.' });
  if (latest) {
    if (latest.co2_ppm >= 1500) alerts.push({ severity: 'critical', title: 'CO₂ critical', detail: `${Math.round(latest.co2_ppm)} ppm — ventilation should be active.` });
    else if (latest.co2_ppm >= 1000) alerts.push({ severity: 'warning', title: 'CO₂ elevated', detail: `${Math.round(latest.co2_ppm)} ppm — check ventilation.` });
    if (latest.humidity >= 70) alerts.push({ severity: 'warning', title: 'Humidity high', detail: `${Math.round(latest.humidity)}% relative humidity.` });
    if (Date.now() - new Date(latest.ts).getTime() > 120000) alerts.push({ severity: 'warning', title: 'Telemetry stale', detail: 'No fresh sensor packet in the last two minutes.' });
    if (!hasValidSensors(latest)) alerts.push({ severity: 'critical', title: 'Invalid sensor packet', detail: 'One or more sensor values are unavailable.' });
  } else alerts.push({ severity: 'info', title: 'Waiting for telemetry', detail: 'Publish a packet or use the demo data action to populate the control center.' });
  res.json({ latest, telemetry, summary, latestPrediction, model, commands, alerts, database: db.status(), mqtt: mqttState });
});

app.get('/api/telemetry', async (req, res) => {
  const hours = Math.max(1, Math.min(Number(req.query.hours || 24), 24 * 30));
  res.json({ hours, rows: await db.listTelemetry(hours, Number(req.query.limit || 500)) });
});

app.post('/api/telemetry', async (req, res) => {
  try { res.status(201).json(await ingestTelemetry(req.body, 'api')); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

app.get('/api/commands', async (_req, res) => res.json({ rows: await db.listCommands(50) }));

app.post('/api/commands', async (req, res) => {
  const command = String(req.body.command || '').toUpperCase();
  if (!commandAllowed(command)) return res.status(400).json({ error: 'Command must be AUTO, OFF, ECO, COOL, or DRY.' });
  const base = { created_at: new Date().toISOString(), command, source: 'dashboard', mqtt_topic: TOPIC_COMMAND };
  if (!mqttClient || !mqttState.connected) {
    const id = await db.insertCommand({ ...base, status: 'not_sent', note: 'MQTT is offline; no command was published.' });
    return res.status(503).json({ error: 'MQTT is offline. The command was recorded but not sent.', command: { ...base, id, status: 'not_sent' } });
  }
  mqttClient.publish(TOPIC_COMMAND, command, { qos: 1 }, async (error) => {
    if (error) console.error('[mqtt] command publish failed:', error.message);
  });
  const id = await db.insertCommand({ ...base, status: 'published', note: 'Published with QoS 1.' });
  broadcast({ type: 'command', data: { ...base, id, status: 'published' } });
  res.status(201).json({ ...base, id, status: 'published' });
});

app.post('/api/ml/predict', async (req, res) => {
  const input = normalizeTelemetry({ ...req.body, timestamp: new Date().toISOString() }, 'ml-test');
  const prediction = await predictRow(input);
  res.json({ input, prediction });
});

app.get('/api/ml/evaluation', (_req, res) => {
  if (!fs.existsSync(evaluationPath)) return res.json({ available: false });
  res.json({ available: true, ...JSON.parse(fs.readFileSync(evaluationPath, 'utf8')) });
});

app.post('/api/ml/train', async (_req, res) => {
  try {
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    if (!fs.existsSync(dataPath)) await execFileAsync(process.env.PYTHON || 'python3', [simulatorScript, '-n', '5000', '-o', dataPath], { cwd: __dirname, timeout: 120000 });
    const resultPath = evaluationPath;
    await execFileAsync(process.env.PYTHON || 'python3', [trainScript, '--data', dataPath, '--model', path.join(__dirname, 'ml', 'clim_model.joblib'), '--result', resultPath], { cwd: __dirname, timeout: 120000 });
    const evaluation = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    await db.insertModelRun({ created_at: new Date().toISOString(), samples: evaluation.samples, accuracy: evaluation.accuracy, report: evaluation });
    res.json({ ok: true, ...evaluation });
  } catch (error) {
    res.status(500).json({ error: error.stderr || error.message || 'Training failed' });
  }
});

app.post('/api/demo/seed', async (_req, res) => {
  try {
    const start = Date.now() - 24 * 3600000;
    let latest;
    for (let i = 0; i < 96; i += 1) {
      const hour = (i / 4 + 24) % 24;
      const wave = Math.max(0, Math.sin((hour - 6) / 12 * Math.PI));
      const T = 23 + 6 * wave + (i % 19 === 0 ? 3 : 0);
      const H = 52 + (i % 13 === 0 ? 24 : 5 * Math.cos(i / 8));
      latest = await ingestTelemetry({ timestamp: new Date(start + i * 15 * 60000).toISOString(), temperature: T, humidity: H, light_lux: Math.round(1200 + 65000 * wave), co2_ppm: Math.round(470 + (i % 17) * 45), presence: i % 11 < 7, ac_mode: i % 20 < 3 ? 'COOL' : 'ECO', manual_control: false, ventilation_on: i % 17 > 10 }, 'demo');
    }
    res.status(201).json({ ok: true, inserted: 96, latest });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

(async () => {
  const database = await db.initDb();
  connectMqtt();
  app.listen(PORT, '0.0.0.0', () => console.log(`[server] GreenHouse Agro listening on ${PORT}; database=${database.mode}`));
})();
