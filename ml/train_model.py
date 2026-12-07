"""Train, evaluate, and save the Random Forest model."""
import argparse
import json
from pathlib import Path
import joblib
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix
from sklearn.model_selection import train_test_split
from common import FEATURES, MODES, add_features


def train(data_path, model_path, result_path):
    df = add_features(pd.read_csv(data_path))
    X, y = df[FEATURES], df["mode"]
    weights = df["manual"].map({1: 5.0, 0: 1.0}).fillna(1.0) if "manual" in df else pd.Series(1.0, index=df.index)
    Xtr, Xte, ytr, yte, wtr, _ = train_test_split(X, y, weights, test_size=0.2, stratify=y, random_state=0)
    clf = RandomForestClassifier(n_estimators=80, max_depth=8, class_weight="balanced", random_state=0, n_jobs=-1)
    clf.fit(Xtr, ytr, sample_weight=wtr)
    pred = clf.predict(Xte)
    report = classification_report(yte, pred, labels=MODES, output_dict=True, zero_division=0)
    matrix = confusion_matrix(yte, pred, labels=MODES).tolist()
    importance = sorted(({"feature": name, "importance": float(value)} for name, value in zip(FEATURES, clf.feature_importances_)), key=lambda x: x["importance"], reverse=True)
    result = {"samples": int(len(df)), "train_samples": int(len(Xtr)), "test_samples": int(len(Xte)), "accuracy": float(accuracy_score(yte, pred)), "labels": MODES, "classification_report": report, "confusion_matrix": matrix, "feature_importance": importance}
    Path(model_path).parent.mkdir(parents=True, exist_ok=True)
    Path(result_path).parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(clf, model_path)
    Path(result_path).write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/mesures.csv")
    ap.add_argument("--model", default="clim_model.joblib")
    ap.add_argument("--result", default="data/evaluation.json")
    args = ap.parse_args()
    print(json.dumps(train(args.data, args.model, args.result)))
