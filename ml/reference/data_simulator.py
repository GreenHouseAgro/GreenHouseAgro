"""Simulateur : génère mesures.csv (même colonnes que les données réelles)."""
import argparse
import numpy as np
import pandas as pd
from common import firmware_decision, MODES


def simulate(n=20000, seed=42, label_noise=0.05):
    rng = np.random.default_rng(seed)
    hour = rng.integers(0, 24, n)
    day = np.clip(np.sin((hour - 6) / 12 * np.pi), 0, None)
    heat_wave = rng.random(n) < 0.25
    rainy = rng.random(n) < 0.20

    p_home = np.where((hour >= 18) | (hour < 8), 0.75, 0.35)
    present = rng.random(n) < p_home
    idle = np.where(present, 0, rng.integers(1, 240, n))
    people = np.where(present, rng.integers(1, 5, n), 0)

    T = rng.normal(25 + 5 * day + 6 * heat_wave + 0.8 * people - 4 * rainy, 2.5)
    H = np.clip(rng.normal(55, 15, n) + 25 * rainy, 25, 95)
    cloudy = rng.random(n) < 0.3
    lux = day * rng.uniform(20000, 100000, n) * np.where(cloudy, 0.15, 1)
    lux += np.where(present & (hour >= 18), rng.uniform(100, 500, n), 0)
    co2 = np.clip(420 + people * rng.uniform(150, 350, n) + rng.normal(0, 25, n), 400, 5000)

    df = pd.DataFrame({"T": T.round(1), "H": H.round(0), "lux": lux.round(0),
                       "co2": co2.round(0), "presence": present.astype(int),
                       "idle_min": idle, "hour": hour})
    df["mode"] = [firmware_decision(r.T, r.H, r.idle_min) for r in df.itertuples()]
    flip = rng.random(n) < label_noise   # corrections manuelles simulées
    df.loc[flip, "mode"] = rng.choice(MODES, flip.sum())
    return df


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("-n", type=int, default=20000)
    ap.add_argument("-o", default="mesures.csv")
    a = ap.parse_args()
    d = simulate(a.n)
    d.to_csv(a.o, index=False)
    print(f"{len(d)} lignes -> {a.o}")
    print(d["mode"].value_counts(normalize=True).round(3))
