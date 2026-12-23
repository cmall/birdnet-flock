#!/usr/bin/env python3
"""Make the bird atlas: where each bird is through the year, and a few facts about it.

Writes src/collector/atlas/ (one small image per bird, and birds.json) and site/map-land.json.
The results are in the repository, so running this is only needed to cover another part of
the world or to take newer data. See README.md in this folder.
"""
import argparse, csv, hashlib, io, json, re, urllib.parse, urllib.request
from pathlib import Path
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
CACHE = HERE / 'cache'
UA = {'User-Agent': 'birdnet-flock atlas (https://github.com/cmall/birdnet-flock)'}
GEO = 'https://github.com/birdnet-team/geomodel/releases/download/v4.1/BirdNET%2B_Geomodel_V4.1_Global_17K'
NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/'
BBS = '/species/assess/north-american-breeding-bird-survey-bbs-in-canada/north-american-breeding-bird-survey-population-trends-annual-indices-data-version-2025/All_Toutes_Tendance_BBS_Trends_2025.csv'
FILES = {
    'model.onnx': GEO + '_FP32.onnx', 'labels.txt': GEO + '_Labels.txt',
    'countries.json': NE + 'ne_50m_admin_0_countries.geojson', 'states.json': NE + 'ne_50m_admin_1_states_provinces.geojson',
    'land.json': NE + 'ne_50m_land.geojson', 'lakes.json': NE + 'ne_50m_lakes.geojson',
    'elton.txt': 'https://ndownloader.figshare.com/files/5631081',
    'bbs.csv': 'https://data-donnees.az.ec.gc.ca/api/file?path=' + urllib.parse.quote(BBS, safe=''),
}

# The map: Lambert azimuthal equal-area, so a bird's range is never stretched. The same
# numbers are in birds.json for the site to place a house by.
R, LON0, LAT0 = 6371.0, -96.0, 25.0
CELL, X0, Y0, W, H = 75.0, -4800.0, 6450.0, 156, 198   # km; top-left corner; cells
WEEKS = 48
LEVELS = 15
SHEET = 8                                              # weeks per row in each bird's image


def fetch(name):
    p = CACHE / name
    if not p.exists():
        CACHE.mkdir(exist_ok=True)
        print('downloading', name)
        with urllib.request.urlopen(urllib.request.Request(FILES[name], headers=UA), timeout=600) as r:
            p.write_bytes(r.read())
    return p


def project(lon, lat):
    l, p, p0 = np.radians(np.asarray(lon) - LON0), np.radians(lat), np.radians(LAT0)
    k = np.sqrt(2 / np.maximum(1e-9, 1 + np.sin(p0) * np.sin(p) + np.cos(p0) * np.cos(p) * np.cos(l)))
    return R * k * np.cos(p) * np.sin(l), R * k * (np.cos(p0) * np.sin(p) - np.sin(p0) * np.cos(p) * np.cos(l))


def unproject(x, y):
    p0 = np.radians(LAT0)
    r = np.maximum(np.hypot(x, y), 1e-9)
    c = 2 * np.arcsin(np.clip(r / (2 * R), 0, 1))
    lat = np.arcsin(np.cos(c) * np.sin(p0) + y * np.sin(c) * np.cos(p0) / r)
    lon = np.radians(LON0) + np.arctan2(x * np.sin(c), r * np.cos(p0) * np.cos(c) - y * np.sin(p0) * np.sin(c))
    return np.degrees(lon), np.degrees(lat)


def rings(geometry):
    for poly in (geometry['coordinates'] if geometry['type'] == 'MultiPolygon' else [geometry['coordinates']]):
        yield poly


def americas(ring):
    a = np.asarray(ring, float)[:, :2]
    return a[:, 0].min() > -180.1 and a[:, 0].max() < -11 and a[:, 0].min() < -31


def densify(a, step=1.0):
    out = []
    for p, q in zip(a[:-1], a[1:]):
        n = max(1, int(np.ceil(np.abs(q - p).max() / step)))
        out += [p + (q - p) * i / n for i in range(n)]
    return np.array(out + [a[-1]])


def draw(mask, geometry, scale, value=255):
    d = ImageDraw.Draw(mask)
    for poly in rings(geometry):
        if not americas(poly[0]):
            continue
        for k, ring in enumerate(poly):
            x, y = project(*densify(np.asarray(ring, float)[:, :2]).T)
            d.polygon(list(zip((x - X0) / CELL * scale, (Y0 - y) / CELL * scale)), fill=value if k == 0 else 0)


def simplify(a, tol):
    """Douglas-Peucker."""
    if len(a) < 3:
        return a
    keep = np.zeros(len(a), bool); keep[[0, -1]] = True
    stack = [(0, len(a) - 1)]
    while stack:
        i, j = stack.pop()
        if j - i < 2:
            continue
        p, q = a[i], a[j]; d = q - p; n = np.hypot(*d)
        v = a[i + 1:j] - p
        dist = np.abs(d[0] * v[:, 1] - d[1] * v[:, 0]) / n if n else np.hypot(*v.T)
        m = int(dist.argmax())
        if dist[m] > tol:
            m += i + 1; keep[m] = True; stack += [(i, m), (m, j)]
    return a[keep]


# ---- names that have changed --------------------------------------------------------------

# BirdNET 2.4 name → the model's, where a bird has since been split or renamed.
MODEL_NAMES = {
    'Larus argentatus': ['Larus smithsonianus'], 'Numenius phaeopus': ['Numenius hudsonicus'], 'Tyto alba': ['Tyto furcata'],
    'Vireo gilvus': ['Vireo gilvus', 'Vireo swainsoni'],
    'Bubulcus ibis': ['Ardea ibis', 'Bubulcus ibis'], 'Setophaga petechia': ['Setophaga petechia', 'Setophaga aestiva'], 'Accipiter gentilis': ['Astur atricapillus'],
}
# Common name → the trait table's scientific name. Split birds share a diet with their old
# species but not always a weight, so these take the diet only.
SPLIT = {
    'Pacific Wren': 'Troglodytes troglodytes', 'Winter Wren': 'Troglodytes troglodytes', 'Northern Shrike': 'Lanius excubitor', "Wilson's Snipe": 'Gallinago gallinago',
    'Common Gallinule': 'Gallinula chloropus', 'Short-billed Gull': 'Larus canus', 'Sagebrush Sparrow': 'Amphispiza belli', 'Cackling Goose': 'Branta canadensis',
}
RENAMED = {"LeConte's Sparrow": "le conte's sparrow", 'Thick-billed Longspur': "mccown's longspur"}


# ---- names for parts of the map, in the words a family would use --------------------------

US = {
    'the US West Coast': 'WA OR CA', 'the US Southwest': 'AZ NM NV UT', 'the Rocky Mountain states': 'ID MT WY CO',
    'the US Midwest': 'ND SD NE KS MN IA MO WI IL IN MI OH', 'the southern US': 'TX OK AR LA MS AL GA FL SC NC TN KY VA WV',
    'the northeastern US': 'NY PA NJ CT RI MA VT NH ME MD DE DC', 'Alaska': 'AK',
}
CA = {'British Columbia': 'BC', 'the Canadian Prairies': 'AB SK MB', 'the Canadian North': 'YT NT NU', 'eastern Canada': 'ON QC NB NS PE NL'}
WORLD = {
    'Mexico': 'MEX', 'Central America': 'GTM BLZ HND SLV NIC CRI PAN', 'the Caribbean': 'CUB JAM HTI DOM PRI BHS TTO',
    'northern South America': 'COL VEN ECU GUY SUR PER BOL', 'Brazil': 'BRA', 'southern South America': 'ARG CHL URY PRY', 'Greenland': 'GRL',
}


def region_grid():
    names, grid = [], Image.new('L', (W * 4, H * 4))
    st = json.loads(fetch('states.json').read_text())['features']
    co = json.loads(fetch('countries.json').read_text())['features']
    def add(name, feats):
        names.append(name)
        for f in feats:
            draw(grid, f['geometry'], 4, len(names))
    for name, codes in WORLD.items():
        add(name, [f for f in co if f['properties']['ADM0_A3'] in codes.split()])
    for table, iso in ((US, 'US'), (CA, 'CA')):
        for name, codes in table.items():
            add(name, [f for f in st if f['properties']['iso_3166_2'] in {f'{iso}-{c}' for c in codes.split()}])
    big = np.asarray(grid).reshape(H, 4, W, 4).transpose(0, 2, 1, 3).reshape(H, W, 16)
    best = np.zeros((H, W), int); most = np.zeros((H, W), int)
    for k in range(1, len(names) + 1):
        n = (big == k).sum(2); better = n > most
        best[better] = k; most[better] = n[better]
    return names, best


def land_outline():
    """The coast, the big lakes and three borders, as whole-kilometre paths for the site to draw."""
    def paths(geoms, tol, smallest):
        out = []
        for g in geoms:
            for poly in rings(g):
                if not americas(poly[0]):
                    continue
                for ring in poly:
                    a = np.column_stack(project(*densify(np.asarray(ring, float)[:, :2]).T))
                    if a[:, 1].max() < Y0 - H * CELL or a[:, 1].min() > Y0 or a[:, 0].max() < X0 or a[:, 0].min() > X0 + W * CELL:
                        continue
                    area = abs(np.sum(a[:-1, 0] * a[1:, 1] - a[1:, 0] * a[:-1, 1])) / 2
                    if area < smallest:
                        continue
                    s = np.round(simplify(a, tol)).astype(int)
                    if len(s) > 3:
                        out.append(s.ravel().tolist())
        return out
    land = paths([f['geometry'] for f in json.loads(fetch('land.json').read_text())['features']], 7, 700)
    lakes = paths([f['geometry'] for f in json.loads(fetch('lakes.json').read_text())['features']], 6, 6000)
    places = {'Alaska': (-152, 65), 'Canada': (-108, 58), 'United States': (-98, 39.5), 'Mexico': (-103, 24.5), 'Caribbean': (-73, 16), 'Colombia': (-73, 4),
              'Peru': (-75, -10), 'Brazil': (-52, -9), 'Argentina': (-66, -36), 'Greenland': (-42, 73)}
    names = [[n, *(round(float(v)) for v in project(*at))] for n, at in places.items()]
    return {'credit': 'Made with Natural Earth', 'names': names, 'land': land, 'lakes': lakes}


# ---- facts --------------------------------------------------------------------------------

def population(names):
    """Long-term change from the Breeding Bird Survey: BC, else Canada, else the whole survey."""
    want = {'British Columbia': 0, 'Canada': 1, 'survey-wide': 2}
    where = {0: 'in British Columbia', 1: 'in Canada', 2: 'in Canada and the United States'}
    best = {}
    with open(fetch('bbs.csv'), encoding='utf-8-sig', errors='replace') as f:
        for r in csv.DictReader(f):
            key = 'survey-wide' if r['region_type_en'] == 'survey-wide' else r['region_en']
            if r['trend_period_en'] != 'Long-term' or key not in want or r['reliability_en'] == 'Low':
                continue
            name = re.sub(r'\s*\(.*\)$', '', r['species']).strip().lower()
            if name not in best or want[key] < best[name][0]:
                best[name] = (want[key], r)
    out = {}
    for sci, common in names.items():
        hit = best.get(common.lower())
        if not hit:
            continue
        k, r = hit
        down, up, pct = float(r['prob_decrease_diminution_0_percent']), float(r['prob_increase_augmentation_0_percent']), float(r['percent_ch_pourcentage'])
        out[sci] = {'where': where[k], 'since': int(r['from_de']), 'to': int(r['to_a']), 'percent': round(pct),
                    'direction': 'down' if down >= .95 and pct <= -10 else 'up' if up >= .95 and pct >= 10 else 'steady' if abs(pct) < 25 and float(r['prob_LC_PdC']) >= .5 else 'unclear'}
    return out


def traits(names):
    by_sci, by_common = {}, {}
    with open(fetch('elton.txt'), encoding='latin-1') as f:
        for r in csv.DictReader(f, delimiter='\t'):
            if r['Scientific']:
                by_sci[r['Scientific']] = r; by_common[r['English'].lower()] = r
    keys = {'Diet-Inv': 'insects', 'Diet-Vend': 'animals', 'Diet-Vect': 'reptiles', 'Diet-Vfish': 'fish', 'Diet-Vunk': 'animals', 'Diet-Scav': 'carrion',
            'Diet-Fruit': 'fruit', 'Diet-Nect': 'nectar', 'Diet-Seed': 'seeds', 'Diet-PlantO': 'plants'}
    out = {}
    for sci, common in names.items():
        split = by_sci.get(SPLIT.get(common))
        r = split or by_common.get(RENAMED.get(common)) or by_sci.get(sci) or by_common.get(common.lower()) or by_common.get(common.lower().replace('gray', 'grey'))
        if not r:
            continue
        diet = {}
        for col, food in keys.items():
            diet[food] = diet.get(food, 0) + int(float(r[col] or 0))
        t = {'diet': sorted(([f, n] for f, n in diet.items() if n > 0), key=lambda p: -p[1])}
        if not split and r['BodyMass-SpecLevel'] == '1' and float(r['BodyMass-Value']) > 0:
            t['grams'] = round(float(r['BodyMass-Value']), 1)
        out[sci] = t
    return out


def wikidata(names):
    """Conservation status, the French name and the eBird code (Wikidata, CC0)."""
    out, todo = {}, list(names)
    for i in range(0, len(todo), 120):
        values = ' '.join(json.dumps(s) for s in todo[i:i + 120])
        q = ('SELECT ?sci ?iucn ?ebird ?fr WHERE { VALUES ?sci {%s} ?i wdt:P225 ?sci . OPTIONAL{?i wdt:P141 ?s . ?s rdfs:label ?iucn FILTER(lang(?iucn)="en")} '
             'OPTIONAL{?i wdt:P3444 ?ebird} OPTIONAL{?i wdt:P1843 ?fr FILTER(lang(?fr)="fr")} }' % values)
        req = urllib.request.Request('https://query.wikidata.org/sparql', data=urllib.parse.urlencode({'query': q}).encode(), headers={**UA, 'Accept': 'application/sparql-results+json'})
        for b in json.load(urllib.request.urlopen(req, timeout=120))['results']['bindings']:
            e = out.setdefault(b['sci']['value'], {})
            for k in ('iucn', 'ebird', 'fr'):
                if k in b:
                    e.setdefault(k, b[k]['value'])
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--labels', required=True, help="labels.txt from a BirdNET-Pi: 'Scientific name_Common name' per line")
    ap.add_argument('--box', default='44,56,-133,-113', help='south,north,west,east: birds found here at any time of year are included')
    ap.add_argument('--min-score', type=float, default=0.1)
    a = ap.parse_args()

    geo = [l.rstrip('\n').split('\t') for l in open(fetch('labels.txt'), encoding='utf8')]
    by_sci = {g[1]: i for i, g in enumerate(geo)}
    by_common = {g[2].lower(): i for i, g in enumerate(geo)}
    birds = {}
    for line in open(a.labels, encoding='utf8'):
        sci, _, common = line.strip().partition('_')
        cols = [by_sci[g] for g in MODEL_NAMES.get(sci, [sci]) if g in by_sci]
        if not cols and common.lower() in by_common:
            cols = [by_common[common.lower()]]
        if cols:
            birds[sci] = (common, cols)

    session = ort.InferenceSession(str(fetch('model.onnx')))
    name = session.get_inputs()[0].name
    def scores(points, cols):
        out = np.concatenate([session.run(None, {name: points[i:i + 3000].astype('float32')})[0] for i in range(0, len(points), 3000)])
        return np.column_stack([out[:, c].max(1) for c in cols])

    s, n, w, e = map(float, a.box.split(','))
    la, lo = np.meshgrid(np.arange(s, n + .1, 1), np.arange(w, e + .1, 1.5))
    order = list(birds); cols = [birds[b][1] for b in order]
    peak = np.zeros(len(order))
    for week in range(1, WEEKS + 1, 3):
        peak = np.maximum(peak, scores(np.column_stack([la.ravel(), lo.ravel(), np.full(la.size, week)]), cols).max(0))
    order = [b for b, p in zip(order, peak) if p >= a.min_score]
    # The model also knows people, mammals and frogs; keep what the trait table knows as a bird.
    names = {b: birds[b][0] for b in order}
    trait = traits(names)
    order = [b for b in order if b in trait]; names = {b: names[b] for b in order}; cols = [birds[b][1] for b in order]
    print(len(order), 'birds')

    mask = Image.new('L', (W * 6, H * 6))
    for f in json.loads(fetch('land.json').read_text())['features']:
        draw(mask, f['geometry'], 6)
    share = np.asarray(mask, float).reshape(H, 6, W, 6).mean((1, 3)) / 255
    land = share > .12
    yy, xx = np.where(land)
    px, py = X0 + (xx + .5) * CELL, Y0 - (yy + .5) * CELL
    lon, lat = unproject(px, py)
    regions, region = region_grid()
    region = region[yy, xx]
    print(land.sum(), 'cells of land')

    # The slow part, kept week by week so an interrupted run picks up where it stopped.
    stamp = hashlib.sha1(json.dumps([order, len(yy), CELL, X0, Y0]).encode()).hexdigest()[:10]
    cube = np.zeros((WEEKS, len(yy), len(order)), 'float16')
    for week in range(WEEKS):
        kept = CACHE / f'scores-{stamp}-{week + 1:02d}.npy'
        if not kept.exists():
            np.save(kept, scores(np.column_stack([lat, lon, np.full(len(yy), week + 1)]), cols).astype('float16'))
        cube[week] = np.load(kept)

    out = ROOT / 'src/collector/atlas'; out.mkdir(parents=True, exist_ok=True)
    for old in out.glob('*.webp'):
        old.unlink()
    pop, wiki = population(names), wikidata(names)
    entries, size = {}, 0
    spread = gaussian_filter(land.astype(float), .8)
    norm, shore = np.maximum(spread, 1e-6), spread > .02
    for k, sci in enumerate(order):
        sheet = np.zeros((H * (WEEKS // SHEET), W * SHEET), 'uint8')
        where, track = [], []
        for week in range(WEEKS):
            v = cube[week, :, k].astype(float)
            g = np.zeros((H, W)); g[yy, xx] = v
            g = np.where(shore, gaussian_filter(g, .8) / norm, 0)          # smooth, and carried a little out to sea so the site can trim it to the real coast
            q = np.round(np.clip(g, 0, 1) * LEVELS).astype('uint8'); q[q < 1] = 0
            r, c = divmod(week, SHEET); sheet[r * H:(r + 1) * H, c * W:(c + 1) * W] = q * 17
            weight = np.where(v >= .15, v, 0) * share[yy, xx]; total = weight.sum()
            if total < 1:
                where.append([]); track.append(None); continue
            by = np.bincount(region, weight, len(regions) + 1)[1:] / total
            top = [int(i) for i in np.argsort(-by)[:3] if by[i] >= .17]
            where.append(top or [int(by.argmax())])
            cx, cy = (weight * px).sum() / total, (weight * py).sum() / total
            track.append([round(float(cx)), round(float(cy)), round(float((weight * lat).sum() / total), 1)])
        slug = re.sub(r'[^a-z0-9]+', '-', sci.lower()).strip('-')
        buf = io.BytesIO(); Image.fromarray(sheet).save(buf, 'WEBP', lossless=True, quality=100, method=4)
        (out / f'{slug}.webp').write_bytes(buf.getvalue()); size += len(buf.getvalue())
        entries[slug] = {**trait[sci], **({'population': pop[sci]} if sci in pop else {}), **wiki.get(sci, {}), 'where': where, 'track': track}
    meta = {'map': {'lon0': LON0, 'lat0': LAT0, 'radius': R, 'cell': CELL, 'x0': X0, 'y0': Y0, 'width': W, 'height': H, 'weeks': WEEKS, 'columns': SHEET, 'levels': LEVELS},
            'regions': regions, 'birds': entries}
    (out / 'birds.json').write_text(json.dumps(meta, ensure_ascii=False, separators=(',', ':')) + '\n')
    (ROOT / 'site/map-land.json').write_text(json.dumps(land_outline(), separators=(',', ':')) + '\n')
    print(f'{len(entries)} birds, maps {size / 1e6:.1f} MB, birds.json {(out / "birds.json").stat().st_size / 1e6:.2f} MB, land {(ROOT / "site/map-land.json").stat().st_size / 1e3:.0f} KB')
    print('with weight', sum('grams' in v for v in entries.values()), 'population', len(pop), 'status', sum('iucn' in v for v in entries.values()), 'ebird', sum('ebird' in v for v in entries.values()))


if __name__ == '__main__':
    main()
