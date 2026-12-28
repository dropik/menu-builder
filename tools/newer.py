"""Lists what the built app uses that is newer than macOS 10.13, according to the headers of the SDK.

Libraries: must be weak when 10.13 lacks them. Symbols: must be weak, and unused there. Methods: must be guarded in the code.
With a second file name, the methods that no class had in 10.13 are written there, for tests/old-mac.m.
"""
import os, re, subprocess, sys
from collections import defaultdict

app, only_newer, limit = *(sys.argv + ['', ''])[1:3], (10, 13)
run = lambda *a: subprocess.run(a, capture_output=True, text=True, errors='replace').stdout
sdk = os.environ.get('HEADERS') or run('xcrun', '--show-sdk-path').strip()
version = lambda s: tuple(int(x) for x in re.split(r'[._]', s))[:2]
since = re.compile(r'(?:macos|macosx|NS_AVAILABLE_MAC|NS_AVAILABLE|NS_CLASS_AVAILABLE_MAC|NS_ENUM_AVAILABLE_MAC)\s*\(\s*(\d+[._]\d+)')
names, methods, classes = defaultdict(set), defaultdict(set), defaultdict(set)

def read(text):
    """Takes a header apart at its semicolons; every expression here takes time in proportion to the text."""
    text = '\n'.join(l.split('//')[0] for l in text.splitlines())
    text = ''.join(p.split('*/', 1)[-1] if n else p for n, p in enumerate(text.split('/*')))
    text = '\n'.join(l for l in text.splitlines() if not l.lstrip().startswith('#'))
    # What a deprecated function names as its successor is no declaration of it
    text = re.sub(r'"[^"\n]*"', '""', text)
    # Some frameworks date a whole header at once
    whole = (11, 0) if 'UT_AVAILABLE_BEGIN' in text else (10, 0)
    since_class = whole
    for s in re.split(r'[;{}]|(@end)', text):
        if s is None: continue
        if s == '@end': since_class = whole; continue
        s = ' '.join(s.split())[-3000:]
        m = since.search(s)
        if not m and re.search(r'(?<![a-z])ios\s*\(', s): continue   # the twin for iPhones
        v = version(m.group(1)) if m else (10, 0)
        for n in set(re.findall(r'[A-Za-z_]\w{3,}', s)): names[n].add(v)
        i = s.find('@interface ')
        if i >= 0:
            # An availability in front belongs to the class; what follows is its first member
            c = re.match(r'\w+', s[i + 11:]); head = since.search(s[:i])
            since_class = version(head.group(1)) if head else whole
            if c and not re.match(r'\s*\(', s[i + 11 + c.end():]): classes[c.group()].add(since_class)
            v = version(m.group(1)) if (m := since.search(s[i:])) else (10, 0)
        v = max(v, since_class)
        p = s.find('@property')
        if p >= 0:
            part = re.split(r'\b(?:API_|NS_|WK_|CA_|CF_|UI_)[A-Z_]+', s[p + 9:])[0]
            w = re.findall(r'\w+', part)
            if w: methods[w[-1]].add(v)
            if w and 'readonly' not in w: methods['set' + w[-1][0].upper() + w[-1][1:] + ':'].add(v)
            g = re.search(r'getter\s*=\s*(\w+)', part)
            if g: methods[g.group(1)].add(v)
            continue
        d = re.search(r'(?:^|\s)[-+] ?\(', s)
        if d:
            flat, depth = [], 0
            for ch in s[d.end() - 1:]:
                if ch == '(': depth += 1
                elif ch == ')': depth -= 1
                elif not depth: flat.append(ch)
            body = re.split(r'\b(?:API|NS|WK|CA)_[A-Z_]+', ''.join(flat))[0]
            sel = ''.join(re.findall(r'\w+(?=:)', body) and [x + ':' for x in re.findall(r'(\w*)\s*:', body)]) or (re.match(r'\s*(\w+)', body) or [0, ''])[1]
            if sel: methods[sel].add(v)

seen = set()
for base, folders, files in os.walk(sdk + '/System/Library/Frameworks', followlinks=True):
    # Some frameworks, WebKit among them, can only be reached through links
    if (real := os.path.realpath(base)) in seen: folders.clear(); continue
    seen.add(real)
    for f in files:
        if not f.endswith('.h'): continue
        read(open(os.path.join(base, f), errors='replace').read())

# This one made the first trial crash: a check that does not know it is worth nothing
if min(classes.get('UTType') or {(10, 0)}) < (11, 0): sys.exit('UTType is not known as newer: the headers were not understood')
if min(methods.get('setUnderPageBackgroundColor:') or {(10, 0)}) < (12, 0): sys.exit('The headers of WebKit were not read')
if min(names.get('SecTrustEvaluateWithError') or {(10, 0)}) < (10, 14): sys.exit('SecTrustEvaluateWithError is not known as newer: names in texts were taken for declarations')
if not app: sys.exit()
print('== minimum version'); print(re.sub(r'\n\s*', ' ', ' '.join(re.findall(r'(?:LC_BUILD_VERSION|LC_VERSION_MIN_MACOSX)[^L]*', run('otool', '-l', app)))))
print('== libraries'); print(run('otool', '-L', app))
print('== strong symbols newer than 10.13, or unknown to the frameworks')
weak = []
for line in run('nm', '-mu', app).splitlines():
    m = re.search(r'(weak )?external (\S+) \(from (\S+)\)', line)
    if not m: print('?', line.strip()); continue
    n = m.group(2).lstrip('_'); cls = re.sub(r'^OBJC_(META)?CLASS_\$_', '', n)
    v = (classes if cls != n else names).get(cls)
    if m.group(1):
        if v and min(v) > limit: weak.append(f'{cls} {min(v)}')
    elif m.group(3) in ('libSystem', 'libobjc') or not v or min(v) > limit: print(m.group(3), n, min(v) if v else '')
print('== weak symbols newer than 10.13'); print('\n'.join(sorted(set(weak))))
print('== methods newer than 10.13')
found = set(re.findall(r'[\w:]+', run('otool', '-X', '-v', '-s', '__TEXT', '__objc_methname', app))) | set(run('strings', '-', app).split())
for s in sorted(found):
    v = methods.get(s)
    if v and max(v) > limit and ((':' in s) or min(v) > limit): print(s, *sorted(v))
if only_newer: open(only_newer, 'w').write('\n'.join(sorted(s for s in found if s in methods and min(methods[s]) > limit)))
print('== classes newer than 10.13, by name')
for s in sorted(found):
    v = classes.get(s)
    if v and min(v) > limit: print(s, min(v))
