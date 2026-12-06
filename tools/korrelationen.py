"""Check the proposed Korrelationen pairs on exported activity data.

Usage: python3 tools/korrelationen.py <garmin-daten.json | demo> [--sport run]
Unit: calendar week (Mon). Driver = mean of the WIN weeks up to week t; outcome = change of the
outcome between the H weeks after t and the H weeks up to t (so the outcome is a change, not a level).
Significance: circular-shift test (keeps the autocorrelation of overlapping windows), Spearman.
"""
from __future__ import annotations

import json
import sys
import warnings

warnings.filterwarnings("ignore")

import numpy as np
import pandas as pd
from scipy import stats

RNG = np.random.default_rng(7)
N_PERM = 2000


# ---------- loading ----------
def find_activities(node, out):
    if isinstance(node, dict):
        if "sport" in node and "start" in node and "avg_hr" in node:
            out.append(node)
            return
        for v in node.values():
            find_activities(v, out)
    elif isinstance(node, list):
        for v in node:
            find_activities(v, out)


def find_zones(node):
    if isinstance(node, dict):
        if "run" in node and isinstance(node.get("run"), dict) and "floors" in node["run"]:
            return node
        for v in node.values():
            z = find_zones(v)
            if z:
                return z
    elif isinstance(node, list):
        for v in node:
            z = find_zones(v)
            if z:
                return z
    return None


def load(arg):
    if arg == "demo":
        sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parents[1]))
        from app.demo_data import DEMO_HR_ZONES, generate_activities
        return generate_activities(), DEMO_HR_ZONES
    with open(arg) as f:
        data = json.load(f)
    acts = []
    find_activities(data, acts)
    seen, uniq = set(), []
    for a in acts:
        if a.get("id") not in seen:
            seen.add(a.get("id"))
            uniq.append(a)
    return uniq, find_zones(data)


# ---------- helpers ----------
def spearman(x, y):
    m = np.isfinite(x) & np.isfinite(y)
    if m.sum() < 8:
        return np.nan, int(m.sum())
    return stats.spearmanr(x[m], y[m]).statistic, int(m.sum())


def shift_test(x, y, r_obs, min_shift=8):
    """p-value: share of circular shifts of y with |r| >= |r_obs|."""
    n = len(y)
    if not np.isfinite(r_obs) or n < 2 * min_shift + 8:
        return np.nan
    shifts = RNG.integers(min_shift, n - min_shift, N_PERM)
    hits = 0
    for s in shifts:
        r, _ = spearman(x, np.roll(y, s))
        hits += np.isfinite(r) and abs(r) >= abs(r_obs)
    return (hits + 1) / (N_PERM + 1)


def partial_spearman(x, y, z):
    m = np.isfinite(x) & np.isfinite(y) & np.isfinite(z)
    if m.sum() < 10:
        return np.nan
    rx, ry, rz = (stats.rankdata(v[m]) for v in (x, y, z))
    res = lambda a: a - np.polyval(np.polyfit(rz, a, 1), rz)
    return stats.pearsonr(res(rx), res(ry)).statistic


def effective_n(n, win, h):
    # overlapping windows: roughly one independent point per max(win, 2h) weeks
    return n / max(1, max(win, 2 * h) / 2)


# ---------- weekly tables ----------
def frame(acts):
    df = pd.DataFrame(acts)
    df["t"] = pd.to_datetime(df["start"])
    df["week"] = df["t"].dt.to_period("W-SUN").dt.start_time
    for c in ("distance_km", "duration_min", "avg_hr", "training_load", "pace_min_km", "gap_min_km", "speed_kmh", "pace_min_100m"):
        if c not in df:
            df[c] = np.nan
    df["zones"] = df.get("zone_s", pd.Series([None] * len(df)))
    return df.sort_values("t").reset_index(drop=True)


def band_for(df_s, zones, sport):
    if zones and sport in zones and len(zones[sport].get("floors", [])) >= 3:
        f = zones[sport]["floors"]
        return f[1], f[2], "Z2"
    hr = df_s["avg_hr"].dropna().sort_values().values
    return np.quantile(hr, 0.3), np.quantile(hr, 0.6) + 1, "30-60 %"


def speed_mpm(df_s, sport):
    if sport == "run":
        pace = df_s["gap_min_km"].fillna(df_s["pace_min_km"])
        return 1000 / pace
    if sport == "bike":
        return df_s["speed_kmh"] * 1000 / 60
    return 100 / df_s["pace_min_100m"]


def weekly(df, sport, zones):
    s = df[df["sport"] == sport].copy()
    weeks = pd.date_range(df["week"].min(), df["week"].max(), freq="W-MON")
    s["mpm"] = speed_mpm(s, sport)
    s["ef"] = s["mpm"] / s["avg_hr"]
    lo, hi, band = band_for(s, zones, sport)
    z2 = s[(s["avg_hr"] >= lo) & (s["avg_hr"] < hi)]

    def share(z, idx):
        arr = [v for v in z if isinstance(v, list) and len(v) == 5]
        if not arr:
            return np.nan
        tot = np.sum(arr, axis=0)
        return tot[idx].sum() / tot.sum() if tot.sum() else np.nan

    g = s.groupby("week")
    w = pd.DataFrame(index=weeks)
    w["km"] = g["distance_km"].sum()
    w["hours"] = g["duration_min"].sum() / 60
    w["sessions"] = g.size()
    w["longest"] = g["distance_km"].max()
    w["load"] = g["training_load"].sum(min_count=1)
    w["easy"] = g["zones"].apply(lambda z: share(z, [0, 1]))
    w["hard"] = g["zones"].apply(lambda z: share(z, [3, 4]))
    for c in ("km", "hours", "sessions", "longest", "load"):
        w[c] = w[c].fillna(0)
    w["active"] = (w["sessions"] > 0).astype(float)
    # outcome sums so H-week windows are weighted by activities, not by weeks
    zg = z2.groupby("week")
    w["z2_sum"], w["z2_n"] = zg["mpm"].sum(), zg.size()
    eg = s.groupby("week")
    w["ef_sum"], w["ef_n"] = eg["ef"].sum(), eg["ef"].count()
    # HR at given speed: residual of HR ~ speed over all activities of the sport
    ok = s[["mpm", "avg_hr"]].dropna()
    if len(ok) > 20:
        k = np.polyfit(ok["mpm"], ok["avg_hr"], 1)
        s["hr_res"] = s["avg_hr"] - np.polyval(k, s["mpm"])
        w["hrres_sum"], w["hrres_n"] = s.groupby("week")["hr_res"].sum(), s.groupby("week")["hr_res"].count()
    w = w.fillna({c: 0 for c in w.columns if c.endswith(("_sum", "_n"))})
    return w, s, (lo, hi, band)


def window_mean(w, col, win):
    return w[col].rolling(win, min_periods=max(2, win // 2)).mean()


def outcome_change(w, base, h, min_n=2):
    """mean over weeks t+1..t+h minus mean over t-h+1..t, from per-week sums and counts."""
    s, n = w[f"{base}_sum"], w[f"{base}_n"]
    past_s, past_n = s.rolling(h).sum(), n.rolling(h).sum()
    fut_s, fut_n = past_s.shift(-h), past_n.shift(-h)
    past = (past_s / past_n).where(past_n >= min_n)
    fut = (fut_s / fut_n).where(fut_n >= min_n)
    return fut - past


def longest_break(w, win):
    gaps = []
    run = 0
    for a in w["active"].values:
        run = 0 if a else run + 1
        gaps.append(run)
    return pd.Series(gaps, index=w.index).rolling(win).max()


# ---------- pairs ----------
def test_pair(name, x, y, win, h, extra=None):
    x, y = np.asarray(x, float), np.asarray(y, float)
    r, n = spearman(x, y)
    p = shift_test(x, y, r)
    row = {"pair": name, "r": r, "n": n, "n_eff": round(effective_n(n, win, h)), "p": p}
    if extra:
        row.update(extra)
    return row


def analyse(acts, zones, sport="run", win=6, h=4):
    df = frame(acts)
    w, s, band = weekly(df, sport, zones)
    rows = []
    z2 = outcome_change(w, "z2", h)
    ef = outcome_change(w, "ef", h)
    km, hours, sess = (window_mean(w, c, win) for c in ("km", "hours", "sessions"))
    for out_name, y in (("Z2-Tempo", z2), ("Meter je Herzschlag", ef)):
        rows.append(test_pair(f"1 km/Woche -> {out_name}", km, y, win, h,
                              {"partial|hours": partial_spearman(km.values, y.values, hours.values)}))
        rows.append(test_pair(f"1 Stunden/Woche -> {out_name}", hours, y, win, h,
                              {"partial|km": partial_spearman(hours.values, y.values, km.values)}))
        rows.append(test_pair(f"1 Einheiten/Woche -> {out_name}", sess, y, win, h,
                              {"partial|km": partial_spearman(sess.values, y.values, km.values)}))
        easy = w["easy"].rolling(win, min_periods=2).mean()
        hard = w["hard"].rolling(win, min_periods=2).mean()
        rows.append(test_pair(f"2 Anteil locker -> {out_name}", easy, y, win, h,
                              {"partial|km": partial_spearman(easy.values, y.values, km.values)}))
        rows.append(test_pair(f"2 Anteil hart -> {out_name}", hard, y, win, h,
                              {"partial|km": partial_spearman(hard.values, y.values, km.values)}))
        longest = w["longest"].rolling(win).max()
        rows.append(test_pair(f"3 Laengste Einheit -> {out_name}", longest, y, win, h,
                              {"partial|km": partial_spearman(longest.values, y.values, km.values)}))
        active = w["active"].rolling(win).mean()
        brk = longest_break(w, win)
        rows.append(test_pair(f"4 aktive Wochen -> {out_name}", active, y, win, h))
        rows.append(test_pair(f"4 laengste Pause -> {out_name}", brk, y, win, h))
    # 5 load jump -> HR at same speed next week(s)
    if "hrres_sum" in w:
        load = w["load"] if w["load"].sum() > 0 else w["hours"]
        acwr = load / load.shift(1).rolling(4, min_periods=3).mean()
        acwr = acwr.replace([np.inf, -np.inf], np.nan)
        hr_next = outcome_change(w, "hrres", 1, min_n=1)
        rows.append(test_pair("5 Belastungssprung -> HF bei gleichem Tempo (Folgewoche)", acwr, hr_next, 5, 1))
    # 6 rest days before an activity -> its EF, detrended by 8-week rolling median
    all_t = df.sort_values("t")
    gap = all_t["t"].diff().dt.total_seconds() / 86400
    s = s.join(gap.rename("gap_days"))
    s["ef_detr"] = s["ef"] - s.set_index("t")["ef"].rolling("56D", min_periods=3).median().values
    x6 = s["gap_days"].clip(upper=7).values
    y6 = s["ef_detr"].values
    r6, n6 = spearman(x6, y6)
    perm = [spearman(x6, RNG.permutation(y6))[0] for _ in range(N_PERM)]
    p6 = (np.sum(np.abs(perm) >= abs(r6)) + 1) / (N_PERM + 1)
    rows.append({"pair": "6 Ruhetage davor -> Meter je Herzschlag (Einheit)", "r": r6, "n": n6, "n_eff": n6, "p": p6})
    return rows, w, band


def tri_pair(acts, zones, win=6, h=4):
    df = frame(acts)
    run_w, _, _ = weekly(df, "run", zones)
    if not (df["sport"] == "bike").any():
        return []
    bike_w, _, _ = weekly(df, "bike", zones)
    bike_h = window_mean(bike_w.reindex(run_w.index).fillna(0), "hours", win)
    run_km = window_mean(run_w, "km", win)
    rows = []
    for out_name, base in (("Lauf-Z2-Tempo", "z2"), ("Lauf-Meter je Herzschlag", "ef")):
        y = outcome_change(run_w, base, h)
        rows.append(test_pair(f"7 Radstunden -> {out_name}", bike_h, y, win, h,
                              {"partial|run km": partial_spearman(bike_h.values, y.values, run_km.values)}))
    return rows


def main():
    arg = sys.argv[1]
    sport = sys.argv[sys.argv.index("--sport") + 1] if "--sport" in sys.argv else "run"
    acts, zones = load(arg)
    df = frame(acts)
    print(f"{len(acts)} Aktivitaeten, {df['t'].min():%Y-%m-%d} bis {df['t'].max():%Y-%m-%d}, Sportarten: {df['sport'].value_counts().to_dict()}")
    for win, h in ((6, 4), (4, 4), (8, 4), (6, 6)):
        rows, w, band = analyse(acts, zones, sport, win, h)
        if sport == "run":
            rows += tri_pair(acts, zones, win, h)
        print(f"\n=== {sport}, Fenster {win} Wo, Horizont {h} Wo, Band {band[2]} {band[0]:.0f}-{band[1]:.0f} bpm ===")
        print(pd.DataFrame(rows).round(3).to_string(index=False))


if __name__ == "__main__":
    main()
