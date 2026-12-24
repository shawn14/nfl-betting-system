"""Walk-forward bench. Every forecast for a game uses only games that started >=4h earlier.
legacy  = production formula (Elo reset each season, season-to-date PPG)
ratings = attack/defence ratings with season carry-over (no market input)
market  = de-vigged close (power ML), closing spread/total
"""
import json, math, numpy as np, pandas as pd, sys
from datetime import datetime, timezone
R='/home/claude/nfl-betting-system/data/market-history/'
P=dict(nfl=dict(avg=22,e2p=.11,hfa=3,shr=.55,cap=16,div=400,eh=48),
 nba=dict(avg=112,e2p=.06,hfa=2.5,shr=.65,cap=18,div=400,eh=48),
 nhl=dict(avg=3.1,e2p=.018,hfa=.25,shr=.85,cap=3,div=400,eh=48),
 cbb=dict(avg=None,e2p=.08,hfa=4.5,shr=.4,cap=20,div=350,eh=160),
 wnba=dict(avg=84,e2p=.06,hfa=2.5,shr=.65,cap=18,div=400,eh=48))
P['cbb']['avg']=float([l for l in open('/home/claude/nfl-betting-system/src/types/cbb.ts') if 'CBB_LEAGUE_AVG_PPG' in l][0].split('=')[1].split(';')[0])
def ts(s):
    return datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()
def season(sport,t):
    d=datetime.fromtimestamp(t,timezone.utc)
    return d.year if sport=='wnba' else (d.year if d.month>=7 else d.year-1)
def dv(a,b):
    f=lambda x:1/(1+x/100) if x>0 else -x/(-x+100)
    a,b=f(a),f(b)
    if a+b<.995 or a+b>1.15: return None
    lo,hi=1,3
    for _ in range(50):
        k=(lo+hi)/2
        if a**k+b**k>1: lo=k
        else: hi=k
    return a**lo
def load(sport):
    d=json.load(open(R+sport+'.json')); out=[]
    for i,g in d['games'].items():
        if g[1]==1 or g[7] is None: continue
        t=ts(g[0]); r=dict(id=i,t=t,s=season(sport,t),neu=g[2],h=g[3],a=g[4],hs=g[7],as_=g[8],post=g[1]==3)
        p=d['prices'].get(i)
        for nm,k in (('o',1),('c',2)):
            x=p[k] if p and len(p)>k and p[k] else [None]*8
            r[nm+'ml']=dv(x[0],x[1]) if x[0] and x[1] else None
            r[nm+'sp']=x[2]; r[nm+'tot']=x[5]
        out.append(r)
    df=pd.DataFrame(out).sort_values('t').reset_index(drop=True)
    for c in ('otot','ctot'):
        df[c]=pd.to_numeric(df[c]); m=df[c].median(); df.loc[(df[c]<.6*m)|(df[c]>1.4*m),c]=np.nan
    for c in ('oml','cml','osp','csp'): df[c]=pd.to_numeric(df[c])
    return df
def legacy(df,sport):
    p=P[sport]; elo={};pf={};pa={};n={};cur=None;pend=[];o=[]
    def flush(t):
        nonlocal pend
        keep=[]
        for r in pend:
            if r.t+4*3600>t: keep.append(r);continue
            eh,ea=elo.get(r.h,1500),elo.get(r.a,1500); ex=1/(1+10**((ea-eh-48)/400)); m=r.hs-r.as_
            ac=1 if m>0 else 0 if m<0 else .5; k=20*(math.log(abs(m)+1)*.7+.8 if m else 1)
            elo[r.h]=round(eh+k*(ac-ex)); elo[r.a]=round(ea+k*(ex-ac))
            for tm,f,g in((r.h,r.hs,r.as_),(r.a,r.as_,r.hs)):
                pf[tm]=pf.get(tm,0)+f;pa[tm]=pa.get(tm,0)+g;n[tm]=n.get(tm,0)+1
        pend=keep
    for r in df.itertuples():
        if r.s!=cur: elo,pf,pa,n,pend,cur={},{},{},{},[],r.s
        flush(r.t)
        A=p['avg'];q=lambda d,tm:(d[tm]/n[tm] if n.get(tm) else A)*.7+.3*A
        bh=(q(pf,r.h)+q(pa,r.a))/2;ba=(q(pf,r.a)+q(pa,r.h))/2
        eh,ea=elo.get(r.h,1500),elo.get(r.a,1500)
        adj=max(-p['cap']/2,min(p['cap']/2,(eh-ea)*p['e2p']/2))
        H=bh+adj+p['hfa']/2;W=ba-adj-p['hfa']/2
        o.append((round((W-H)*p['shr']*2)/2,H+W,1/(1+10**((ea-eh-p['eh'])/p['div'])),min(n.get(r.h,0),n.get(r.a,0))))
        pend.append(r)
    df[['lsp','ltot','lp','ng']]=o
def ratings(df,sport,k,carry,h0=None):
    """additive attack/defence, online gradient step k, carry between seasons; home edge & league mean learned online"""
    p=P[sport];at={};de={};mu=p['avg'];hf=p['hfa']/2;cur=None;pend=[];o=[]
    km=.002 if sport!='nfl' else .005
    for r in df.itertuples():
        if r.s!=cur:
            for d in(at,de):
                for t in d:d[t]*=carry
            cur=r.s
        keep=[]
        for q,H,W in pend:
            if q.t+4*3600>r.t: keep.append((q,H,W));continue
            eh,ea=q.hs-H,q.as_-W
            at[q.h]=at.get(q.h,0)+k*eh;de[q.a]=de.get(q.a,0)+k*eh
            at[q.a]=at.get(q.a,0)+k*ea;de[q.h]=de.get(q.h,0)+k*ea
            mu+=km*(eh+ea)/2
            if not q.neu: hf+=km*(eh-ea)/2
        pend=keep; e=0 if r.neu else hf
        H=mu+at.get(r.h,0)+de.get(r.a,0)+e;W=mu+at.get(r.a,0)+de.get(r.h,0)-e
        o.append((W-H,H+W));pend.append((r,H,W))
    return np.array(o)
def ll(p,y): p=np.clip(p,.01,.99);return -(y*np.log(p)+(1-y)*np.log(1-p))

norm_z=dict(nfl=10.99,nba=13.72,nhl=1.99,cbb=16.8,wnba=10.96)
