# Changelog

All notable changes to Kilo-Kit will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2.0.0] - 2026-12-17

### Added
- **Kilo-Kit Dream & Evolve Engine (`kilo_dream_consolidate` — Tool #26):** 4-phase sleep-time consolidation (Orientation → Signal Clustering → Bi-Temporal Superseding & Soft-Archiving → Active-Only FTS5 Re-index), bounded Core Memory Profiles (`memory_profiles`, ≤15 bullets/scope pushed directly into sessions), lightweight SQLite graph edges (`memory_edges`: `SUPERSEDES`, `APPLIES_TO`, `DISTILLED_FROM`), and gated skill promotion into `skills/learned/`.
- **Multi-Subagent Coordination (`kilo_coordinate_subagents` — Tool #25):** 3 streamlined roles (`researcher`, `builder`, `reviewer`), 3 instant presets (`parallel_research`, `build_and_verify`, `deep_audit`), automatic `SKIP_SUBAGENTS` guardrail for 1-file tasks, write-ownership collision sequencing, cavecrew-style compressed output contracts, and SQLite mission/result synthesis (`subagent_missions`, `subagent_results`).
- **ACE Empirical Feedback Loop:** Added `helpfulMemoryIds`, `irrelevantMemoryIds`, and `supersedesReflectionId` to `kilo_record_reflection` with automatic archival after 2x harmful signals and precision telemetry in `kilo_memory_report`.
- **Upstream Skill Library Sync (182 Validated Skills):** Updated 48 upstream skills (`obra/superpowers` v7.1.0, `mattpocock/skills`, `anthropics/skills`, `JuliusBrussee/caveman`) and added `agent-frameworks/cavecrew` + `productivity/diagnosing-superpowers` while preserving custom frontend hard-gates.

### Fixed
- **Vietnamese & Technical Precision Retrieval:** Replaced ASCII-only tokenization and saturated BM25 boosting with Tech-Token + Vietnamese Bigram filtering, eliminating generic single-syllable false positives.
- **Git-Root Project Fingerprinting:** Walk upward to `.git` / project manifests and strictly refuse `os.homedir()` as a project scope.
- **Session Continuation & Rehydration:** Stopped overwriting original `session.message` with fallback text when continuing an existing `sessionId`; added SQLite session rehydration and slimmed `route_json` storage (~20x smaller per row).
- **Closed Skill-Routing Feedback:** Connected empirical `skillsEvaluated` scores from SQLite reflections into `routeIntent`, activated `operating-rule` facts, and fixed Unicode word boundaries for Vietnamese intent patterns.

---

## [Unreleased]

### Planned
- Multi-agent orchestration layer
- Visual workflow builder
- MCP integration
- Additional skill modules

---

## [1.0.0] - 2026-01-30

### Added

#### Core Architecture
- **Cognitive Flow Architecture (CFA)** - Novel paradigm treating interactions as continuous flows
- **Predictive Context Engine (PCE)** - Proactive context loading based on intent prediction
- **Skill Effectiveness Tracker (SET)** - Self-improving skill analytics system
- **Composable Behavior Units (CBU)** - Micro-behaviors that can be composed into workflows
- **Token Economy Manager (TEM)** - Intelligent cost/quality optimization with 4 quality modes
- **Decision Audit Trail (DAT)** - Full explainability for all agent decisions

#### Core Components
- `KILO_MASTER.md` - Master skill file with complete processing pipeline
- `intent-parser.md` - Intent classification and parsing system
- `decision-trail.md` - Decision logging and audit system
- `token-economy.md` - Token budget management system

#### Documentation
- `README.md` - Comprehensive project overview
- `QUICKSTART.md` - 15-minute getting started guide
- `CONTRIBUTING.md` - Contribution guidelines
- `ARCHITECTURE_DESIGN.md` - Detailed architecture documentation
- `COMPLETION_ASSESSMENT.md` - Project status and roadmap

#### Processing Pipeline
- 4-stage pipeline: INTAKE → ROUTE → EXECUTE → LEARN
- Adaptive skill dispatch with confidence boosting
- Quality gates at 4 levels (pre-execution, per-behavior, post-execution, pre-completion)
- Automatic quality mode selection based on task characteristics

#### Quality Modes
- Economy mode (0.6x tokens) - Simple, well-defined tasks
- Standard mode (1.0x tokens) - Most tasks (default)
- Premium mode (1.5x tokens) - Complex, multi-step tasks
- Critical mode (2.0x tokens) - Production issues, security

### Technical Details
- Model-agnostic design - works with any AI model provider
- No external dependencies required
- Markdown-based specification (portable, version-controllable)

---

## Version History Summary

| Version | Date | Highlights |
|---------|------|------------|
| 1.0.0 | 2026-01-30 | Initial release with CFA, 5 innovations |

---

## Migration Guide

### From No Framework to Kilo-Kit 1.0.0

1. Copy `src/core/KILO_MASTER.md` to your agent's config
2. Reference it in your agent's system prompt
3. Skills are automatically dispatched based on task keywords

### Upgrading Within 1.x

Minor and patch versions within 1.x will be backward compatible.
Check the specific version notes for any migration steps.

---

## Release Schedule

- **Major versions (x.0.0)**: Significant features, may include breaking changes
- **Minor versions (1.x.0)**: New features, backward compatible
- **Patch versions (1.0.x)**: Bug fixes, documentation updates

---

*For detailed release notes, see GitHub Releases.*
