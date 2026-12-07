# GreenHouse Agro — delivery outcomes

- [ ] Live ESP32 telemetry dashboard: display temperature, humidity, light, CO₂, presence, ventilation, alerts, and AC mode; ingest normalized telemetry from `smartac/telemetry` when MQTT is configured.
- [ ] Historical storage and visualization: persist sensor and actuator readings, support time-range filtering, and visualize trends.
- [ ] ML prediction workspace: accept the model feature inputs, show the predicted mode, confidence/source, firmware-rule comparison, and fallback behavior when the model is unavailable.
- [ ] Model evaluation workspace: generate a reproducible simulated dataset, train the Random Forest, and expose classification metrics, confusion matrix data, and feature importance.
- [ ] Safe AC controls: support `AUTO`, `OFF`, `ECO`, `COOL`, and `DRY`; require confirmation in the interface; record command history and do not claim delivery when MQTT is offline.
- [ ] Operational alerts: surface high CO₂, high humidity, stale sensors, invalid readings, and unavailable MQTT connectivity.
- [ ] Responsive control-center interface: provide desktop and mobile-friendly monitoring, history, controls, and model lab views.
- [ ] Reproducible project handoff: preserve the supplied firmware and ML scripts under `hardware/` and `ml/`, document environment variables and run commands, and verify the app over HTTP.
