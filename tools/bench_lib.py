import math
COLS=[(600000,[(0,40000,.0),(40000,55000,.10),(55000,70000,.15),(70000,200000,.20),(200000,400000,.225),(400000,None,.25)]),
(700000,[(0,55000,.10),(55000,70000,.15),(70000,200000,.20),(200000,400000,.225),(400000,None,.25)]),
(800000,[(0,70000,.15),(70000,200000,.20),(200000,400000,.225),(400000,None,.25)]),
(900000,[(0,200000,.20),(200000,400000,.225),(400000,None,.25)]),
(1200000,[(0,400000,.225),(400000,None,.25)]),
(None,[(0,1200000,.25),(1200000,None,.275)])]
EXEMPT=20000
def tax_annual(t):
    t=math.floor(t/10)*10
    bands=None
    for lim,b in COLS:
        if lim is None or t<=lim: bands=b;break
    s=0.0
    for lo,hi,r in bands:
        top=t if hi is None else min(t,hi)
        if top>lo: s+=(top-lo)*r
    return s
CAP=19300  # monthly insurable wage cap the file is computed on (2027, NOSI circular of 29 November 2026)
EMP=0.115  # employee rate from 1 Jan 2027: old-age share 9.5 + end-of-service 1 + sickness 1
def net(g,cap=None,emp=None):
    cap=CAP if cap is None else cap
    emp=EMP if emp is None else emp
    ins=emp*min(g,cap)
    return g-ins-tax_annual((g-ins)*12-EXEMPT)/12

FLOOR_NET=int(round(net(8500)))
def derive_levels(a2,a5,a7):
    """a2,a5,a7: {seg:{floor,central,ceiling}} anchor nets. Returns dict L1..L7 -> seg -> band, plus factors."""
    out={};fac={}
    for seg in ('sme_local','large_multi'):
        s=(a5[seg]['central']/a2[seg]['central'])**(1/3)
        t=(a7[seg]['central']/a5[seg]['central'])**(1/2)
        fac[seg]={'L2_to_L5_step':s,'L5_to_L7_step':t}
    def mul(b,f): return {k:round(b[k]*f) for k in('floor','central','ceiling')}
    for seg in ('sme_local','large_multi'):
        s=fac[seg]['L2_to_L5_step'];t=fac[seg]['L5_to_L7_step']
        L={'L2':dict(a2[seg]),'L5':dict(a5[seg]),'L7':dict(a7[seg])}
        L['L1']=mul(a2[seg],1/s); L['L1']['floor']=max(L['L1']['floor'],FLOOR_NET)
        L['L3']=mul(a2[seg],s); L['L4']=mul(a2[seg],s*s); L['L6']=mul(a5[seg],t)
        for k,v in L.items(): out.setdefault(k,{})[seg]=v
    return out,fac
