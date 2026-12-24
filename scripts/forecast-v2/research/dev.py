from bench import *
from scipy.stats import norm
from scipy.optimize import minimize_scalar
import warnings;warnings.filterwarnings('ignore')
for s in P:
    df=load(s);legacy(df,s)
    df['m']=df.hs-df.as_;df['tt']=df.hs+df.as_;df['y']=(df.m>0)*1.
    best=None
    first=df.s.min()
    ev=(df.s>first)|((s=='nfl')&(df.s>=2025))
    for k in(.02,.04,.06,.08,.1,.14,.18):
        for c in(.5,.7,.85):
            r=ratings(df,s,k,c); e=np.mean((df.m+r[:,0])[ev]**2)
            if best is None or e<best[0]:best=(e,k,c,r)
    df[['rsp','rtot']]=best[3]
    d=df[ev&df.csp.notna()&df.ctot.notna()&df.cml.notna()&(df.m!=0)]
    # margin->winprob scale fitted on prior seasons
    tr=df[~ev]
    sc=lambda c,data:minimize_scalar(lambda z:ll(norm.cdf(-data[c]/z),data.y).mean(),bounds=(.5,40),method='bounded').x
    sr=sc('rsp',tr[tr.t>tr.t.quantile(.3)])
    acc=lambda q:np.where(q==.5,.5,((q>.5)==d.y)).mean()*100
    rp=norm.cdf(-d.rsp/sr)
    print(f"\n{s} n={len(d)} best k={best[1]} carry={best[2]} sigma={sr:.2f}")
    print(f"  winner%   legacy {acc(d.lp):.1f} ratings {acc(rp):.1f} open {acc(d.oml.fillna(d.cml)):.1f} close {acc(d.cml):.1f}")
    print(f"  logloss   legacy {ll(d.lp,d.y).mean():.4f} ratings {ll(rp,d.y).mean():.4f} open {ll(d.oml.fillna(d.cml),d.y).mean():.4f} close {ll(d.cml,d.y).mean():.4f}")
    if s!='nhl': print(f"  marginMAE legacy {abs(d.m+d.lsp).mean():.3f} ratings {abs(d.m+d.rsp).mean():.3f} open {abs(d.m+d.osp.fillna(d.csp)).mean():.3f} close {abs(d.m+d.csp).mean():.3f}")
    print(f"  totalMAE  legacy {abs(d.tt-d.ltot).mean():.3f} ratings {abs(d.tt-d.rtot).mean():.3f} open {abs(d.tt-d.otot.fillna(d.ctot)).mean():.3f} close {abs(d.tt-d.ctot).mean():.3f}")
    x=d.m+d.csp;pk=np.sign(d.csp-d.lsp);w=(pk*x>0).sum();l=(pk*x<0).sum()
    x2=d.tt-d.ctot;pk2=np.sign(d.ltot-d.ctot);w2=(pk2*x2>0).sum();l2=(pk2*x2<0).sum()
    print(f"  legacy ATS {w}-{l} {w/(w+l)*100:.1f}%  OU {w2}-{l2} {w2/(w2+l2)*100:.1f}%")
    b=(abs(d.lp-.5)>=.15);print('  legacy ML best bets',b.sum(),f"claimed {np.maximum(d.lp,1-d.lp)[b].mean()*100:.1f} actual {((d.lp>.5)==d.y)[b].mean()*100:.1f}  close-implied {np.where(d.lp>.5,d.cml,1-d.cml)[b].mean()*100:.1f}")
    df.to_pickle(s+'.pkl')
