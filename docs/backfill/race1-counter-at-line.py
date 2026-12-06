"""Readings for bin/dash-backfill.php: the bridge's injector count (calc_fuel_used_l) at each row's official crossing.

    python3 race1-counter-at-line.py <dir of bridge samples-*.csv> <sheet export.csv> > readings.json

The count is interpolated between the samples either side of the crossing (car clock = official + OFFSET_MS),
each within MAX_GAP_S, with no refuel between them; with one side only, that sample's count. Only counts the
bridge marked trusted (calc_fuel_trusted = 1) are kept, as the live ingest keeps only those.
"""
import bisect, csv, datetime as dt, glob, json, os, sys

OFFSET_MS = 6300   # the car's clock minus official timing's, from the laps paired with a tight crossing
MAX_GAP_S = 30.0

samples = []
for path in sorted(glob.glob(os.path.join(sys.argv[1], 'samples-*.csv'))):
    if os.path.getsize(path):
        for r in csv.DictReader(open(path, newline='')):
            if r.get('Utc') and r.get('calc_fuel_used_l'):
                samples.append((float(r['Utc']), float(r['calc_fuel_used_l']), int(float(r['calc_fuel_trusted'] or 0)), r['calc_fuel_refuels']))
samples.sort()
utc = [s[0] for s in samples]

out = []
for row in csv.DictReader(open(sys.argv[2], newline='')):
    if not row['official_crossed_utc']:
        continue
    cross = dt.datetime.strptime(row['official_crossed_utc'], '%Y-%m-%d %H:%M:%S.%f').replace(tzinfo=dt.timezone.utc).timestamp() * 1000 + OFFSET_MS
    i = bisect.bisect_left(utc, cross)
    a = samples[i - 1] if i > 0 and cross - samples[i - 1][0] <= MAX_GAP_S * 1000 else None
    b = samples[i] if i < len(samples) and samples[i][0] - cross <= MAX_GAP_S * 1000 else None
    if a and b and a[3] == b[3] and b[1] >= a[1]:
        used = a[1] + (b[1] - a[1]) * (cross - a[0]) / (b[0] - a[0]) if b[0] > a[0] else b[1]
        gap, trusted = max(cross - a[0], b[0] - cross), min(a[2], b[2])
    elif a or b:
        s = a or b
        used, gap, trusted = s[1], abs(cross - s[0]), s[2]
    else:
        continue
    if trusted == 1:
        out.append({'seq': int(row['seq']), 'dash_used_l': round(used, 2), 'estimated': gap > 3000, 'gap_s': round(gap / 1000, 1)})
json.dump(out, sys.stdout, indent=1)
