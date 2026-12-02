/*
  SMART AIR CONDITIONING SYSTEM
  Board: ESP32 DevKit V1

  INCLUDED:
  - SHT31: temperature and humidity
  - VEML7700: ambient light
  - SCD41: CO2, temperature and humidity
  - LD2410: UART presence, moving/stationary targets and distance
  - Samsung AC: IR control
  - Ventilation fan: relay
  - Alert LED and active buzzer
  - Wi-Fi + MQTT telemetry and command subscription
  - Rule-based automation

  NOT INCLUDED:
  - Dashboard
  - Machine Learning

  IMPORTANT:
  1. Replace Wi-Fi and MQTT settings below.
  2. Confirm relay active level for your relay board.
  3. Confirm your Samsung AC accepts the Samsung protocol.
  4. Hardware operation has not been tested without the physical devices.
*/

#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <PubSubClient.h>

#include <Adafruit_SHT31.h>
#include <Adafruit_VEML7700.h>
#include <SensirionI2cScd4x.h>
#include <MyLD2410.h>

#include <IRremoteESP8266.h>
#include <ir_Samsung.h>

// =====================================================
// 1. USER CONFIGURATION
// =====================================================

// Wi-Fi
const char* WIFI_SSID     = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

// MQTT broker: use the LAN IP of the computer running Mosquitto.
const char* MQTT_HOST = "192.168.1.100";
const uint16_t MQTT_PORT = 1883;
const char* MQTT_USER = "";       // Leave empty if not required.
const char* MQTT_PASSWORD = "";   // Leave empty if not required.

// MQTT topics
const char* TOPIC_TELEMETRY = "smartac/telemetry";
const char* TOPIC_COMMAND   = "smartac/command";
const char* TOPIC_STATUS    = "smartac/status";

// =====================================================
// 2. PIN CONFIGURATION
// =====================================================

#define I2C_SDA_PIN       21
#define I2C_SCL_PIN       22

#define RADAR_RX_PIN      16  // ESP32 RX2 <- LD2410 TX
#define RADAR_TX_PIN      17  // ESP32 TX2 -> LD2410 RX
#define RADAR_BAUD_RATE   256000

#define IR_LED_PIN        25
#define FAN_RELAY_PIN     26
#define ALERT_LED_PIN     18
#define BUZZER_PIN        19

// Change these if your hardware uses different logic levels.
#define RELAY_ON          LOW
#define RELAY_OFF         HIGH
#define ALERT_ON          HIGH
#define ALERT_OFF         LOW

// =====================================================
// 3. AUTOMATION SETTINGS
// =====================================================

const unsigned long SENSOR_INTERVAL       = 5000UL;
const unsigned long MQTT_INTERVAL         = 5000UL;
const unsigned long WIFI_RETRY_INTERVAL   = 10000UL;
const unsigned long MQTT_RETRY_INTERVAL   = 5000UL;
const unsigned long CO2_STALE_TIMEOUT     = 30000UL;
const unsigned long RADAR_STALE_TIMEOUT   = 3000UL;
const unsigned long ABSENCE_DELAY         = 60UL * 60UL * 1000UL;

// Temperature thresholds (°C)
const float COOL_START_TEMP = 28.0;
const float COOL_STOP_TEMP  = 26.0;
const float ECO_START_TEMP  = 25.0;
const float ECO_STOP_TEMP   = 24.0;

// Humidity thresholds (%)
const float DRY_START_HUMIDITY = 70.0;
const float DRY_STOP_HUMIDITY  = 65.0;

// CO2 thresholds (ppm)
const uint16_t CO2_FAN_ON  = 1000;
const uint16_t CO2_FAN_OFF = 800;
const uint16_t CO2_ALERT   = 1500;

// Samsung AC settings
const uint8_t COOL_TEMP = 24;
const uint8_t ECO_TEMP  = 26;
const uint8_t DRY_TEMP  = 24;
const uint8_t AC_FAN_SPEED = kSamsungAcFanAuto;

// =====================================================
// 4. OBJECTS
// =====================================================

Adafruit_SHT31 sht31;
Adafruit_VEML7700 veml7700;
SensirionI2cScd4x scd41;

IRSamsungAc samsungAC(IR_LED_PIN);

WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

MyLD2410 radar(Serial2);

// =====================================================
// 5. SENSOR VALUES AND STATUS
// =====================================================

bool sht31Available = false;
bool vemlAvailable = false;
bool scd41Available = false;
bool radarAvailable = false;

bool temperatureValid = false;
bool humidityValid = false;
bool lightValid = false;
bool co2Valid = false;

float temperature = NAN;
float humidity = NAN;
float lightLux = NAN;

float scdTemperature = NAN;
float scdHumidity = NAN;

uint16_t co2ppm = 0;

bool radarPresence = false;
bool radarMoving = false;
bool radarStationary = false;
uint16_t movingDistanceCm = 0;
uint16_t stationaryDistanceCm = 0;
uint16_t detectedDistanceCm = 0;

unsigned long lastCO2Reading = 0;
unsigned long lastRadarFrame = 0;
unsigned long lastPresenceTime = 0;

// =====================================================
// 6. SYSTEM STATES
// =====================================================

enum ACMode {
  AC_UNKNOWN,
  AC_OFF,
  AC_ECO,
  AC_COOL,
  AC_DRY
};

ACMode currentMode = AC_UNKNOWN;
ACMode manualMode = AC_UNKNOWN;

bool manualControl = false;
bool ventilationOn = false;
bool alertActive = false;
bool presenceSeen = false;

unsigned long lastSensorRead = 0;
unsigned long lastMqttPublish = 0;
unsigned long lastWifiAttempt = 0;
unsigned long lastMqttAttempt = 0;

// =====================================================
// 7. GENERAL HELPERS
// =====================================================

const char* modeName(ACMode mode) {
  switch (mode) {
    case AC_OFF:  return "OFF";
    case AC_ECO:  return "ECO";
    case AC_COOL: return "COOL";
    case AC_DRY:  return "DRY";
    default:      return "UNKNOWN";
  }
}

bool co2IsFresh() {
  return co2Valid &&
         (millis() - lastCO2Reading <= CO2_STALE_TIMEOUT);
}

bool radarDataIsFresh() {
  return radarAvailable &&
         lastRadarFrame != 0 &&
         (millis() - lastRadarFrame <= RADAR_STALE_TIMEOUT);
}

bool roomOccupiedRecently() {
  if (!presenceSeen || !radarAvailable) {
    return false;
  }

  return (millis() - lastPresenceTime) < ABSENCE_DELAY;
}

// =====================================================
// 8. ACTUATORS
// =====================================================

void setVentilation(bool enabled) {
  ventilationOn = enabled;
  digitalWrite(FAN_RELAY_PIN, enabled ? RELAY_ON : RELAY_OFF);
}

void setAlerts(bool enabled) {
  alertActive = enabled;
  digitalWrite(ALERT_LED_PIN, enabled ? ALERT_ON : ALERT_OFF);
  digitalWrite(BUZZER_PIN, enabled ? HIGH : LOW);
}

// =====================================================
// 9. SENSOR INITIALIZATION
// =====================================================

void initializeSensors() {
  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);

  Serial.println("\n--- Sensor initialization ---");

  sht31Available = sht31.begin(0x44);
  Serial.println(sht31Available ? "[OK] SHT31" : "[ERROR] SHT31");

  vemlAvailable = veml7700.begin();
  Serial.println(vemlAvailable ? "[OK] VEML7700" : "[ERROR] VEML7700");

  scd41.begin(Wire, SCD41_I2C_ADDR_62);
  delay(30);

  int16_t error = scd41.startPeriodicMeasurement();
  scd41Available = (error == 0);
  Serial.println(scd41Available ? "[OK] SCD41" : "[ERROR] SCD41");

  Serial2.begin(RADAR_BAUD_RATE, SERIAL_8N1,
                RADAR_RX_PIN, RADAR_TX_PIN);
  delay(500);

  radarAvailable = radar.begin();

  if (radarAvailable) {
    Serial.println("[OK] LD2410 UART");
    Serial.print("LD2410 firmware: ");
    Serial.println(radar.getFirmware());
  } else {
    Serial.println("[ERROR] LD2410 not responding");
  }
}

// =====================================================
// 10. SENSOR READING
// =====================================================

void readSHT31() {
  temperatureValid = false;
  humidityValid = false;

  if (!sht31Available) return;

  float t = sht31.readTemperature();
  float h = sht31.readHumidity();

  if (!isnan(t) && t >= -40.0 && t <= 125.0) {
    temperature = t;
    temperatureValid = true;
  }

  if (!isnan(h) && h >= 0.0 && h <= 100.0) {
    humidity = h;
    humidityValid = true;
  }
}

void readVEML7700() {
  lightValid = false;

  if (!vemlAvailable) return;

  float lux = veml7700.readLux();

  if (!isnan(lux) && lux >= 0.0) {
    lightLux = lux;
    lightValid = true;
  }
}

void readSCD41() {
  if (!scd41Available) {
    co2Valid = false;
    return;
  }

  bool dataReady = false;
  int16_t error = scd41.getDataReadyStatus(dataReady);

  if (error != 0) {
    if (millis() - lastCO2Reading > CO2_STALE_TIMEOUT) {
      co2Valid = false;
    }
    return;
  }

  if (!dataReady) {
    if (lastCO2Reading == 0 ||
        millis() - lastCO2Reading > CO2_STALE_TIMEOUT) {
      co2Valid = false;
    }
    return;
  }

  uint16_t newCO2 = 0;
  float newTemperature = 0.0;
  float newHumidity = 0.0;

  error = scd41.readMeasurement(newCO2, newTemperature, newHumidity);

  if (error == 0 && newCO2 > 0) {
    co2ppm = newCO2;
    scdTemperature = newTemperature;
    scdHumidity = newHumidity;
    co2Valid = true;
    lastCO2Reading = millis();
  }
}

void readAllSensors() {
  readSHT31();
  readVEML7700();
  readSCD41();
}

// =====================================================
// 11. LD2410 UART PROCESSING
// =====================================================

void readRadar() {
  if (!radarAvailable) return;

  // Must be called frequently to process incoming UART frames.
  MyLD2410::Response response = radar.check();

  if (response == MyLD2410::DATA) {
    lastRadarFrame = millis();

    radarPresence = radar.presenceDetected();
    radarMoving = radar.movingTargetDetected();
    radarStationary = radar.stationaryTargetDetected();

    movingDistanceCm = radarMoving
        ? (uint16_t)radar.movingTargetDistance() : 0;

    stationaryDistanceCm = radarStationary
        ? (uint16_t)radar.stationaryTargetDistance() : 0;

    detectedDistanceCm = (uint16_t)radar.detectedDistance();

    if (radarPresence) {
      presenceSeen = true;
      lastPresenceTime = millis();
    }
  }

  // If UART frames stop arriving, do not trust old presence data.
  if (!radarDataIsFresh()) {
    radarPresence = false;
    radarMoving = false;
    radarStationary = false;
    movingDistanceCm = 0;
    stationaryDistanceCm = 0;
    detectedDistanceCm = 0;
  }
}

// =====================================================
// 12. AUTOMATIC AC MODE DECISION
// =====================================================

ACMode calculateAutomaticMode() {
  // Fail safe: no valid radar or no recent room occupancy.
  if (!radarDataIsFresh() || !roomOccupiedRecently()) {
    return AC_OFF;
  }

  // Do not run automatic cooling with invalid room temperature.
  if (!temperatureValid) {
    return AC_OFF;
  }

  // Strong cooling demand has priority over humidity mode.
  if (temperature >= COOL_START_TEMP) {
    return AC_COOL;
  }

  // Hysteresis: remain in COOL until the lower threshold is reached.
  if (currentMode == AC_COOL && temperature > COOL_STOP_TEMP) {
    return AC_COOL;
  }

  // Keep DRY while humidity remains high and temperature is suitable.
  if (currentMode == AC_DRY &&
      humidityValid &&
      humidity > DRY_STOP_HUMIDITY &&
      temperature > 23.0) {
    return AC_DRY;
  }

  if (humidityValid &&
      temperature >= 24.0 &&
      humidity >= DRY_START_HUMIDITY) {
    return AC_DRY;
  }

  // ECO mode hysteresis.
  if (currentMode == AC_ECO && temperature > ECO_STOP_TEMP) {
    return AC_ECO;
  }

  if (temperature >= ECO_START_TEMP) {
    return AC_ECO;
  }

  return AC_OFF;
}

// =====================================================
// 13. SAMSUNG AIR CONDITIONER CONTROL
// =====================================================

void turnACOff() {
  if (currentMode == AC_OFF) return;

  Serial.println("[IR] Sending Samsung AC OFF");
  samsungAC.off();
  samsungAC.sendOff();

  currentMode = AC_OFF;
}

void controlSamsungAC(ACMode requestedMode) {
  if (requestedMode == AC_OFF) {
    turnACOff();
    return;
  }

  if (requestedMode == AC_UNKNOWN || requestedMode == currentMode) {
    return;
  }

  uint8_t targetTemperature = COOL_TEMP;
  uint8_t targetMode = kSamsungAcCool;
  bool economy = false;

  switch (requestedMode) {
    case AC_ECO:
      targetTemperature = ECO_TEMP;
      targetMode = kSamsungAcCool;
      economy = true;
      break;

    case AC_COOL:
      targetTemperature = COOL_TEMP;
      targetMode = kSamsungAcCool;
      break;

    case AC_DRY:
      targetTemperature = DRY_TEMP;
      targetMode = kSamsungAcDry;
      break;

    default:
      return;
  }

  bool acWasOff = (currentMode == AC_OFF || currentMode == AC_UNKNOWN);

  samsungAC.on();
  samsungAC.setMode(targetMode);
  samsungAC.setTemp(targetTemperature);
  samsungAC.setFan(AC_FAN_SPEED);
  samsungAC.setSwing(false);
  samsungAC.setEcono(economy);

  // Samsung uses a special ON frame when starting from OFF.
  // Use an extended state frame when changing modes while already running.
  if (acWasOff) {
    samsungAC.sendOn();
  } else {
    samsungAC.sendExtended();
  }

  currentMode = requestedMode;

  Serial.print("[IR] AC mode: ");
  Serial.println(modeName(currentMode));
}

// =====================================================
// 14. VENTILATION AND ALERTS
// =====================================================

void controlVentilation() {
  if (!co2IsFresh()) {
    setVentilation(false);
    return;
  }

  // Hysteresis prevents rapid relay switching.
  if (co2ppm >= CO2_FAN_ON) {
    setVentilation(true);
  } else if (co2ppm <= CO2_FAN_OFF) {
    setVentilation(false);
  }
}

void controlAlerts() {
  bool highCO2 = co2IsFresh() && co2ppm >= CO2_ALERT;

  bool highHumidity = humidityValid &&
                      humidity >= DRY_START_HUMIDITY;

  setAlerts(highCO2 || highHumidity);
}

// =====================================================
// 15. WIFI
// =====================================================

bool wifiCredentialsConfigured() {
  return strlen(WIFI_SSID) > 0 &&
         strcmp(WIFI_SSID, "YOUR_WIFI_NAME") != 0;
}

void maintainWiFi() {
  if (!wifiCredentialsConfigured()) return;
  if (WiFi.status() == WL_CONNECTED) return;

  if (millis() - lastWifiAttempt < WIFI_RETRY_INTERVAL) return;

  lastWifiAttempt = millis();

  Serial.println("[WiFi] Connecting...");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

// =====================================================
// 16. MQTT COMMANDS
// =====================================================

void mqttCallback(char* topic, byte* payload, unsigned int length) {
  if (strcmp(topic, TOPIC_COMMAND) != 0) return;

  String command;
  for (unsigned int i = 0; i < length; i++) {
    command += (char)payload[i];
  }
  command.trim();
  command.toUpperCase();

  if (command == "AUTO") {
    manualControl = false;
    manualMode = AC_UNKNOWN;
    Serial.println("[MQTT] Automatic mode enabled");
  } else if (command == "OFF") {
    manualControl = true;
    manualMode = AC_OFF;
  } else if (command == "COOL") {
    manualControl = true;
    manualMode = AC_COOL;
  } else if (command == "ECO") {
    manualControl = true;
    manualMode = AC_ECO;
  } else if (command == "DRY") {
    manualControl = true;
    manualMode = AC_DRY;
  } else {
    Serial.print("[MQTT] Unknown command: ");
    Serial.println(command);
  }
}

bool mqttCredentialsConfigured() {
  return strlen(MQTT_HOST) > 0 &&
         strcmp(MQTT_HOST, "192.168.1.100") != 0;
}

void maintainMQTT() {
  if (WiFi.status() != WL_CONNECTED || !mqttCredentialsConfigured()) {
    return;
  }

  if (mqttClient.connected()) {
    mqttClient.loop();
    return;
  }

  if (millis() - lastMqttAttempt < MQTT_RETRY_INTERVAL) return;

  lastMqttAttempt = millis();

  Serial.print("[MQTT] Connecting to ");
  Serial.println(MQTT_HOST);

  String clientId = "SmartAC-ESP32-" + String((uint32_t)ESP.getEfuseMac(), HEX);

  bool connected;

  if (strlen(MQTT_USER) > 0) {
    connected = mqttClient.connect(
      clientId.c_str(), MQTT_USER, MQTT_PASSWORD,
      TOPIC_STATUS, 0, true, "offline"
    );
  } else {
    connected = mqttClient.connect(
      clientId.c_str(), TOPIC_STATUS, 0, true, "offline"
    );
  }

  if (connected) {
    Serial.println("[MQTT] Connected");
    mqttClient.publish(TOPIC_STATUS, "online", true);
    mqttClient.subscribe(TOPIC_COMMAND);
  } else {
    Serial.print("[MQTT] Failed, state=");
    Serial.println(mqttClient.state());
  }
}

// =====================================================
// 17. MQTT TELEMETRY
// =====================================================

void publishTelemetry() {
  if (!mqttClient.connected()) return;

  char payload[420];

  float t = temperatureValid ? temperature : -999.0;
  float h = humidityValid ? humidity : -999.0;
  float lux = lightValid ? lightLux : -1.0;
  int co2 = co2IsFresh() ? (int)co2ppm : -1;

  snprintf(
    payload, sizeof(payload),
    "{"
      "\"temperature\":%.2f,"
      "\"humidity\":%.2f,"
      "\"light_lux\":%.2f,"
      "\"co2_ppm\":%d,"
      "\"presence\":%s,"
      "\"moving\":%s,"
      "\"stationary\":%s,"
      "\"moving_distance_cm\":%u,"
      "\"stationary_distance_cm\":%u,"
      "\"detected_distance_cm\":%u,"
      "\"ac_mode\":\"%s\","
      "\"ventilation\":%s,"
      "\"alert\":%s,"
      "\"manual_control\":%s"
    "}",
    t, h, lux, co2,
    radarPresence ? "true" : "false",
    radarMoving ? "true" : "false",
    radarStationary ? "true" : "false",
    movingDistanceCm,
    stationaryDistanceCm,
    detectedDistanceCm,
    modeName(currentMode),
    ventilationOn ? "true" : "false",
    alertActive ? "true" : "false",
    manualControl ? "true" : "false"
  );

  if (mqttClient.publish(TOPIC_TELEMETRY, payload)) {
    Serial.println("[MQTT] Telemetry published");
  } else {
    Serial.println("[MQTT] Telemetry publish failed");
  }
}

// =====================================================
// 18. SERIAL STATUS
// =====================================================

void displayStatus() {
  Serial.println();
  Serial.println("========== SMART AC ==========");

  Serial.print("Temperature: ");
  if (temperatureValid) {
    Serial.print(temperature, 1);
    Serial.println(" C");
  } else {
    Serial.println("INVALID");
  }

  Serial.print("Humidity: ");
  if (humidityValid) {
    Serial.print(humidity, 1);
    Serial.println(" %");
  } else {
    Serial.println("INVALID");
  }

  Serial.print("Light: ");
  if (lightValid) {
    Serial.print(lightLux, 1);
    Serial.println(" lux");
  } else {
    Serial.println("INVALID");
  }

  Serial.print("CO2: ");
  if (co2IsFresh()) {
    Serial.print(co2ppm);
    Serial.println(" ppm");
  } else {
    Serial.println("STALE / INVALID");
  }

  Serial.print("SCD41 temperature: ");
  Serial.println(scdTemperature);

  Serial.print("SCD41 humidity: ");
  Serial.println(scdHumidity);

  Serial.print("LD2410 connected: ");
  Serial.println(radarAvailable ? "YES" : "NO");

  Serial.print("Presence: ");
  Serial.println(radarPresence ? "YES" : "NO");

  Serial.print("Moving target: ");
  Serial.print(radarMoving ? "YES" : "NO");
  if (radarMoving) {
    Serial.print(" (");
    Serial.print(movingDistanceCm);
    Serial.print(" cm)");
  }
  Serial.println();

  Serial.print("Stationary target: ");
  Serial.print(radarStationary ? "YES" : "NO");
  if (radarStationary) {
    Serial.print(" (");
    Serial.print(stationaryDistanceCm);
    Serial.print(" cm)");
  }
  Serial.println();

  Serial.print("Occupied recently: ");
  Serial.println(roomOccupiedRecently() ? "YES" : "NO");

  Serial.print("AC mode: ");
  Serial.println(modeName(currentMode));

  Serial.print("Control: ");
  Serial.println(manualControl ? "MANUAL (MQTT)" : "AUTOMATIC");

  Serial.print("Ventilation: ");
  Serial.println(ventilationOn ? "ON" : "OFF");

  Serial.print("Alert: ");
  Serial.println(alertActive ? "ACTIVE" : "NORMAL");

  Serial.print("Wi-Fi: ");
  Serial.println(WiFi.status() == WL_CONNECTED ? "CONNECTED" : "DISCONNECTED");

  Serial.print("MQTT: ");
  Serial.println(mqttClient.connected() ? "CONNECTED" : "DISCONNECTED");

  Serial.println("==============================");
}

// =====================================================
// 19. SETUP
// =====================================================

void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println();
  Serial.println("================================");
  Serial.println("       SMART AC SYSTEM");
  Serial.println("       ESP32 DEVKIT V1");
  Serial.println("================================");

  pinMode(FAN_RELAY_PIN, OUTPUT);
  pinMode(ALERT_LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);

  digitalWrite(FAN_RELAY_PIN, RELAY_OFF);
  digitalWrite(ALERT_LED_PIN, ALERT_OFF);
  digitalWrite(BUZZER_PIN, LOW);

  samsungAC.begin();
  samsungAC.stateReset(true, false);

  initializeSensors();

  mqttClient.setServer(MQTT_HOST, MQTT_PORT);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setBufferSize(512);
  mqttClient.setKeepAlive(30);

  WiFi.mode(WIFI_STA);

  Serial.println("\nInitialization finished.");
  Serial.println("System is running.");
}

// =====================================================
// 20. MAIN LOOP
// =====================================================

void loop() {
  // Process radar UART continuously; do not put this behind a delay.
  readRadar();

  // Keep network services alive and reconnect when necessary.
  maintainWiFi();
  maintainMQTT();

  // Read slower I2C sensors at their configured interval.
  if (millis() - lastSensorRead >= SENSOR_INTERVAL) {
    lastSensorRead = millis();

    readAllSensors();

    ACMode requestedMode = manualControl
        ? manualMode
        : calculateAutomaticMode();

    controlSamsungAC(requestedMode);
    controlVentilation();
    controlAlerts();

    displayStatus();
  }

  // Publish current readings and state periodically.
  if (millis() - lastMqttPublish >= MQTT_INTERVAL) {
    lastMqttPublish = millis();
    publishTelemetry();
  }
}
