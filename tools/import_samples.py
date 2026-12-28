"""One-off importer: turns docs/samples (*.doc, *.docx) into resources/seed/*.
Usage: pip install olefile && python tools/import_samples.py
Only needed to regenerate the seed; the app itself never runs this."""
import collections, concurrent.futures, datetime, glob, json, os, re, sys, unicodedata, zipfile
import xml.etree.ElementTree as ET
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import docparse
SRC, OUT = os.path.join(ROOT, 'docs', 'samples'), os.path.join(ROOT, 'resources', 'seed')
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
ACTIVE_SINCE = '2025-01-01'          # dishes not used since then are seeded as archived
NOT_A_DAILY_MENU = {'MENU'}          # the a-la-carte price list
# docs/import.json lists early files with bare Italian dish names, one per line, and files whose name does not give the right day
SPECIAL = json.load(open(os.path.join(ROOT, 'docs', 'import.json'), encoding='utf8')); ITALIAN_ONLY, DATE_FIX = set(SPECIAL['italian_only']), SPECIAL['dates']
CYR = dict(zip('асеорхуіАВСЕНКМОРТХ', 'aceopxyiABCEHKMOPTX'))
MON = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split()
DAY = 'lunedi martedi mercoledi giovedi venerdi sabato domenica'.split()

def norm(t):
    t = unicodedata.normalize('NFC', t.replace('\ufffc', '').replace('\u00a0', ' '))
    t = ''.join(CYR.get(c, c) for c in t)
    return re.sub(r'\s+', ' ', re.sub("['‘`´]", '’', t)).strip()
def plain(s):
    s = unicodedata.normalize('NFD', s.lower())
    return ''.join(c for c in s if not unicodedata.combining(c)).replace('’', '')
def key(s): return re.sub(r'[^a-z0-9ß]+', ' ', plain(s)).strip()

def read_docx(f):
    out = []
    for p in ET.fromstring(zipfile.ZipFile(f).read('word/document.xml')).iter(W + 'p'):
        t = ''; b = i = n = 0; sz = None
        for r in p.iter(W + 'r'):
            rp = r.find(W + 'rPr')
            on = lambda tag: rp is not None and rp.find(W + tag) is not None and rp.find(W + tag).get(W + 'val') not in ('0', 'false')
            if sz is None and rp is not None and rp.find(W + 'sz') is not None: sz = int(rp.find(W + 'sz').get(W + 'val'))
            for c in r:
                if c.tag == W + 't': s = c.text or ''; t += s; k = len(s.strip()); n += k; b += k * on('b'); i += k * on('i')
                elif c.tag in (W + 'br', W + 'tab'): t += ' '
        out.append((norm(t), b / n if n else 0, i / n if n else 0, sz))
    return out
def read_doc(f):
    out = []
    for p in docparse.parse(f)['paras']:
        n = sum(len(t.strip()) for t, _ in p['runs'])
        g = lambda q: sum(len(t.strip()) for t, c in p['runs'] if c.get(q)) / n if n else 0
        out.append((norm(''.join(t for t, _ in p['runs'])), g('b'), g('i'), p['runs'][0][1].get('sz') if p['runs'] else None))
    return out

def group(lines, italian_only):
    """lines: (format, text, blank_before); Italian is plain, English italic, German bold."""
    gs = []
    for n, (f, t, blank) in enumerate(lines):
        g = gs[-1] if gs else None
        starts = n + 1 < len(lines) and lines[n + 1][0] == 'i' and not lines[n + 1][2]   # followed by its English line
        new = g is None or italian_only or (f == 'n' and (blank or starts or any(x != 'n' for x, _ in g) or len(g) >= 3))
        if new: gs.append([(f, t)])
        else: g.append((f, t))
    out = []
    for g in gs:
        it, rest = g[0][1], g[1:]
        en = ' '.join(t for f, t in rest if f == 'i'); de = ' '.join(t for f, t in rest if f == 'b')
        for t in (t for f, t in rest if f == 'n'):
            if not en: en = t
            elif not de: de = t
            else: raise ValueError(g)
        out.append((it, en, de))
    return out

def parse(name, ps, notes):
    m = re.search(r'(\d\d)\.(\d\d)\.(\d\d)', name); stamp = m[0]
    fd = datetime.date.fromisoformat(DATE_FIX[name]) if name in DATE_FIX else datetime.date(2000 + int(m[1]), int(m[2]), int(m[3]))
    hd = None; hd_ok = False; state = 'head'; secs = []; dessert = None; blank = True
    for t, b, i, sz in ps:
        if not t: blank = True; continue
        s = plain(t); w = s.split()[0]
        if state == 'head':
            if s.startswith('menu'): continue
            if w in DAY:
                x = re.match(r'\w+ (\d+) (\w+) ?(\d{4})?', s)
                hd = datetime.date(int(x[3] or fd.year), MON.index(x[2]) + 1, int(x[1])); hd_ok = hd.weekday() == DAY.index(w); continue
            if s.startswith('cena'): state = 'body'; continue
        if re.match(r'(primi|secondi)\b', s) and (sz == 44 or len(s) < 45): secs.append([w, []]); blank = True; state = 'body'; continue
        if s.startswith('camera'): continue
        if s == 'dessert': dessert = []; continue
        if dessert is not None: dessert.append(t); continue
        if not secs: secs.append([None, []])
        secs[-1][1].append(('b' if b > .5 else 'i' if i > .5 else 'n', t, blank)); blank = False
    secs = [[k, group(l, stamp in ITALIAN_ONLY)] for k, l in secs]
    ny = 'CAPODANNO' in name
    if secs[0][0] is None:
        d = secs[0][1]
        secs = [['antipasti', d[:1]], ['primi', d[1:2]], ['secondi', d[2:]]] if ny else [['primi', d[:2]], ['secondi', d[2:]]]
    if dessert: secs.append(['dessert', [(t, '', '') for t in dessert]])
    return dict(name=name, date=fd, hd=hd, hd_ok=hd_ok, type='capodanno' if ny else 'normale', secs=secs)

def read(f): return read_docx(f) if f.endswith('.docx') else read_doc(f)

def main():
    todo = [f for f in glob.glob(os.path.join(SRC, '*.doc*')) if os.path.splitext(os.path.basename(f))[0] not in NOT_A_DAILY_MENU]
    with concurrent.futures.ProcessPoolExecutor(max_workers=max(1, min(6, (os.cpu_count() or 2) // 2))) as ex:
        files = {os.path.basename(f): (os.path.splitext(os.path.basename(f))[0], ps) for f, ps in zip(todo, ex.map(read, todo, chunksize=40))}
    recs = []
    for fn, (n, ps) in sorted(files.items()):
        r = parse(n, ps, None); r['file'] = fn; recs.append(r)
    stamped = {r['date'] for r in recs}
    moved = 0
    for r in recs:
        r['note'] = f"Imported from the file “{r['file']}”, whose name carries another date." if r['name'] in DATE_FIX else ''
        if r['hd'] and r['hd'] != r['date']:
            # A later, valid header that no other file claims: written ahead under the wrong name.
            # Everything else is a copied file whose header was not updated: trust the file name.
            if r['hd_ok'] and r['hd'] > r['date'] and r['hd'] not in stamped:
                r['note'] = f"File is named {r['date'].isoformat()}; the printed date {r['hd'].isoformat()} was used."; r['date'] = r['hd']; moved += 1
            else: r['note'] = f"The printed header says {r['hd'].isoformat()}; the date in the file name was used."
        rest = re.sub(r'^MENU \d\d\.\d\d\.\d\d', '', r['name']).replace('(MM)', '').replace('CAPODANNO', '')
        r['label'] = re.sub(r'\s+', ' ', re.sub(r'\((\d)\)', r'\1', rest).replace('-', ' ')).strip().capitalize()
    recs.sort(key=lambda r: (r['date'], r['label'], r['file']))

    dish = {}
    for r in recs:
        for sec, items in r['secs']:
            if sec == 'dessert': continue
            for it, en, de in items: dish.setdefault((sec, key(it)), []).append((r['date'].isoformat(), it, en, de))
    dishes = []; ids = {}
    for (sec, k), uses in sorted(dish.items()):
        recent = uses[-15:]
        # most frequent recent wording, so one-off slips do not win
        pick = lambda i, src: (collections.Counter(u[i] for u in src if u[i]).most_common(1) or [('', 0)])[0][0]
        ids[(sec, k)] = len(dishes) + 1
        dishes.append(dict(id=len(dishes) + 1, course=sec, it=pick(1, recent), en=pick(2, recent) or pick(2, uses), de=pick(3, recent) or pick(3, uses), archived=int(uses[-1][0] < ACTIVE_SINCE)))
    menus = []
    for r in recs:
        ss = []
        for sec, items in r['secs']:
            out = []
            for it, en, de in items:
                i = ids.get((sec, key(it))); d = dishes[i - 1] if i else None
                out.append(i if d and (d['it'], d['en'], d['de']) == (it, en, de) else [i, it, en, de])
            ss.append([sec, out])
        menus.append(dict(date=r['date'].isoformat(), type=r['type'], label=r['label'], note=r['note'], file=r['file'], sections=ss))
    os.makedirs(OUT, exist_ok=True)
    for f, x in (('seed.json', dict(dishes=dishes)), ('history.json', menus)):
        with open(os.path.join(OUT, f), 'w', encoding='utf8', newline='\n') as o: json.dump(x, o, ensure_ascii=False, separators=(',', ':'))

    sys.stdout.reconfigure(encoding='utf8')
    act = [d for d in dishes if not d['archived']]
    print(len(files), 'files ->', len(menus), 'menus,', len(dishes), 'dishes,', len(act), 'active; date notes', sum(bool(m['note']) for m in menus), 'moved to header date', moved)
    print('active by course', collections.Counter(d['course'] for d in act), 'incomplete active:', [d for d in act if not (d['en'] and d['de'])])
    print('shapes', collections.Counter(tuple((s, len(i)) for s, i in m['sections'] if s != 'dessert') for m in menus).most_common())
    print('labels', collections.Counter(m['label'] for m in menus))

if __name__ == '__main__': main()
