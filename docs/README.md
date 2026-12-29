# BoothSync docs

BoothSync edits multicam DJ sets: every camera synced to the mixer recording, the drops found, the edit cut on the beat, and the finished video saved or handed to Premiere Pro. These are its docs.

| Doc | What |
|---|---|
| [../README.md](../README.md) | What BoothSync does for multicam DJ sets, download, develop |
| [USER-GUIDE.md](USER-GUIDE.md) | How to use the app, step by step |
| [../CHANGELOG.md](../CHANGELOG.md) | What changed in each version since 1.0.0 |
| [STATE.md](STATE.md) | Where the project stands: latest release, open items, what is not verified yet |
| [Website](https://aaron-wickham.github.io/boothsync-releases/) | The public site (`site/`), its product images retaken from the app when the screens change |
| [../DESIGN.md](../DESIGN.md) | The design system ("Booth"): tokens, components, copy rules |
| [brand/USAGE.md](brand/USAGE.md) | The logo: which file for which use, color, clear space, don'ts |
| [../desktop/README.md](../desktop/README.md) | The Mac app, the installer, updates, and how a release goes out |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | How to report a problem or suggest a change |
| [../SECURITY.md](../SECURITY.md) | How to report a security problem privately |
| [verification.md](verification.md) | What was measured on real sets as each part was built |
| [audit-2026-11-22.md](audit-2026-11-22.md) | The full audit from November 2026, before 1.0, and what was done about it |

## Design specs

How each part was designed, written before it was built. Where a spec and the code disagree, the code (and DESIGN.md) is current.

| Date | Spec |
|---|---|
| 2026-11-16 | [BoothSync — Design](superpowers/specs/2026-11-16-boothsync-design.md) |
| 2026-11-16 | [BoothSync Phase 1.1 — Review fixes from real-set testing (design)](superpowers/specs/2026-11-16-boothsync-phase1.1-design.md) |
| 2026-11-16 | [BoothSync Phase 2 — Music analysis and auto-edit (design)](superpowers/specs/2026-11-16-boothsync-phase2-design.md) |
| 2026-11-16 | [BoothSync Phase 1 design: Projects, Import, Sync review, Timeline](superpowers/specs/2026-11-16-boothsync-ui-phase1-ux.md) |
| 2026-11-16 | [BoothSync Phase 2a design: Song map on the Timeline](superpowers/specs/2026-11-16-boothsync-ui-phase2a-ux.md) |
| 2026-11-17 | [BoothSync redesign: one design system, a guided step-by-step app](superpowers/specs/2026-11-17-boothsync-redesign-design.md) |
| 2026-11-17 | [BoothSync redesign, Phase 2: shell, Projects home, Import](superpowers/specs/2026-11-17-boothsync-redesign-phase2-design.md) |
| 2026-11-17 | [BoothSync Phase 2b design: the cut on the Timeline (EDIT lane, program monitor, generator controls)](superpowers/specs/2026-11-17-boothsync-ui-phase2b-ux.md) |
| 2026-11-17 | [BoothSync Phase 2c design: effects and the clip bank (Timeline)](superpowers/specs/2026-11-17-boothsync-ui-phase2c-ux.md) |
| 2026-11-18 | [BoothSync: crowd sound under the music, and matched camera color](superpowers/specs/2026-11-18-multicut-crowd-and-colour-design.md) |
| 2026-11-18 | [BoothSync: the Clips step (vertical Reels and TikToks around a drop)](superpowers/specs/2026-11-18-boothsync-clips-design.md) |
| 2026-11-18 | [BoothSync: full-set Premiere export, with the intro/outro fades](superpowers/specs/2026-11-18-boothsync-premiere-export-design.md) |
| 2026-11-18 | [BoothSync redesign, Phase 3: Sync review](superpowers/specs/2026-11-18-boothsync-redesign-phase3-design.md) |
| 2026-11-18 | [BoothSync redesign, Phase 4: Drops, Cuts, Motion on one timeline](superpowers/specs/2026-11-18-boothsync-redesign-phase4-design.md) |
| 2026-11-18 | [BoothSync: YouTube chapters for the full set](superpowers/specs/2026-11-18-boothsync-youtube-chapters-design.md) |
| 2026-12-27 | [Color: every camera read right, and a grading step](superpowers/specs/2026-12-27-colour-design.md) |
| 2026-12-27 | [Full export settings](superpowers/specs/2026-12-27-export-design.md) |

## Build plans

The step-by-step plans each part was built from.

| Date | Plan |
|---|---|
| 2026-11-16 | [BoothSync Phase 1 — Ingest, Sync & Synced Timeline Implementation Plan](superpowers/plans/2026-11-16-boothsync-phase1-ingest-sync.md) |
| 2026-11-16 | [BoothSync Phase 1.1 — Review Fixes Implementation Plan](superpowers/plans/2026-11-16-boothsync-phase1.1-review-fixes.md) |
| 2026-11-16 | [BoothSync Phase 2a — Music Analysis + Song Map Implementation Plan](superpowers/plans/2026-11-16-boothsync-phase2a-analysis-songmap.md) |
| 2026-11-17 | [BoothSync Motion Effect Implementation Plan](superpowers/plans/2026-11-17-boothsync-motion-effect.md) |
| 2026-11-17 | [BoothSync Phase 2b — Auto-cut Generator + Preview Implementation Plan](superpowers/plans/2026-11-17-boothsync-phase2b-generator-preview.md) |
| 2026-11-17 | [BoothSync Phase 2c — Effects + Clip Bank Implementation Plan](superpowers/plans/2026-11-17-boothsync-phase2c-effects-clips.md) |
| 2026-11-17 | [BoothSync Redesign Phase 1: Design System and Brand Implementation Plan](superpowers/plans/2026-11-17-boothsync-redesign-phase1-design-system.md) |
| 2026-11-17 | [BoothSync redesign Phase 2 (shell, Projects home, Import) Implementation Plan](superpowers/plans/2026-11-17-boothsync-redesign-phase2.md) |
| 2026-11-18 | [BoothSync Clips step Implementation Plan](superpowers/plans/2026-11-18-boothsync-clips.md) |
| 2026-11-18 | [BoothSync full-set Premiere export Implementation Plan](superpowers/plans/2026-11-18-boothsync-premiere-export.md) |
| 2026-11-18 | [BoothSync redesign Phase 3 (Sync review) Implementation Plan](superpowers/plans/2026-11-18-boothsync-redesign-phase3.md) |
| 2026-11-18 | [BoothSync redesign Phase 4a (steps + Drops first) Implementation Plan](superpowers/plans/2026-11-18-boothsync-redesign-phase4a.md) |
| 2026-11-18 | [BoothSync redesign Phase 4b (Cuts: the editing ladder) Implementation Plan](superpowers/plans/2026-11-18-boothsync-redesign-phase4b.md) |
| 2026-11-18 | [BoothSync redesign Phase 4c (Motion: the ladder; Flash removed) Implementation Plan](superpowers/plans/2026-11-18-boothsync-redesign-phase4c.md) |
| 2026-11-18 | [YouTube Chapters Implementation Plan](superpowers/plans/2026-11-18-boothsync-youtube-chapters.md) |
| 2026-12-27 | [Camera rows on the timeline](superpowers/plans/2026-12-27-camera-rows.md) |
| 2026-12-27 | [Right color in (color step 1)](superpowers/plans/2026-12-27-right-colour-in.md) |
| 2026-12-27 | [Every camera (color step 2)](superpowers/plans/2026-12-27-every-camera.md) |
| 2026-12-27 | [One color engine (color step 3)](superpowers/plans/2026-12-27-one-colour-engine.md) |
| 2026-12-27 | [The Color step (color step 4)](superpowers/plans/2026-12-27-colour-step.md) |
| 2026-12-27 | [Auto grade (color step 5)](superpowers/plans/2026-12-27-auto-grade.md) |
| 2026-12-27 | [Finer color control (color step 6)](superpowers/plans/2026-12-27-finer-colour.md) |
| 2026-12-27 | [Color out of the app (color step 7)](superpowers/plans/2026-12-27-colour-out.md) |
| 2026-12-27 | [Areas, curves by color, easing (color step 8)](superpowers/plans/2026-12-27-colour-areas.md) |
| 2026-12-27 | [Export, round 1: one encoder](superpowers/plans/2026-12-27-export-round-1-encoder.md) |
| 2026-12-27 | [Export, rounds 2 to 6: presets, All settings, watermark, queue, shapes](superpowers/plans/2026-12-27-export-rounds-2-to-6.md) |
| 2026-12-28 | [Export: color on the graphics chip](superpowers/plans/2026-12-28-export-color-on-gpu.md) |

## Spikes

| Date | Spike |
|---|---|
| 2026-11-16 | [BoothSync P2 spike — music-analysis approach C (beat_this + Demucs + rules)](superpowers/spikes/2026-11-16-phase2-analysis/report.md) |
