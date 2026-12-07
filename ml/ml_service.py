"""Small JSON stdin/stdout service for predictions from the Node API."""
import json
import os
import sys
from pathlib import Path
import joblib
import pandas as pd
from common import FEATURES, add_features, firmware_decision

MODEL_PATH = Path(__file__).resolve().parent / "clim_model.joblib"


def predict(payload):
    T = float(payload.get("T", 0))
    H = float(payload.get("H", 0))
    lux = float(payload.get("lux", 0))
    co2 = float(payload.get("co2", 0))
    presence = int(payload.get("presence", 0))
    idle_min = float(payload.get("idle_min", 999))
    hour = float(payload.get("hour", 0))
    fallback = firmware_decision(T, H, idle_min)
    if not MODEL_PATH.exists():
        return {"mode": fallback, "source": "fallback-no-model", "confidence": None, "firmware_mode": fallback}
    try:
        clf = joblib.load(MODEL_PATH)
        row = add_features(pd.DataFrame([{"T": T, "H": H, "lux": lux, "co2": co2, "presence": presence, "idle_min": idle_min, "hour": hour}]))[FEATURES]
        mode = str(clf.predict(row)[0])
        confidence = float(max(clf.predict_proba(row)[0])) if hasattr(clf, "predict_proba") else None
        return {"mode": mode, "source": "ml", "confidence": confidence, "firmware_mode": fallback}
    except Exception as exc:
        return {"mode": fallback, "source": "fallback-error", "confidence": None, "firmware_mode": fallback, "error": str(exc)}


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "predict"
    payload = json.loads(sys.stdin.read() or "{}")
    if command == "predict":
        print(json.dumps(predict(payload)))
    else:
        print(json.dumps({"error": f"Unknown command: {command}"}))
