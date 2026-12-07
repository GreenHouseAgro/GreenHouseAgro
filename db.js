const mysql = require('mysql2/promise');

let pool = null;
const memory = {
  telemetry: [],
  predictions: [],
  commands: [],
  modelRuns: []
};

function useMemory() {
  return !process.env.DATABASE_URL || !pool;
}

async function initDb() {
  if (!process.env.DATABASE_URL) return { mode: 'memory', reason: 'DATABASE_URL is not set' };
  try {
    pool = mysql.createPool({
      uri: process.env.DATABASE_URL,
      connectionLimit: 8,
      maxIdle: 4,
      idleTimeout: 240000,
      enableKeepAlive: true,
      waitForConnections: true
    });
    await pool.query('SELECT 1');
    await pool.query(`CREATE TABLE IF NOT EXISTS telemetry (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      ts DATETIME(3) NOT NULL,
      temperature DECIMAL(6,2) NULL,
      humidity DECIMAL(6,2) NULL,
      light_lux DECIMAL(12,2) NULL,
      co2_ppm DECIMAL(10,2) NULL,
      presence TINYINT(1) NOT NULL DEFAULT 0,
      idle_min DECIMAL(10,2) NOT NULL DEFAULT 0,
      ac_mode VARCHAR(16) NOT NULL DEFAULT 'UNKNOWN',
      manual_control TINYINT(1) NOT NULL DEFAULT 0,
      ventilation_on TINYINT(1) NOT NULL DEFAULT 0,
      alert_active TINYINT(1) NOT NULL DEFAULT 0,
      source VARCHAR(32) NOT NULL DEFAULT 'api',
      raw_json LONGTEXT NULL,
      INDEX idx_telemetry_ts (ts)
    ) ENGINE=InnoDB`);
    await pool.query(`CREATE TABLE IF NOT EXISTS predictions (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      created_at DATETIME(3) NOT NULL,
      telemetry_id BIGINT NULL,
      features_json LONGTEXT NOT NULL,
      predicted_mode VARCHAR(16) NOT NULL,
      source VARCHAR(32) NOT NULL,
      firmware_mode VARCHAR(16) NOT NULL,
      confidence DECIMAL(6,5) NULL,
      INDEX idx_predictions_created (created_at)
    ) ENGINE=InnoDB`);
    await pool.query(`CREATE TABLE IF NOT EXISTS commands (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      created_at DATETIME(3) NOT NULL,
      command VARCHAR(16) NOT NULL,
      source VARCHAR(32) NOT NULL,
      status VARCHAR(32) NOT NULL,
      mqtt_topic VARCHAR(128) NOT NULL,
      note VARCHAR(255) NULL,
      INDEX idx_commands_created (created_at)
    ) ENGINE=InnoDB`);
    await pool.query(`CREATE TABLE IF NOT EXISTS model_runs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      created_at DATETIME(3) NOT NULL,
      samples INT NOT NULL,
      accuracy DECIMAL(8,6) NULL,
      report_json LONGTEXT NOT NULL,
      INDEX idx_model_runs_created (created_at)
    ) ENGINE=InnoDB`);
    return { mode: 'mysql' };
  } catch (error) {
    console.error('[db] managed database unavailable:', error.message);
    pool = null;
    return { mode: 'memory', reason: error.message };
  }
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function memoryTelemetry(row) {
  return {
    id: row.id,
    ts: iso(row.ts),
    temperature: row.temperature == null ? null : Number(row.temperature),
    humidity: row.humidity == null ? null : Number(row.humidity),
    light_lux: row.light_lux == null ? null : Number(row.light_lux),
    co2_ppm: row.co2_ppm == null ? null : Number(row.co2_ppm),
    presence: Boolean(row.presence),
    idle_min: Number(row.idle_min || 0),
    ac_mode: row.ac_mode || 'UNKNOWN',
    manual_control: Boolean(row.manual_control),
    ventilation_on: Boolean(row.ventilation_on),
    alert_active: Boolean(row.alert_active),
    source: row.source || 'api'
  };
}

async function insertTelemetry(row) {
  if (useMemory()) {
    const item = { ...row, id: memory.telemetry.length + 1, ts: new Date(row.ts) };
    memory.telemetry.push(item);
    if (memory.telemetry.length > 10000) memory.telemetry.shift();
    return item.id;
  }
  const [result] = await pool.execute(`INSERT INTO telemetry
    (ts, temperature, humidity, light_lux, co2_ppm, presence, idle_min, ac_mode, manual_control, ventilation_on, alert_active, source, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
    new Date(row.ts), row.temperature, row.humidity, row.light_lux, row.co2_ppm,
    row.presence ? 1 : 0, row.idle_min || 0, row.ac_mode || 'UNKNOWN',
    row.manual_control ? 1 : 0, row.ventilation_on ? 1 : 0, row.alert_active ? 1 : 0,
    row.source || 'api', JSON.stringify(row.raw || row)
  ]);
  return result.insertId;
}

async function listTelemetry(hours = 24, limit = 500) {
  const since = Date.now() - Number(hours) * 3600000;
  if (useMemory()) {
    return memory.telemetry.filter((r) => new Date(r.ts).getTime() >= since)
      .slice(-Math.min(Number(limit), 2000)).reverse().map(memoryTelemetry);
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 500, 1), 2000);
  const [rows] = await pool.execute(`SELECT id, ts, temperature, humidity, light_lux, co2_ppm, presence, idle_min,
    ac_mode, manual_control, ventilation_on, alert_active, source FROM telemetry
    WHERE ts >= ? ORDER BY ts DESC LIMIT ${safeLimit}`, [new Date(since)]);
  return rows.map(memoryTelemetry);
}

async function latestTelemetry() {
  const rows = await listTelemetry(24 * 365, 1);
  return rows[0] || null;
}

async function summary(hours = 24) {
  const rows = await listTelemetry(hours, 2000);
  if (!rows.length) return { count: 0, avg_temperature: null, avg_humidity: null, avg_co2: null, max_co2: null, presence_pct: 0 };
  const avg = (key) => rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) / rows.length;
  return {
    count: rows.length,
    avg_temperature: Number(avg('temperature').toFixed(1)),
    avg_humidity: Number(avg('humidity').toFixed(1)),
    avg_co2: Math.round(avg('co2_ppm')),
    max_co2: Math.round(Math.max(...rows.map((r) => Number(r.co2_ppm) || 0))),
    presence_pct: Math.round(rows.filter((r) => r.presence).length / rows.length * 100)
  };
}

async function insertPrediction(row) {
  if (useMemory()) {
    const item = { ...row, id: memory.predictions.length + 1, created_at: new Date(row.created_at) };
    memory.predictions.push(item);
    return item.id;
  }
  const [result] = await pool.execute(`INSERT INTO predictions
    (created_at, telemetry_id, features_json, predicted_mode, source, firmware_mode, confidence)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, [
    new Date(row.created_at), row.telemetry_id || null, JSON.stringify(row.features), row.predicted_mode,
    row.source, row.firmware_mode, row.confidence == null ? null : row.confidence
  ]);
  return result.insertId;
}

async function latestPrediction() {
  if (useMemory()) {
    const row = memory.predictions.at(-1);
    return row ? { ...row, created_at: iso(row.created_at) } : null;
  }
  const [rows] = await pool.query(`SELECT id, created_at, telemetry_id, features_json, predicted_mode, source, firmware_mode, confidence
    FROM predictions ORDER BY created_at DESC LIMIT 1`);
  if (!rows[0]) return null;
  return { ...rows[0], created_at: iso(rows[0].created_at), features: JSON.parse(rows[0].features_json) };
}

async function insertCommand(row) {
  if (useMemory()) {
    const item = { ...row, id: memory.commands.length + 1, created_at: new Date(row.created_at) };
    memory.commands.push(item);
    return item.id;
  }
  const [result] = await pool.execute(`INSERT INTO commands (created_at, command, source, status, mqtt_topic, note)
    VALUES (?, ?, ?, ?, ?, ?)`, [new Date(row.created_at), row.command, row.source, row.status, row.mqtt_topic, row.note || null]);
  return result.insertId;
}

async function listCommands(limit = 20) {
  if (useMemory()) return memory.commands.slice(-Number(limit)).reverse().map((r) => ({ ...r, created_at: iso(r.created_at) }));
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const [rows] = await pool.execute(`SELECT id, created_at, command, source, status, mqtt_topic, note
    FROM commands ORDER BY created_at DESC LIMIT ${safeLimit}`);
  return rows.map((r) => ({ ...r, created_at: iso(r.created_at) }));
}

async function insertModelRun(row) {
  if (useMemory()) {
    const item = { ...row, id: memory.modelRuns.length + 1, created_at: new Date(row.created_at) };
    memory.modelRuns.push(item);
    return item.id;
  }
  const [result] = await pool.execute(`INSERT INTO model_runs (created_at, samples, accuracy, report_json)
    VALUES (?, ?, ?, ?)`, [new Date(row.created_at), row.samples, row.accuracy, JSON.stringify(row.report)]);
  return result.insertId;
}

async function latestModelRun() {
  if (useMemory()) {
    const row = memory.modelRuns.at(-1);
    return row ? { ...row, created_at: iso(row.created_at) } : null;
  }
  const [rows] = await pool.query(`SELECT id, created_at, samples, accuracy, report_json FROM model_runs ORDER BY created_at DESC LIMIT 1`);
  if (!rows[0]) return null;
  return { ...rows[0], created_at: iso(rows[0].created_at), report: JSON.parse(rows[0].report_json) };
}

function status() {
  return { mode: useMemory() ? 'memory' : 'mysql', connected: Boolean(pool) };
}

module.exports = {
  initDb, status, insertTelemetry, listTelemetry, latestTelemetry, summary,
  insertPrediction, latestPrediction, insertCommand, listCommands,
  insertModelRun, latestModelRun
};
