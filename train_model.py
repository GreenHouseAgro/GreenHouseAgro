"""Entraîne le Random Forest (mode), évalue et sauvegarde.
Usage : python train_model.py [--data mesures.csv]"""
import argparse
import joblib
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import classification_report, confusion_matrix, ConfusionMatrixDisplay
from sklearn.model_selection import train_test_split
from common import FEATURES, MODES, add_features

ap = argparse.ArgumentParser()
ap.add_argument("--data", default="mesures.csv")
args = ap.parse_args()

df = add_features(pd.read_csv(args.data))
X, y = df[FEATURES], df["mode"]
# Les corrections manuelles réelles (colonne 'manual') comptent 5 fois plus.
w = df["manual"].map({1: 5.0, 0: 1.0}).fillna(1.0) if "manual" in df else pd.Series(1.0, index=df.index)

Xtr, Xte, ytr, yte, wtr, _ = train_test_split(X, y, w, test_size=.2, stratify=y, random_state=0)
clf = RandomForestClassifier(n_estimators=20, max_depth=6, class_weight="balanced",
                             random_state=0).fit(Xtr, ytr, sample_weight=wtr)
pred = clf.predict(Xte)
print(classification_report(yte, pred, labels=MODES, digits=3))

fig, ax = plt.subplots(1, 2, figsize=(11, 4.2))
ConfusionMatrixDisplay(confusion_matrix(yte, pred, labels=MODES), display_labels=MODES
                       ).plot(ax=ax[0], colorbar=False, cmap="Blues")
ax[0].set_title("Matrice de confusion")
imp = pd.Series(clf.feature_importances_, index=FEATURES).sort_values()
imp.plot.barh(ax=ax[1], color="#1D9E75")
ax[1].set_title("Importance des variables")
plt.tight_layout()
plt.savefig("resultats.png", dpi=140)
print(imp.sort_values(ascending=False).round(3).to_string())

joblib.dump(clf, "clim_model.joblib")
print("Modèle sauvegardé : clim_model.joblib")
