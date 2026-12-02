"""Prédiction du mode + secours (règles du firmware)."""
import joblib
import pandas as pd
from common import FEATURES, add_features, firmware_decision

_clf = None


def predict(T, H, lux, co2, presence, idle_min, hour):
    """Retourne (mode, source). Si le modèle échoue : règles du firmware."""
    global _clf
    try:
        if _clf is None:
            _clf = joblib.load("clim_model.joblib")
        row = add_features(pd.DataFrame([dict(T=T, H=H, lux=lux, co2=co2,
              presence=presence, idle_min=idle_min, hour=hour)]))[FEATURES]
        return _clf.predict(row)[0], "ml"
    except Exception:
        return firmware_decision(T, H, idle_min), "fallback"


if __name__ == "__main__":
    tests = {
        "Pièce vide depuis 2 h":  dict(T=30, H=50, lux=9000, co2=450, presence=0, idle_min=120, hour=10),
        "Canicule, présence":     dict(T=33, H=40, lux=90000, co2=650, presence=1, idle_min=0, hour=15),
        "Air lourd, 26 °C":       dict(T=26, H=80, lux=3000, co2=600, presence=1, idle_min=0, hour=16),
        "Tiède, présence":        dict(T=25.5, H=50, lux=500, co2=700, presence=1, idle_min=0, hour=21),
        "Frais":                  dict(T=22, H=50, lux=300, co2=500, presence=1, idle_min=0, hour=20),
    }
    for k, v in tests.items():
        print(f"{k:24s} -> {predict(**v)}")
