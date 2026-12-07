"""Pont MQTT <-> ML. Tourne sur le PC qui héberge Mosquitto.

  python mqtt_bridge.py --host 192.168.1.100              # le ML pilote la clim
  python mqtt_bridge.py --host 192.168.1.100 --log-only   # enregistre seulement

--log-only : aucune commande envoyée ; on enregistre les mesures + le mode
choisi (manual=1 si l'habitant a forcé un mode) dans mesures_reel.csv.
"""
import argparse, csv, json, os, time
from datetime import datetime
from predict import predict

TOPIC_TELEMETRY, TOPIC_COMMAND = "smartac/telemetry", "smartac/command"
CONFIRM = 3   # même prédiction 3 fois de suite avant d'envoyer (anti-clignotement)
COLS = ["ts", "T", "H", "lux", "co2", "presence", "idle_min", "hour", "mode", "manual"]


class State:
    last_presence = None      # instant de la dernière présence vue
    last_sent = None
    candidate, count = None, 0


def to_features(msg, st, now=None):
    """JSON du firmware -> dict de features, ou None si une mesure est invalide."""
    now = now or time.time()
    T, H = msg.get("temperature", -999), msg.get("humidity", -999)
    lux, co2 = msg.get("light_lux", -1), msg.get("co2_ppm", -1)
    if T <= -900 or H <= -900 or lux < 0 or co2 < 0:     # valeurs 'invalides' du firmware
        return None
    pres = bool(msg.get("presence", False))
    if pres:
        st.last_presence = now
    idle = 0 if pres else (999 if st.last_presence is None
                           else int((now - st.last_presence) / 60))
    return dict(T=T, H=H, lux=lux, co2=co2, presence=int(pres), idle_min=idle,
                hour=datetime.fromtimestamp(now).hour)


def decide_command(msg, st):
    """Retourne la commande à publier (ou None). 'AUTO' = rendre la main au firmware."""
    f = to_features(msg, st)
    if f is None:
        return "AUTO"                                     # capteur en panne -> règles du firmware
    mode, _ = predict(**f)
    st.candidate, st.count = (mode, st.count + 1) if mode == st.candidate else (mode, 1)
    if st.count >= CONFIRM and mode != st.last_sent:
        st.last_sent = mode
        return mode
    return None


def main():
    import paho.mqtt.client as mqtt
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", required=True)
    ap.add_argument("--port", type=int, default=1883)
    ap.add_argument("--log-only", action="store_true")
    a = ap.parse_args()
    st = State()

    def on_message(c, _, m):
        msg = json.loads(m.payload)
        if a.log_only:
            f = to_features(msg, st)
            if f and msg.get("ac_mode") not in (None, "UNKNOWN"):
                new = not os.path.exists("mesures_reel.csv")
                with open("mesures_reel.csv", "a", newline="") as fh:
                    w = csv.writer(fh)
                    if new: w.writerow(COLS)
                    w.writerow([int(time.time()), f["T"], f["H"], f["lux"], f["co2"],
                                f["presence"], f["idle_min"], f["hour"],
                                msg["ac_mode"], int(msg.get("manual_control", False))])
            return
        cmd = decide_command(msg, st)
        if cmd:
            print(f"[ML] -> {cmd}")
            c.publish(TOPIC_COMMAND, cmd)

    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    c.on_message = on_message
    c.connect(a.host, a.port)
    c.subscribe(TOPIC_TELEMETRY)
    print("Pont démarré (", "log seul" if a.log_only else "pilotage ML", ")")
    c.loop_forever()


if __name__ == "__main__":
    main()
