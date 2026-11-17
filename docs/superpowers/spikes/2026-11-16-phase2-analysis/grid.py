"""Clean beat grid from beat_this output: PLL-style tracker + downbeat phase voting."""
import numpy as np
def mmss(t): return f"{int(t//60):02d}:{t%60:04.1f}"

def local_period(b, t, win=12.0, lo=0.33, hi=0.6):
    m=(b>t-win)&(b<t+win); ib=np.diff(b[m]); ib=ib[(ib>lo)&(ib<hi)]
    if len(ib)<4: return None
    p=np.median(ib); ib=ib[np.abs(ib-p)<0.08*p]
    return np.mean(ib) if len(ib) else p

def clean_grid(b, d, tol=0.06):
    gP=np.median(np.diff(b)[(np.diff(b)>0.33)&(np.diff(b)<0.6)])
    g=[b[0]]; snapped=[True]; P=gP
    while g[-1] < b[-1]-0.2:
        lp=local_period(b,g[-1]); P = lp if lp else P
        pred=g[-1]+P; j=np.argmin(np.abs(b-pred))
        if abs(b[j]-pred)<0.3*P: nt=b[j]; s=abs(b[j]-pred)<tol
        else: nt=pred; s=False
        g.append(nt); snapped.append(s)
    g=np.array(g); snapped=np.array(snapped)
    # downbeat phase votes
    near=np.array([np.min(np.abs(d-x))<tol for x in g])
    idx=np.arange(len(g)); phase=np.zeros(len(g),int)
    for i in range(len(g)):
        m=(idx>=i-32)&(idx<=i+32)&near
        if m.sum()==0: phase[i]=phase[i-1] if i else 0; continue
        phase[i]=np.bincount(idx[m]%4,minlength=4).argmax()
    # smooth phase changes: require stability (mode over 16)
    isdown=(idx%4)==phase
    downs=g[isdown]
    # local bpm via regression over +/-8 beats
    bpm=np.array([60/np.polyfit(np.arange(len(g[max(0,i-8):i+9])), g[max(0,i-8):i+9],1)[0] for i in range(len(g))])
    return g, snapped, downs, bpm, phase, near

if __name__=="__main__":
    import json
    for n in ["012","013"]:
        b=np.load(f"out/{n}_beats.npy"); d=np.load(f"out/{n}_downbeats.npy")
        g,s,downs,bpm,phase,near=clean_grid(b,d)
        np.save(f"out/{n}_grid.npy",g); np.save(f"out/{n}_gdown.npy",downs); np.save(f"out/{n}_gbpm.npy",bpm)
        bad=np.where(~s)[0]
        print(f"== {n}: grid beats {len(g)} downbeats {len(downs)} unsnapped beats {len(bad)} ({100*len(bad)/len(g):.1f}%)")
        print(" bpm min/max/median (regression):", bpm.min().round(2), bpm.max().round(2), np.median(bpm).round(2))
        # unsnapped runs
        runs=[];st=None
        for i in range(len(g)):
            if not s[i] and st is None: st=i
            if s[i] and st is not None:
                if i-st>=4: runs.append((mmss(g[st]),i-st))
                st=None
        print(" unsnapped runs >=4 beats:",runs)
        ch=np.where(np.diff(phase)!=0)[0]
        print(" downbeat phase changes at:",[mmss(g[i+1]) for i in ch])
        # tempo changes: bars-averaged bpm, detect moves >0.7 bpm sustained
        print(" bpm@60s:"," ".join(f"{mmss(t)}={bpm[np.searchsorted(g,t)]:.2f}" for t in np.arange(30,g[-1],60)))
        # how many raw downbeats coincide with grid downbeats
        hit=np.mean([np.min(np.abs(downs-x))<0.06 for x in d]); print(f" raw downbeats matching grid downbeats: {hit:.1%}")
