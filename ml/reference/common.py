"""Fonctions communes, alignées sur le firmware Smart_AC_ESP32.ino."""
import numpy as np

# 'window' retiré : le firmware n'a pas de contact de fenêtre.
FEATURES = ["T", "H", "feels", "lux", "co2", "presence",
            "idle_min", "h_sin", "h_cos"]
MODES = ["OFF", "ECO", "COOL", "DRY"]
ABSENCE_MIN = 60  # ABSENCE_DELAY du firmware


def feels_like(T, H):
    """Température ressentie (Steadman)."""
    e = H / 100 * 6.105 * np.exp(17.27 * T / (237.7 + T))
    return T + 0.33 * e - 4.0


def add_features(df):
    df = df.copy()
    df["feels"] = feels_like(df["T"], df["H"])
    df["h_sin"] = np.sin(2 * np.pi * df["hour"] / 24)
    df["h_cos"] = np.cos(2 * np.pi * df["hour"] / 24)
    return df


def firmware_decision(T, H, idle_min):
    """Règles du firmware (calculateAutomaticMode), sans l'hystérésis.
    Sert à étiqueter les données simulées et de thermostat de secours."""
    if idle_min >= ABSENCE_MIN:
        return "OFF"
    if T >= 28.0:
        return "COOL"
    if T >= 24.0 and H >= 70.0:
        return "DRY"
    if T >= 25.0:
        return "ECO"
    return "OFF"
