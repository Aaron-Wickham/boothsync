"""Rule-based sketch: per-bar kick/bass energy, drops, breakdowns/builds, song boundaries."""
import sys, json, time, numpy as np, soundfile as sf, librosa, scipy.signal as ss
from scipy.ndimage import median_filter
def mmss(t): return f"{int(t//60):02d}:{t%60:04.1f}"
n=sys.argv[1]; MASTER=f"/Users/aaronwickham/Documents/BACKDRP.FM Assets/#{n}/#{n} Master.wav"
SD=f"out/demucs/htdemucs/#{n} Master"
t0=time.time()
g=np.load(f"out/{n}_grid.npy"); D=np.load(f"out/{n}_gdown.npy"); gb=np.load(f"out/{n}_gbpm.npy")
def load(p, sr_out=None):
    x,sr=sf.read(p,dtype="float32"); x=x.mean(1) if x.ndim>1 else x
    if sr_out and sr!=sr_out: x=librosa.resample(x,orig_sr=sr,target_sr=sr_out,res_type="soxr_hq"); sr=sr_out
    return x,sr
SR=11025
drums,_=load(f"{SD}/drums.wav",SR); bass,_=load(f"{SD}/bass.wav",SR)
other,_=load(f"{SD}/other.wav",SR); voc,_=load(f"{SD}/vocals.wav",SR)
mix,_=load(MASTER,SR)
L=min(map(len,[drums,bass,other,voc,mix])); drums,bass,other,voc,mix=[a[:L] for a in (drums,bass,other,voc,mix)]
sos=ss.butter(4,150,"low",fs=SR,output="sos")
low_db=ss.sosfiltfilt(sos,drums+bass); kick=ss.sosfiltfilt(sos,drums); mixlow=ss.sosfiltfilt(sos,mix)
hp=ss.sosfiltfilt(ss.butter(4,2000,"high",fs=SR,output="sos"),other+voc)
edges=np.r_[D, D[-1]+np.median(np.diff(D))]; nb=len(D)
def bar_db(x):
    o=np.empty(nb)
    for i in range(nb):
        a,b=int(edges[i]*SR),int(min(edges[i+1]*SR,len(x)))
        o[i]=10*np.log10(np.mean(x[a:b]**2)+1e-10) if b>a else -100
    return o
floor=lambda v: np.maximum(v, np.median(v)-24)
LOW=floor(bar_db(low_db)); KICK=floor(bar_db(kick)); BASS=floor(bar_db(ss.sosfiltfilt(sos,bass))); MIXLOW=floor(bar_db(mixlow))
FULL=bar_db(mix); HI=bar_db(hp)
barbpm=np.array([gb[np.searchsorted(g,t)] for t in D])
t_feat=time.time()-t0
# ---- drops / breakdowns
med=np.median(LOW); lo_thr=med-6.0
low=LOW<lo_thr
drops=[]
for i in range(4,nb-4):
    pre=LOW[i-4:i]; post=LOW[i:i+4]
    if np.sum(pre<lo_thr)>=3 and post.mean()>=med-3 and LOW[i]-pre.mean()>=6 and LOW[i]>=med-4:
        j=i-1; run=0
        while j>=0 and (low[j] or (j>0 and low[j-1])): run+=1; j-=1
        jump=post.mean()-pre.mean(); kj=KICK[i:i+4].mean()-KICK[i-4:i].mean(); bj=BASS[i:i+4].mean()-BASS[i-4:i].mean()
        mj=MIXLOW[i:i+4].mean()-MIXLOW[i-4:i].mean()
        drops.append(dict(bar=i,t=float(D[i]),mmss=mmss(D[i]),bpm=round(float(barbpm[i]),1),jump_db=round(float(jump),1),
            kick_jump=round(float(kj),1),bass_jump=round(float(bj),1),mixlow_jump=round(float(mj),1),low_run=run))
# merge drops within 4 bars (keep max jump)
md=[]
for d in drops:
    if md and d["bar"]-md[-1]["bar"]<=4:
        if d["jump_db"]>md[-1]["jump_db"]: md[-1]=d
    else: md.append(d)
drops=md
for d in drops:
    score=0
    score+= d["jump_db"]>=15; score+= d["low_run"]>=8; score+= d["kick_jump"]>=10 and d["bass_jump"]>=6; score+= d["low_run"]>=4 and (d["low_run"]%8 in (0,7,1))
    d["conf"]= "high" if score>=3 else ("med" if score==2 else "low")
# breakdown spans: >=4 consecutive low bars (allow 1-bar gaps)
spans=[];i=0
while i<nb:
    if low[i]:
        j=i
        while j+1<nb and (low[j+1] or (j+2<nb and low[j+2])): j+=1
        if j-i+1>=4:
            # build = trailing part with rising HI/full energy
            seg=FULL[i:j+1]; k=min(16,len(seg)); slope=np.polyfit(np.arange(k),seg[-k:],1)[0] if k>=4 else 0
            spans.append(dict(start_bar=i,end_bar=j+1,start=mmss(D[i]),end=mmss(edges[j+1]),bars=j-i+1,
                              kind="breakdown+build" if slope>0.25 else "breakdown", tail_slope_db_per_bar=round(float(slope),2)))
        i=j+1
    else: i+=1
# fallback: every breakdown span >=8 bars must end in a candidate re-entry if none found nearby
for sp in spans:
    e=sp["end_bar"]
    if sp["bars"]>=8 and e<nb-4 and not any(abs(d["bar"]-e)<=4 for d in drops):
        post=LOW[e:e+4]; pre=LOW[e-4:e]
        drops.append(dict(bar=int(e),t=float(D[e]),mmss=mmss(D[e]),bpm=round(float(barbpm[e]),1),jump_db=round(float(post.mean()-pre.mean()),1),
            kick_jump=round(float(KICK[e:e+4].mean()-KICK[e-4:e].mean()),1),bass_jump=round(float(BASS[e:e+4].mean()-BASS[e-4:e].mean()),1),
            mixlow_jump=round(float(MIXLOW[e:e+4].mean()-MIXLOW[e-4:e].mean()),1),low_run=sp["bars"],conf="low(span-end)"))
drops.sort(key=lambda d:d["bar"])
for d in drops:
    d["type"]="full(kick+bass)" if d["kick_jump"]>=8 and d["bass_jump"]>=6 else ("bass-only re-entry" if d["bass_jump"]>=6 else ("kick-only re-entry" if d["kick_jump"]>=8 else "weak"))
# ---- song boundaries: bar-synchronous chroma + mfcc novelty
SR2=22050
harm,_=load(f"{SD}/other.wav",SR2); b2,_=load(f"{SD}/bass.wav",SR2); v2,_=load(f"{SD}/vocals.wav",SR2); m2,_=load(MASTER,SR2)
Lh=min(len(harm),len(b2),len(v2),len(m2)); harm=harm[:Lh]+b2[:Lh]+v2[:Lh]; m2=m2[:Lh]
hop=512
chroma=librosa.feature.chroma_cqt(y=harm,sr=SR2,hop_length=hop)
mfcc=librosa.feature.mfcc(y=m2,sr=SR2,hop_length=hop,n_mfcc=14)[1:]
fr=librosa.time_to_frames(edges,sr=SR2,hop_length=hop); fr=np.clip(fr,0,chroma.shape[1]-1)
C=librosa.util.sync(chroma,fr,aggregate=np.median)[:, :nb]; M=librosa.util.sync(mfcc,fr,aggregate=np.mean)[:, :nb]
C=C/ (np.linalg.norm(C,axis=0,keepdims=True)+1e-9)
Mz=(M-M.mean(1,keepdims=True))/(M.std(1,keepdims=True)+1e-9); Mz=Mz/(np.linalg.norm(Mz,axis=0,keepdims=True)+1e-9)
def novelty(F,W=16):
    S=F.T@F; k=np.outer(np.r_[-np.ones(W),np.ones(W)],np.r_[-np.ones(W),np.ones(W)])
    gw=np.exp(-0.5*((np.arange(2*W)-W+0.5)/(W/2))**2); k=k*np.outer(gw,gw)
    nv=np.zeros(nb)
    for i in range(W,nb-W): nv[i]=np.sum(S[i-W:i+W,i-W:i+W]*k)
    nv[nv<0]=0; return nv/(nv.max()+1e-9)
nC=novelty(C); nM=novelty(Mz)
# tempo novelty: |mean bpm next 16 bars - prev 16 bars| (robust median)
bpmf=median_filter(barbpm,9); nT=np.zeros(nb)
for i in range(16,nb-16): nT[i]=abs(np.median(bpmf[i:i+16])-np.median(bpmf[i-16:i]))
nTn=np.clip(nT/1.5,0,1)
NOV=0.45*nC+0.4*nM+0.15*nTn
pk,_=ss.find_peaks(NOV,distance=48,height=np.mean(NOV)+0.5*np.std(NOV))
# key per segment (Krumhansl)
KP=np.array([6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88]); KM=np.array([6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17])
names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]
def key(cs):
    v=cs.mean(1); best=max(((np.corrcoef(v,np.roll(KP,k))[0,1],names[k]+"maj") for k in range(12)),key=lambda x:x[0])
    bm=max(((np.corrcoef(v,np.roll(KM,k))[0,1],names[k]+"min") for k in range(12)),key=lambda x:x[0])
    return max(best,bm)[1]
bounds=[0]+list(pk)+[nb]
segs=[]
for a,b in zip(bounds[:-1],bounds[1:]):
    segs.append(dict(start_bar=int(a),start=mmss(D[a]),end=mmss(edges[b]),bars=int(b-a),bpm=round(float(np.median(barbpm[a:b])),2),key=key(chroma_sl) if (chroma_sl:=C[:,a:b]).shape[1] else "?"))
bnd=[]
for p in pk:
    bnd.append(dict(bar=int(p),mmss=mmss(D[p]),nov=round(float(NOV[p]),2),chroma=round(float(nC[p]),2),mfcc=round(float(nM[p]),2),
                    tempo_delta=round(float(nT[p]),2),bar_mod16=int(p%16)))
res=dict(n_bars=nb,median_low_db=round(float(med),1),feat_s=round(t_feat,1),total_s=round(time.time()-t0,1),
         drops=drops,spans=spans,boundaries=bnd,segments=segs)
json.dump(res,open(f"out/{n}_results.json","w"),indent=1)
np.savez(f"out/{n}_curves.npz",D=D,LOW=LOW,KICK=KICK,BASS=BASS,MIXLOW=MIXLOW,FULL=FULL,HI=HI,NOV=NOV,nC=nC,nM=nM,nT=nT,barbpm=barbpm)
print(f"{n}: bars {nb}, median low {med:.1f} dB, time {res['total_s']}s; drops {len(drops)}; spans {len(spans)}; boundaries {len(pk)}")
for d in drops: print(" DROP",d)
for s in spans: print(" SPAN",s)
for s in segs: print(" SEG",s)
for b in bnd: print(" BND",b)
