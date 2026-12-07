# Local MQTT broker

This folder runs Mosquitto locally with Docker for GreenHouse Agro development. The configuration is intentionally anonymous and should only be used on a trusted development computer.

## Start

From this folder:

```bash
docker compose up -d
docker compose ps
docker compose logs -f mqtt
```

The broker is available to applications running on the host at `127.0.0.1:1883`.

## Connect the GreenHouse backend

From the project root, set these variables in the same terminal that starts the Node server:

```bash
export MQTT_HOST=127.0.0.1
export MQTT_PORT=1883
export MQTT_TELEMETRY_TOPIC="tn_demo_1234/smartac/telemetry"
export MQTT_COMMAND_TOPIC="tn_demo_1234/smartac/command"
export MQTT_USER=
export MQTT_PASSWORD=
corepack pnpm dev
```

```bash
curl http://localhost:3000/api/health
```

The response should show `mqtt.configured: true` and `mqtt.connected: true`.

## Test messages

Terminal 1:

```bash
mosquitto_sub -h 127.0.0.1 -p 1883 -t smartac/telemetry -v
```

Terminal 2:

```bash
mosquitto_pub -h 127.0.0.1 -p 1883 -t smartac/telemetry -m '{"temperature":29.5,"humidity":72,"light_lux":8500,"co2_ppm":1200,"presence":true,"ac_mode":"ECO","manual_control":false,"ventilation_on":true,"alert_active":true}'
```

The reading should appear in the GreenHouse dashboard. To observe commands published by the dashboard:

```bash
mosquitto_sub -h 127.0.0.1 -p 1883 -t smartac/command -v
```

## Stop and reset

```bash
docker compose down
```

To remove persisted local broker data too:

```bash
rm -rf data/* log/*
```

For online Wokwi, use a public/cloud MQTT broker or Wokwi's Private IoT Gateway. Online Wokwi normally cannot reach this host-only `127.0.0.1` broker.
