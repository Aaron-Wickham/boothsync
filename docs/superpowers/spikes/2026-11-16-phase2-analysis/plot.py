import json, numpy as np, matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
for n in ["012","013"]:
    c=np.load(f"out/{n}_curves.npz"); r=json.load(open(f"out/{n}_results.json")); t=c["D"]/60
    fig,ax=plt.subplots(3,1,figsize=(18,9),sharex=True)
    ax[0].plot(t,c["LOW"],label="drums+bass <150Hz"); ax[0].plot(t,c["KICK"],alpha=.6,label="kick(drums<150)"); ax[0].plot(t,c["BASS"],alpha=.6,label="bass stem")
    for d in r["drops"]: ax[0].axvline(d["t"]/60,color={"high":"r","med":"orange","low":"gray"}[d["conf"][:4].rstrip("(")],lw=1)
    for s in r["spans"]: ax[0].axvspan(c["D"][s["start_bar"]]/60,c["D"][min(s["end_bar"],len(t)-1)]/60,color="k",alpha=.08)
    ax[0].legend(loc="lower right"); ax[0].set_ylabel("dB/bar")
    ax[1].plot(t,c["NOV"],label="novelty"); ax[1].plot(t,c["nC"],alpha=.5,label="chroma"); ax[1].plot(t,c["nM"],alpha=.5,label="mfcc")
    for b in r["boundaries"]: ax[1].axvline(c["D"][b["bar"]]/60,color="g",lw=1)
    ax[1].legend(loc="upper right"); ax[2].plot(t,np.clip(c["barbpm"],130,150)); ax[2].set_ylabel("BPM"); ax[2].set_xlabel("minutes")
    plt.tight_layout(); plt.savefig(f"out/{n}_overview.png",dpi=80)
    D=c["D"]; bt=np.array([D[b["bar"]] for b in r["boundaries"]])
    print(n,"drop->nearest boundary (bars):",[(d["mmss"],int(np.min(np.abs(np.array([b['bar'] for b in r['boundaries']])-d['bar'])))) for d in r["drops"]])
    print(n,"drop bar mod 8:",[d["bar"]%8 for d in r["drops"]])
