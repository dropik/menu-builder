"""Writes resources/seed/corrections.json: spelling and grammar fixes for the imported dishes.

seed.json stays exactly as imported, so past menus keep the text they were printed with. The app applies the
corrections to the dishes afterwards (src-tauri/src/store.rs), also to data that was created before they existed.
"""
import json, os, re, sys

SEED = os.path.join(os.path.dirname(__file__), '..', 'resources', 'seed')
# (pattern, replacement), applied in order to every dish
RULES = {
    'it': [(r'\bFettucine\b', 'Fettuccine'), (r'\bParpardell[ei]\b', 'Pappardelle'), (r'\bpur[ée]\b', 'purè'), (r'\bragu\b', 'ragù'), (r'\bspatzle\b', 'spätzle'),
           (r'\bWurstel\b', 'Würstel'), (r'rostincken', 'rostinchen'), (r'fingerli', 'finferli'), (r'faggiolini', 'fagiolini'), (r'broccoli grigliate', 'broccoli grigliati'),
           (r'zucchini grigliate', 'zucchine grigliate'), (r'Toblachen\b', 'Toblacher'), (r'\bsalvie\b', 'salvia'), (r'^Fese di', 'Fesa di'), (r'\bai vino\b', 'al vino'),
           (r'^di trota', 'Filetto di trota'), (r'^Care di', 'Carré di'), (r'patatine fri$', 'patatine fritte'), (r'di Cervo\b', 'di cervo'), (r'^Gulash ?suppe$', 'Gulaschsuppe'), (r'\b([Gg])ulash\b', r'\1ulasch')],
    'en': [(r'\bchees\b', 'cheese'), (r'\btipical\b', 'typical'), (r'\bTinly\b', 'Thinly'), (r'zuchinis|\bzucchine\b', 'zucchini'), (r'\bsouce\b', 'sauce'), (r'\bPenette\b', 'Pennette'),
           (r'\bbeens\b', 'beans'), (r'\bbacked\b', 'baked'), (r'patatoes', 'potatoes'), (r'with with', 'with'), (r'\bsousage\b', 'sausage'), (r'\bpur[eè] of potatoes|potato purè', 'mashed potatoes'),
           (r'\bleafs\b', 'leaves'), (r'\bsauteed\b', 'sautéed'), (r'\bKnödles\b', 'Knödel'), (r'^Mushrooms soup', 'Mushroom soup'), (r'mushrooms risotto', 'mushroom risotto'),
           (r'Goulasch|\bGulash\b', 'Goulash'), (r'^Gulashsuppe$', 'Goulash soup'), (r'\bParpardell[ei]\b', 'Pappardelle'), (r'rostincken', 'rostinchen'), (r'Toblachen\b', 'Toblacher'),
           (r'\u200b', ''), (r'^Beat pork', 'Beaten pork'), (r'potatoes fri$', 'French fries')],
    'de': [(r'\bKnödeln (mit|in)\b', r'Knödel \1'), (r'\bPilz Risotto', 'Pilzrisotto'), (r'\bSteinpilzen Risotto', 'Steinpilzrisotto'), (r'\bSteinpilz Suppe', 'Steinpilzsuppe'), (r'Pilz-Kartoffeln Suppe', 'Pilz-Kartoffel-Suppe'),
           (r'(mit|und) gegrilltes Gemüse', r'\1 gegrilltem Gemüse'), (r'\bgeröstete? Kartoffeln', 'gerösteten Kartoffeln'), (r'\bgeröstete? Polenta', 'gerösteter Polenta'),
           (r'(mit|Pilzen und) geschmolzener\b', r'\1 geschmolzenem'), (r'\b(Puzzone|Tomino) Käse', r'\1-Käse'), (r'Puzzone di Moena-Käse', 'Puzzone-di-Moena-Käse'), (r'Cuore di Fassa Käse', 'Cuore-di-Fassa-Käse'),
           (r'^Lokale Käse', 'Lokaler Käse'), (r'Zuchinis', 'Zucchini'), (r'\bRagu\b', 'Ragù'), (r'Bolognese-Ragu\b', 'Bolognese-Ragù'), (r'Kartoffeln?puree', 'Kartoffelpüree'), (r'Monti Pallidi Sauce', 'Monti-Pallidi-Sauce'),
           (r'\bgrüne Bohnen', 'grünen Bohnen'), (r'\bgegrillte Zucchini', 'gegrillten Zucchini'), (r'gegrilltem Zucchini', 'gegrillter Zucchini'), (r'(mit|und) gegrillter Brokkoli', r'\1 gegrilltem Brokkoli'),
           (r'\b(gebraten|gekocht)e Kartoffeln', r'\1en Kartoffeln'), (r'rustikale Kartoffeln', 'rustikalen Kartoffeln'), (r'(mit .*) und Pilze$', r'\1 und Pilzen'), (r'^Polenta und Pilzen$', 'Polenta und Pilze'),
           (r'gemischter Salat', 'gemischtem Salat'), (r'\brostinchen', 'Rostinchen'), (r' and ', ' und '), (r'^Gegrillter Lucaneca', 'Gegrillte Lucaneca'), (r'\bMeranerwurst', 'Meraner Wurst'),
           (r'^Weißer Würstel', 'Weiße Würstel'), (r'\bParpardell[ei]\b', 'Pappardelle'), (r'Rotebeteknödel', 'Rote-Bete-Knödel'), (r'^Goulash\b', 'Gulasch')],
}
# Whole texts: wrong words, a dish missing from the German line, and translations stored under the wrong language
TEXTS = {
    133: dict(en='Soup of the day', de='Tagessuppe'),
    146: dict(de='Reh mit gebackenen Kartoffeln und Pilzen'),
    149: dict(en='Roe deer with roasted potatoes and blueberries'),
    162: dict(en='Rack of lamb with roasted potatoes and broccoli', de='Lammkarree mit Bratkartoffeln und Brokkoli'),
    313: dict(en='Beef stew', de='Rindergulasch'),
    320: dict(en='Rolls of cabbage and lucaneca paste "pastin"'),
    408: dict(en='Escalope in white wine with rostinchen', de='Escalope in Weißwein mit Rostinchen'),
    435: dict(de='Schweinekeule mit Bratkartoffeln und Gemüse'),
    437: dict(de='Schweinekeule mit rustikalen Kartoffeln und Gemüse'),
}

def main():
    sys.stdout.reconfigure(encoding='utf8')
    dishes = json.load(open(os.path.join(SEED, 'seed.json'), encoding='utf8'))['dishes']
    out = []
    for d in dishes:
        for lang, rules in RULES.items():
            new = d[lang]
            for a, b in rules: new = re.sub(a, b, new)
            new = TEXTS.get(d['id'], {}).get(lang, new)
            if new != d[lang]: out.append(dict(id=d['id'], lang=lang, old=d[lang], new=new))
    with open(os.path.join(SEED, 'corrections.json'), 'w', encoding='utf8', newline='\n') as f:
        f.write('[\n' + ',\n'.join(json.dumps(c, ensure_ascii=False) for c in out) + '\n]\n')
    names = {(d['course'], next((c['new'] for c in out if c['id'] == d['id'] and c['lang'] == 'it'), d['it']).lower()): [] for d in dishes}
    for d in dishes: names[(d['course'], next((c['new'] for c in out if c['id'] == d['id'] and c['lang'] == 'it'), d['it']).lower())].append((d['id'], d['archived']))
    active = {d['id'] for d in dishes if not d['archived']}
    for c in out: print('*' if c['id'] in active else ' ', c['id'], c['lang'], '|', c['old'], '->', c['new'])
    print(len(out), 'texts in', len({c['id'] for c in out}), 'dishes;', len({c['id'] for c in out} & active), 'current dishes')
    print('become the same dish:', [(k[1], v) for k, v in names.items() if len(v) > 1])

if __name__ == '__main__': main()
