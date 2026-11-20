# PyInstaller spec for the shared app's engine: one folder, Apple silicon.
# Build: cd engine && uv run --group bundle pyinstaller --noconfirm packaging/multicut-engine.spec
# (desktop/scripts/build-engine.sh does this and copies the result where electron-builder looks).
from PyInstaller.utils.hooks import collect_all, collect_submodules

datas, binaries, hiddenimports = [], [], []
# packages that load parts of themselves by name, or read files that ship beside their code
for pkg in ("beat_this", "demucs", "librosa", "lazy_loader", "julius", "rotary_embedding_torch",
            "soundfile", "soxr", "uvicorn", "Vision", "Quartz"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h
hiddenimports += collect_submodules("setcut")

a = Analysis(
    ["multicut_engine.py"],
    pathex=["../src"],
    datas=datas,
    binaries=binaries,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "matplotlib", "IPython", "pytest", "_pytest", "PyInstaller", "sympy.testing"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="multicut-engine",
    console=True,
    target_arch="arm64",
    codesign_identity=None,
)
coll = COLLECT(exe, a.binaries, a.datas, name="multicut-engine")
