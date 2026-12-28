"""Builds the seed Word templates from real sample menus (logo, fonts, spacing kept as they are)."""
import json, os, re, sys, zipfile
from xml.sax.saxutils import escape
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# docs/import.json names the menu to start from
BASE = os.path.join(ROOT, 'docs', 'samples', json.load(open(os.path.join(ROOT, 'docs', 'import.json'), encoding='utf8'))['template'])
OUT = os.path.join(ROOT, 'resources', 'seed')
z = zipfile.ZipFile(BASE); parts = {n: z.read(n) for n in z.namelist()}
doc = parts['word/document.xml'].decode('utf8')
head, body = doc[:doc.index('<w:body>') + 8], doc[doc.index('<w:body>') + 8:]
logo = re.match(r'<w:p .*?</w:p>', body, re.S)[0]
table = re.search(r'<w:tbl>.*?</w:tbl>', body, re.S)[0]
clean = lambda x: re.sub(r' w14:(paraId|textId)="\w+"| w:rsid\w*="\w+"', '', x)
logo, table = clean(logo), clean(table)

def p(text='', sz=32, b=0, i=0, u=0, spacing='', center=1, lang=''):
    r = ('<w:b/>' if b else '') + ('<w:i/>' if i else '') + f'<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>' + ('<w:u w:val="single"/>' if u else '') + (f'<w:lang w:val="{lang}"/>' if lang else '')
    run = f'<w:r><w:rPr>{r}</w:rPr><w:t xml:space="preserve">{escape(text)}</w:t></w:r>' if text else ''
    return f'<w:p><w:pPr>{f"<w:spacing {spacing}/>" if spacing else ""}{"<w:jc w:val=%scenter%s/>" % (chr(34), chr(34)) if center else ""}<w:rPr>{r}</w:rPr></w:pPr>{run}</w:p>'
def dishes(loop, tight=True):
    a = 'w:after="0" w:line="240" w:lineRule="auto"' if tight else ''; z_ = 'w:after="0"' if tight else ''
    return (p('{#%s}' % loop, spacing=a) + p('{it}', spacing=a, lang='it-IT') + p('{en}', i=1, spacing=a, lang='en-GB') + p('{de}', b=1, spacing=z_, lang='de-DE')
            + p('{gap}', b=1, i=1, spacing=z_) + p('{/%s}' % loop, spacing=a))
def sect(margins): return f'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar {margins} w:header="709" w:footer="709" w:gutter="0"/><w:cols w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr>'
DAILY = sect('w:top="851" w:right="1134" w:bottom="851" w:left="851"')
top = p('MENU', 28, b=1) + p('{date}', 28, b=1) + p('{title}', u=1)
H1, H2 = 'w:before="160"', 'w:before="240" w:after="240"'
tail = p(b=1, i=1, spacing='w:after="0"', center=0) + p('Dessert', b=1) + table + p(center=0)
normale = (logo + top + p('Primi / First Meal / Vorspeisen', 44, b=1, spacing=H1) + p(sz=18, spacing='w:after="0"') + dishes('primi')
           + p('Secondi / Main Dishes / Hauptgerichte', 44, b=1, spacing=H2) + dishes('secondi') + tail + DAILY)
# New Year: no course headings, one dish per course (layout read from an original one)
capodanno = (logo + p(b=1, center=0) * 2 + p('MENU', 28, b=1) + p('{date}', 28, b=1) + p(u=1) + p('{title}', u=1) + p()
             + dishes('antipasti', False) + p(i=1) + dishes('primi', False) + p(center=0) + dishes('secondi', False) + p(center=0) + p('Dessert')
             + sect('w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"'))
# Any structure: loops over whatever sections the menu type defines, headings included
universale = (logo + top + p('{#sections}', spacing='w:after="0"') + p('{heading}', 44, b=1, spacing=H2) + dishes('dishes') + p('{/sections}', spacing='w:after="0"') + tail + DAILY)

settings = re.sub(r'<w:rsids>.*?</w:rsids>|<w:savePreviewPicture/>|<w:proofState[^>]*/>|<w:attachedTemplate[^>]*/>', '', parts['word/settings.xml'].decode('utf8'), flags=re.S)
def write(name, title, content):
    q = dict(parts); q.pop('docProps/thumbnail.jpeg', None)
    q['word/settings.xml'] = settings.encode('utf8')
    q['_rels/.rels'] = re.sub(r'<Relationship [^>]*thumbnail[^>]*/>', '', q['_rels/.rels'].decode('utf8')).encode('utf8')
    core = re.sub(r'<dc:title>.*?</dc:title>', f'<dc:title>{title}</dc:title>', q['docProps/core.xml'].decode('utf8'))
    core = re.sub(r'<(dc:creator|cp:lastModifiedBy)>.*?</\1>', r'<\1></\1>', core); core = re.sub(r'<cp:lastPrinted>.*?</cp:lastPrinted>', '', core)
    q['docProps/core.xml'] = core.encode('utf8')
    q['docProps/app.xml'] = re.sub(r'(<TitlesOfParts>.*?<vt:lpstr>).*?(</vt:lpstr>)', r'\1Menu\2', q['docProps/app.xml'].decode('utf8')).encode('utf8')
    q['word/document.xml'] = (head + content + '</w:body></w:document>').encode('utf8')
    with zipfile.ZipFile(os.path.join(OUT, name), 'w', zipfile.ZIP_DEFLATED) as o:
        for n in ['[Content_Types].xml'] + [n for n in q if n != '[Content_Types].xml']: o.writestr(n, q[n])
    print(name, os.path.getsize(os.path.join(OUT, name)))
write('normale.docx', 'Menu', normale); write('capodanno.docx', 'Menu di Capodanno', capodanno); write('universale.docx', 'Menu', universale)
