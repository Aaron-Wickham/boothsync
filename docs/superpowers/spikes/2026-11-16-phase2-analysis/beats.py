import sys, time, json, numpy as np, torch
from beat_this.inference import File2Beats
name, path = sys.argv[1], sys.argv[2]
dev = "mps" if torch.backends.mps.is_available() else "cpu"
t0=time.time(); f2b = File2Beats(checkpoint_path="final0", device=dev, dbn=False); t1=time.time()
beats, downbeats = f2b(path); t2=time.time()
np.save(f"out/{name}_beats.npy", np.asarray(beats)); np.save(f"out/{name}_downbeats.npy", np.asarray(downbeats))
json.dump({"device":dev,"load_s":t1-t0,"infer_s":t2-t1,"n_beats":len(beats),"n_down":len(downbeats)}, open(f"out/{name}_beats_meta.json","w"))
print(name, dev, t1-t0, t2-t1, len(beats), len(downbeats))
