"""Minimal Word 97-2003 (.doc) reader: paragraphs with bold/italic/size runs + paragraph props."""
import struct, olefile
def u16(b,o): return struct.unpack_from('<H',b,o)[0]
def u32(b,o): return struct.unpack_from('<I',b,o)[0]
def sprms(g):
    i=0
    while i+2<=len(g):
        op=u16(g,i); i+=2; spra=op>>13
        if op==0xD608: n=u16(g,i)+1; 
        elif spra in(0,1): n=1
        elif spra in(2,4,5): n=2
        elif spra==3: n=4
        elif spra==7: n=3
        else: n=g[i]+1 if i<len(g) else 0
        yield op,g[i:i+n]; i+=n
def parse(path):
    ole=olefile.OleFileIO(path); wd=ole.openstream('WordDocument').read()
    assert u16(wd,0)==0xA5EC
    tbl=ole.openstream('1Table' if u16(wd,0x0A)&0x200 else '0Table').read()
    csw=u16(wd,32); o=34+csw*2; cslw=u16(wd,o); lw=o+2; o=lw+cslw*4; fc=o+2
    ccpText=u32(wd,lw+3*4); ccps=[u32(wd,lw+k*4) for k in range(3,11)]
    def pair(n): return u32(wd,fc+n*8),u32(wd,fc+n*8+4)
    fcClx,lcbClx=pair(33); clx=tbl[fcClx:fcClx+lcbClx]
    i=0
    while clx[i]==1: i+=3+u16(clx,i+1)
    assert clx[i]==2; lcb=u32(clx,i+1); plc=clx[i+5:i+5+lcb]; n=(lcb-4)//12
    chars=[]; # (char, fc)
    for k in range(n):
        a,b=u32(plc,k*4),u32(plc,k*4+4); f=u32(plc,(n+1)*4+k*8+2)
        comp=bool(f&0x40000000); f&=0x3FFFFFFF
        for c in range(b-a):
            if comp: p=f//2+c; chars.append((bytes([wd[p]]).decode('cp1252','replace'),p))
            else: p=f+2*c; chars.append((chr(u16(wd,p)),p))
    def bte(idx,kind):
        fo,l=pair(idx); pl=tbl[fo:fo+l]; m=(l-4)//8; runs=[]
        for k in range(m):
            pg=wd[u32(pl,(m+1)*4+k*4)*512:][:512]; cr=pg[511]
            for r in range(cr):
                s,e=u32(pg,r*4),u32(pg,r*4+4)
                if kind=='c':
                    w=pg[(cr+1)*4+r]*2; g=pg[w+1:w+1+pg[w]] if w else b''
                else:
                    w=pg[(cr+1)*4+r*13]*2; g=b''
                    if w:
                        cb=pg[w]
                        g=pg[w+1:w+1+cb*2-1] if cb else pg[w+2:w+2+pg[w+1]*2]
                runs.append((s,e,g))
        runs.sort(key=lambda r:r[0]); return runs
    import bisect
    cr=bte(12,'c'); pr=bte(13,'p'); cs=[r[0] for r in cr]; ps=[r[0] for r in pr]
    def look(rs,ss,p):
        k=bisect.bisect_right(ss,p)-1
        return rs[k][2] if k>=0 and rs[k][0]<=p<rs[k][1] else b''
    cache={}
    def cp(g):
        if g not in cache:
            d={}
            for op,v in sprms(g):
                if op==0x0835: d['b']=v[0]&1
                elif op==0x0836: d['i']=v[0]&1
                elif op==0x2A3E: d['u']=v[0]
                elif op==0x4A43: d['sz']=u16(v,0)
                elif op==0x0855: d['spec']=1
                elif op==0x4A4F: d['font']=u16(v,0)
                elif op in(0x2A42,0x6870): d['color']=v.hex()
                elif op==0x4A30: d['cstyle']=u16(v,0)
                elif op==0x0837: d['strike']=v[0]&1
                elif op==0x083C: d['hidden']=v[0]&1
            cache[g]=d
        return cache[g]
    def pp(g):
        d={'istd':u16(g,0) if len(g)>1 else 0}
        for op,v in sprms(g[2:]):
            if op in(0x2403,0x2461): d['jc']=v[0]
            elif op==0xA413: d['before']=u16(v,0)
            elif op==0xA414: d['after']=u16(v,0)
            elif op==0x6412: d['line']=struct.unpack('<hh',v)
            elif op==0x2416: d['tbl']=v[0]
            elif op in(0x840F,0x845E): d['ind']=u16(v,0)
        return d
    out=[]; runs=[]; fld=0
    for ch,p in chars[:ccpText]:
        o=ord(ch)
        if o in(13,7,12):
            out.append(dict(runs=runs,pp=pp(look(pr,ps,p)),end=o,mark=cp(look(cr,cs,p)))); runs=[]; continue
        if o==19: fld=1; continue
        if o==20: fld=0; continue
        if o==21: fld=0; continue
        if fld: continue
        if o in(1,8): ch='\ufffc'
        elif o==11: ch='\n'
        elif o==30: ch='-'
        elif o==31 or o<9: continue
        c=cp(look(cr,cs,p))
        if c.get('hidden'): continue
        if runs and runs[-1][1]==c: runs[-1][0]+=ch
        else: runs.append([ch,c])
    return dict(paras=out,ccps=ccps,rest=''.join(c for c,_ in chars[ccpText:]),chars=len(chars))
if __name__=='__main__':
    import sys; sys.stdout.reconfigure(encoding='utf8')
    for f in sys.argv[1:]:
        r=parse(f); print('=====',f,r['ccps'],repr(r['rest'][:200]))
        for p in r['paras']: print(p['pp'],p['mark'],'|',[(t,{k:v for k,v in c.items()}) for t,c in p['runs']])
