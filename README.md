# GreenHouse Agro Control Center

GreenHouse Agro is a responsive IoT control center for the supplied `Smart_AC_ESP32.ino` project. It receives ESP32 telemetry on `smartac/telemetry`, normalizes the hardware payload into the existing ML feature contract, stores readings and predictions in the managed MySQL database, and publishes safe AC commands to `smartac/command`.

## What is included

The dashboard has an overview for live metrics, climate trends, alerts, room state, and manual controls; a model lab for training/evaluating the Random Forest and testing one reading; and a history view for stored telemetry and actuator commands. The backend exposes the same capabilities as JSON APIs and an SSE stream at `/api/events`.

The original firmware is preserved at `hardware/Smart_AC_ESP32.ino`. The ML implementation is in `ml/`: `data_simulator.py` generates reproducible measurements, `train_model.py` creates `clim_model.joblib` plus `data/evaluation.json`, and `ml_service.py` provides prediction JSON to the Node backend. If a model is missing or a sensor packet is invalid, the firmware rules remain the safe fallback.

## Configuration

The managed runtime provides `DATABASE_URL` automatically. For real hardware, set `MQTT_HOST` and optionally `MQTT_PORT`, `MQTT_USER`, `MQTT_PASSWORD`, `MQTT_TELEMETRY_TOPIC`, and `MQTT_COMMAND_TOPIC`. Alternatively set `MQTT_URL` directly. Without MQTT variables the dashboard stays usable in preview mode, but commands are recorded as `not_sent` and no device is claimed to be controlled.

For local development, the project includes a Docker Mosquitto broker in `mqtt/`. Start it with `cd mqtt && docker compose up -d`, then from the project root use `MQTT_HOST=127.0.0.1 MQTT_PORT=1883 corepack pnpm dev`. The broker topics are `smartac/telemetry` and `smartac/command`; detailed subscriber/publisher checks are in `mqtt/README.md`. This local broker is suitable for a backend running on the same computer. Online Wokwi normally needs a public/cloud broker or Wokwi's Private IoT Gateway to reach it.

The ESP32 should publish the existing JSON shape, including `temperature`, `humidity`, `light_lux`, `co2_ppm`, `presence`, `ac_mode`, `manual_control`, `ventilation_on`, and `alert_active`. The backend also accepts normalized test fields (`T`, `H`, `lux`, `co2`) for API testing.

## Run and test

```bash
corepack pnpm install
python3 -m pip install --user -r ml/requirements.txt
corepack pnpm dev
```

Open the Webdev Preview. If no hardware is connected yet, use **Seed demo data**. In **Model lab**, use **Train / refresh model** to generate the model and evaluation artifacts, then submit a reading. The API smoke paths are `/api/health`, `/api/overview`, `/api/ml/predict`, `/api/ml/train`, `/api/telemetry`, and `/api/commands`.

## Database

On startup the service creates additive `telemetry`, `predictions`, `commands`, and `model_runs` tables if they do not exist. Development and published runtime use the same managed database, so seed only intentional demo data. When `DATABASE_URL` is absent or unreachable, the service uses a bounded in-memory fallback for preview development and clearly reports that mode through `/api/health`.
