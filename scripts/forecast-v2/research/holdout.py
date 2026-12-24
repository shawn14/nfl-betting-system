from bench import *
from scipy.stats import norm
from scipy.optimize import minimize_scalar
KC=dict(nfl=(.1,.5),nba=(.04,.5),nhl=(.02,.5),cbb=(.18,.85))
L='/home/claude/work/live/';pool=[]
def ci(g,wk):
    s=pd.Series(np.asarray(g)).groupby(np.asarray(wk)).agg(['sum','count']);n=len(g);m=np.mean(g);se=np.sqrt(((s['sum']-m*s['count'])**2).sum())/n
    return f"{m:+.4f} [{m-1.96*se:+.4f}, {m+1.96*se:+.4f}]"
for s in KC:
    A=load(s);mp={}
    raw=json.load(open(R+s+'.json'))['games'].values()
    for g in raw: mp[g[5]]=g[3];mp[g[6]]=g[4]
    cut=A.t.max();A['stored']=np.nan
    rows=json.load(open(L+s+'.json'))['backtest']['results'];B=[]
    for x in rows:
        t=ts(x['gameTime'])
        if t<=cut or x.get('actualHomeScore') is None: continue
        p=x['homeWinProb'];p=p/100 if s=='nhl' else p
        B.append(dict(id=x['gameId'],t=t,s=season(s,t),neu=0,h=mp.get(x['homeTeam'],x['homeTeam']),a=mp.get(x['awayTeam'],x['awayTeam']),hs=x['actualHomeScore'],as_=x['actualAwayScore'],csp=x.get('vegasSpread'),ctot=x.get('vegasTotal'),stored=p,eh=x['homeElo'],ea=x['awayElo'],pubtot=x['predictedTotal'],pubsp=x['predictedSpread']))
    B=pd.DataFrame(B);df=pd.concat([A,B]).drop_duplicates('id').sort_values('t').reset_index(drop=True)
    r=ratings(df,s,*KC[s]);df['rsp'],df['rtot']=r[:,0],r[:,1]
    a=df[df.t<=cut];a=a[a.csp.notna()&(a.hs!=a.as_)]
    y=(a.hs>a.as_)*1.
    if s=='nhl':
        f=np.where(a.csp<0,y,1-y);hf=f[a.csp<0].mean();af=f[a.csp>0].mean();mk=lambda d:np.where(d.csp<0,hf,1-af)
    else:
        z=minimize_scalar(lambda z:ll(norm.cdf(-a.csp/z),y).mean(),bounds=(1,40),method='bounded').x;mk=lambda d:norm.cdf(-d.csp/z)
    d=df[df.id.isin(B.id)].copy()
    # honest replay of the current formula: same stored pregame Elo, averages from EARLIER games only
    p=P[s];pf={};pa={};n={};o=[];q=lambda D,tm:(D[tm]/n[tm] if n.get(tm) else p['avg'])*.7+.3*p['avg'];pend=[]
    alls=df[df.s==d.s.iloc[-1]]
    for x in alls.itertuples():
        k=[]
        for w in pend:
            if w.t+4*3600>x.t:k.append(w);continue
            for tm,f,g in((w.h,w.hs,w.as_),(w.a,w.as_,w.hs)):pf[tm]=pf.get(tm,0)+f;pa[tm]=pa.get(tm,0)+g;n[tm]=n.get(tm,0)+1
        pend=k
        if not np.isnan(x.stored):
            bh=(q(pf,x.h)+q(pa,x.a))/2;ba=(q(pf,x.a)+q(pa,x.h))/2;adj=max(-p['cap']/2,min(p['cap']/2,(x.eh-x.ea)*p['e2p']/2))
            H=bh+adj+p['hfa']/2;W=ba-adj-p['hfa']/2;o.append((x.id,round((W-H)*p['shr']*2)/2,H+W))
        pend.append(x)
    d=d.merge(pd.DataFrame(o,columns=['id','lsp','ltot']),on='id')
    m=d.hs-d.as_;tt=d.hs+d.as_;d['new']=mk(d);d['y']=(m>0)*1.;w=m!=0
    nt=d.ctot+(.6*(d.rtot-d.ctot) if s=='nhl' else 0)
    print(f"\n{s} n={len(d)}")
    print(f"  winners   current {(((d.stored>.5)==(d.y>0))[w]).mean()*100:.1f}%  new {(((d.new>.5)==(d.y>0))[w]).mean()*100:.1f}%")
    print(f"  logloss   current {ll(d.stored,d.y)[w].mean():.4f}  new {ll(d.new,d.y)[w].mean():.4f}  gain {ci((ll(d.stored,d.y)-ll(d.new,d.y))[w],(d.t//604800)[w])}")
    if s!='nhl':print(f"  marginMAE current {abs(m+d.lsp).mean():.2f}  new {abs(m+d.csp).mean():.2f}")
    print(f"  totalMAE  current {abs(tt-d.ltot).mean():.2f}  new {abs(tt-nt).mean():.2f}  line {abs(tt-d.ctot).mean():.2f}")
    def rec(pred,line,act):
        e=np.sign(pred-line)*(act-line);W,Lo=(e>0).sum(),(e<0).sum();return f"{W}-{Lo} {W/(W+Lo)*100:.1f}%"
    print("  O/U   on site",rec(d.pubtot,d.ctot,tt),"| honest replay",rec(d.ltot,d.ctot,tt))
    if s!='cbb':
      big=abs(d.pubtot-d.ctot)>=(7 if s!='nhl' else .5);b2=abs(d.ltot-d.ctot)>=(7 if s!='nhl' else .5)
      print("  O/U best bets on site",rec(d.pubtot[big],d.ctot[big],tt[big]),"| honest",rec(d.ltot[b2],d.ctot[b2],tt[b2]))
    print("  ATS   on site",rec(-d.pubsp,-d.csp,m),"| honest replay",rec(-d.lsp,-d.csp,m))
    if s=='nhl':print("   puck-line underdog always:",rec(-d.csp*0,-d.csp,m))
    pool.append(pd.DataFrame(dict(g=(ll(d.stored,d.y)-ll(d.new,d.y))[w],wk=(d.t//604800)[w],c=((d.stored>.5)==(d.y>0))[w],nw=((d.new>.5)==(d.y>0))[w])))
x=pd.concat(pool);print(f"\nPOOLED n={len(x)} winners current {x.c.mean()*100:.1f}% new {x.nw.mean()*100:.1f}%  logloss gain {ci(x.g,x.wk)}  winner diff {ci(x.nw*1.-x.c*1.,x.wk)}")
y=pd.concat(pool[:3]);print(f"EX-CBB n={len(y)} winners current {y.c.mean()*100:.1f}% new {y.nw.mean()*100:.1f}%  logloss gain {ci(y.g,y.wk)}  winner diff {ci(y.nw*1.-y.c*1.,y.wk)}")
