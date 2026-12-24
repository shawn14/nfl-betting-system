from bench import *
from scipy.stats import norm
import warnings;warnings.filterwarnings('ignore')
rng=np.random.default_rng(0)
def ci(g,wk):
    # week-clustered SE
    s=pd.Series(g).groupby(wk).agg(['sum','count']);n=len(g);m=g.mean();se=np.sqrt(((s['sum']-m*s['count'])**2).sum())/n
    return f"{m:+.4f} [{m-1.96*se:+.4f},{m+1.96*se:+.4f}]"
for s in P:
    df=pd.read_pickle(s+'.pkl');df['wk']=(df.t//604800)
    seas=sorted(df.s.unique())
    for ln in('o','c'):
        for mk,act,line,mod in(('margin',df.m,-df[ln+'sp'],-df.rsp),('total',df.tt,df[ln+'tot'],df.rtot)):
            if s=='nhl' and mk=='margin':continue
            ok=line.notna()&(df.ng>=5); res=act-line; dif=mod-line
            gs=[];wk=[];ws=[]
            mo=(df.t//(30.44*86400)).astype(int)
            for M in sorted(mo[ok].unique()):
                tr=ok&(mo<M);te=ok&(mo==M)
                if tr.sum()<250:continue
                # clip big disagreements, ridge toward 0
                x=np.clip(dif[tr],-15,15);w=max(0,min(1,(x*res[tr]).sum()/((x*x).sum()+ .25*(x*x).sum()*0+1e-9)))
                pr=line[te]+w*np.clip(dif[te],-15,15)
                gs+=list((act[te]-line[te])**2-(act[te]-pr)**2);wk+=list(df.wk[te]);ws.append(w)
            if gs: print(s,'open ' if ln=='o' else 'close',mk,'n',len(gs),'w last %.2f'%ws[-1],'MSE gain vs line',ci(np.array(gs),np.array(wk)))
    # NHL ml blend at open/close
    for ln in('o','c'):
        q=df[ln+'ml'];ok=q.notna()&(df.ng>=5)&(df.m!=0);sg=norm.cdf(-df.rsp/{'nfl':11,'nba':13.7,'nhl':2,'cbb':16.8,'wnba':11}[s])
        L=lambda p:np.log(np.clip(p,.01,.99)/(1-np.clip(p,.01,.99)))
        a,b=L(q),L(sg);gs=[];wk=[];ws=[];mo=(df.t//(30.44*86400)).astype(int)
        for M in sorted(mo[ok].unique()):
            tr=ok&(mo<M);te=ok&(mo==M)
            if tr.sum()<250:continue
            grid=np.arange(0,.61,.05);c=[ll(1/(1+np.exp(-(a[tr]*(1-w)+b[tr]*w))),df.y[tr]).mean() for w in grid];w=grid[int(np.argmin(c))];ws.append(w)
            gs+=list(ll(q[te],df.y[te])-ll(1/(1+np.exp(-(a[te]*(1-w)+b[te]*w))),df.y[te]));wk+=list(df.wk[te])
        print(s,'open ' if ln=='o' else 'close','winprob n',len(gs),'w last %.2f'%ws[-1],'logloss gain',ci(np.array(gs),np.array(wk)))
