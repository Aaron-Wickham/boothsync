# PyInstaller spec for the shared app's engine: one folder, Apple silicon.
# Build: cd engine && uv run --group bundle pyinstaller --noconfirm packaging/boothsync-engine.spec
# (desktop/scripts/build-engine.sh does this and copies the result where electron-builder looks).
import os

from PyInstaller.utils.hooks import collect_all, collect_submodules

datas, binaries, hiddenimports = [], [], []
# packages that load parts of themselves by name, or read files that ship beside their code
for pkg in ("beat_this", "demucs", "librosa", "lazy_loader", "julius", "rotary_embedding_torch",
            "soundfile", "soxr", "uvicorn", "Vision", "Quartz"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h
hiddenimports += collect_submodules("boothsync")

# ---- Parts nothing in BoothSync runs (audit R4) -------------------------------------------------------
# Checked on 2026-11-22 against torch 2.15.0 by blocking every name below at import and running a whole
# analysis (beat tracker, Demucs on the Apple GPU, features): none was asked for. What must stay, because
# `import torch` itself loads it: torch.testing (and _internal.common_dtype, _internal.logging_tensor),
# the core of torch.distributed (distributed_c10d, rpc, device_mesh, algorithms, autograd, _pycute, …)
# and torch/bin/torch_shm_manager (torch refuses to import without it). numba and llvmlite stay too:
# librosa imports numba at import time (librosa.beat, librosa.core use numba.jit / guvectorize).
# Names are listed one by one, never "everything but": a torch that adds a module keeps it.
# After a torch upgrade: the release's smoke test (desktop/scripts/smoke-engine.sh) fails the build when
# the frozen engine can no longer import torch; then re-check this list.
TORCH_UNUSED = [
    "torch._inductor",            # the compiler behind torch.compile (13 MB of source)
    "torch.onnx",
    "torch.utils.tensorboard",
    "torch.utils.benchmark",
    "torch.utils.bottleneck",
]
TORCH_UNUSED += ["torch.testing._internal." + m for m in (
    "autocast_test_lists", "autograd_function_db", "check_kernel_launches", "codegen", "common_cuda",
    "common_device_type", "common_dist_composable", "common_distributed", "common_fsdp", "common_jit",
    "common_methods_invocations", "common_mkldnn", "common_modules", "common_mps", "common_nn",
    "common_ops_unbacked", "common_optimizers", "common_profiler", "common_pruning", "common_quantization",
    "common_quantized", "common_subclass", "common_utils", "common_xpu", "composite_compliance",
    "custom_op_db", "custom_tensor", "data", "dist_utils", "distributed", "dynamo_pytree_test_utils",
    "dynamo_test_failures", "fake_config_module", "fake_config_module2", "fake_config_module3",
    "fake_config_module_with_implications", "generated", "hop_db", "hypothesis_utils", "inductor_utils",
    "jit_metaprogramming_utils", "jit_utils", "logging_utils", "opinfo", "optests", "py312_intrinsics",
    "quantization_torch_package_models", "static_module", "subclasses", "test_module", "torchbind_impls",
    "triton_utils", "two_tensor",
)]
TORCH_UNUSED += ["torch.distributed." + m for m in (
    "_checkpointable", "_composable", "_composable_state", "_functional_collectives",
    "_functional_collectives_impl", "_local_tensor", "_nccl4py", "_ops", "_serialization", "_shard",
    "_sharded_tensor", "_sharding_spec", "_state_dict_utils", "_symmetric_memory", "_tensor",
    "_token_switch", "_tools", "_transport", "_watchdog", "argparse_util", "checkpoint",
    "collective_utils", "debug", "elastic", "flight_recorder", "fsdp", "launch", "launcher", "nn", "optim",
    "pipelining", "run", "tensor",
)]
# Demucs's own audio reading and MP3 writing: the engine decodes with ffmpeg and writes with soundfile.
# (lameenc is also the one LGPL-3 part; leaving it out keeps it out of the app altogether.)
OTHER_UNUSED = ["sphn", "lameenc"]
UNUSED = TORCH_UNUSED + OTHER_UNUSED
# files (not modules) nothing runs: protobuf's compiler, shipped twice inside torch (8 MB)
UNUSED_FILES = ("torch/bin/protoc",)


def _unused_module(name):
    return any(name == u or name.startswith(u + ".") for u in UNUSED)


def _unused_file(dest):
    """`dest`: a file's place inside the frozen engine, e.g. torch/_inductor/codegen/common.py."""
    dest = dest.replace("\\", "/")
    if any(dest.startswith(f) for f in UNUSED_FILES):
        return True
    stem = dest.rsplit(".", 1)[0] if "." in dest.rsplit("/", 1)[-1] else dest
    return _unused_module(stem.replace("/", "."))


hiddenimports = [h for h in hiddenimports if not _unused_module(h)]

a = Analysis(
    ["boothsync_engine.py"],
    pathex=["../src"],
    datas=datas,
    binaries=binaries,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "matplotlib", "IPython", "pytest", "_pytest", "PyInstaller", "sympy.testing", *UNUSED],
    noarchive=False,
)
# torch's hook also collects its modules as source files and everything in its folder as data: the
# excludes above keep the modules out of the archive, this keeps their files out of the folder
a.pure = [m for m in a.pure if not _unused_module(m[0])]
a.datas = [d for d in a.datas if not _unused_file(d[0])]
a.binaries = [b for b in a.binaries if not _unused_file(b[0])]
# the small installer's engine is the libraries alone: BoothSync's code is in the app (BOOTHSYNC_CODE, boothsync_engine.py)
if os.environ.get("BOOTHSYNC_CODE_APART") == "1":
    a.pure = [m for m in a.pure if m[0].split(".")[0] != "boothsync"]
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="boothsync-engine",
    console=True,
    target_arch="arm64",
    codesign_identity=None,
)
coll = COLLECT(exe, a.binaries, a.datas, name="boothsync-engine")
