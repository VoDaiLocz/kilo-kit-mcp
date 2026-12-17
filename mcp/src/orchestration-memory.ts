import { mkdirSync } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import type {
  CheckpointInput,
  CheckpointRecord,
  CognitiveTriangulationInput,
  CognitiveTriangulationRecord,
  DAGOption,
  DreamRunRecord,
  LearningReflectionInput,
  LearningReflectionRecord,
  MemoryDecision,
  MemoryEdgeRecord,
  MemoryEdgeRelation,
  MemoryFact,
  MemoryFactInput,
  MemoryHealthMetrics,
  MemoryProfileInput,
  MemoryProfileRecord,
  MemoryProfileScope,
  MemoryReport,
  MemorySuggestion,
  MemorySuggestionInput,
  OrchestrationSessionRecord,
  SubagentMissionRecord,
  SubagentResultInput,
  SubagentResultRecord,
  TrajectoryInput,
  TrajectoryRecord,
  WorkflowOutcomeRecord,
} from "./orchestration-types.js";
import {
  analyzeDreamConsolidation,
  computeSurpriseScore,
  extractDomainSignals,
  MAX_PROFILE_ENTRIES_PER_SCOPE,
  type DreamConsolidationPlan,
} from "./memory-evolution.js";

export interface DreamExecutionResult {
  plan: DreamConsolidationPlan;
  run?: DreamRunRecord | undefined;
  applied: {
    superseded: number;
    archived: number;
    ftsReindexed: number;
  };
}

export interface SkillEffectivenessMetric {
  skillId: string;
  avgScore: number;
  samples: number;
}

export interface OrchestrationMemoryStore {
  rememberFact(fact: MemoryFactInput): void;
  suggest(input: MemorySuggestionInput): MemorySuggestion[];
  recordDecision(decision: MemoryDecision): void;
  recordSession(session: OrchestrationSessionRecord): void;
  getSessionRecord?(sessionId: string): OrchestrationSessionRecord | undefined;
  recordOutcome(outcome: WorkflowOutcomeRecord): void;
  recordReflection(reflection: LearningReflectionInput): LearningReflectionRecord;
  getReflections(filter?: { taskMode?: string; limit?: number; includeArchived?: boolean }): LearningReflectionRecord[];
  getSkillEffectiveness?(): Map<string, SkillEffectivenessMetric>;
  upsertProfile?(input: MemoryProfileInput): MemoryProfileRecord;
  getActiveProfiles?(projectFingerprint?: string): MemoryProfileRecord[];
  archiveProfile?(scope: MemoryProfileScope, scopeKey: string, entryKey: string): boolean;
  recordFeedback?(input: { memoryId: string; verdict: "helpful" | "harmful" }): boolean;
  supersedeReflection?(newerId: string, olderId: string, reason?: string): boolean;
  addMemoryEdge?(sourceId: string, relation: MemoryEdgeRelation, targetId: string, metadata?: Record<string, unknown>): MemoryEdgeRecord;
  runDream?(options?: { dryRun?: boolean; archiveNoise?: boolean }): DreamExecutionResult;
  recordTrajectory(trajectory: TrajectoryInput): TrajectoryRecord;
  getTrajectories(sessionId: string, limit?: number): TrajectoryRecord[];
  recordCheckpoint(checkpoint: CheckpointInput): CheckpointRecord;
  getCheckpoints(sessionId: string): CheckpointRecord[];
  recordTriangulation(triangulation: CognitiveTriangulationInput): CognitiveTriangulationRecord;
  getTriangulations(sessionId: string): CognitiveTriangulationRecord[];
  saveSubagentMission?(mission: SubagentMissionRecord): SubagentMissionRecord;
  getSubagentMission?(missionId: string): SubagentMissionRecord | undefined;
  listSubagentMissions?(limit?: number): SubagentMissionRecord[];
  recordSubagentResult?(result: SubagentResultInput): SubagentResultRecord;
  getSubagentResults?(missionId: string): SubagentResultRecord[];
  report(): MemoryReport;
}

export interface SqliteOrchestrationMemoryOptions {
  filePath: string;
}

export function createInMemoryOrchestrationMemory(initialFacts: MemoryFact[] = []): OrchestrationMemoryStore {
  const facts = new Map<string, MemoryFact>(initialFacts.map((fact) => [fact.key, clone(fact)]));
  const decisions: MemoryDecision[] = [];
  const suggestions: MemorySuggestion[] = [];
  const sessions = new Map<string, OrchestrationSessionRecord>();
  const outcomes: WorkflowOutcomeRecord[] = [];
  const reflections: LearningReflectionRecord[] = [];
  const trajectories: TrajectoryRecord[] = [];
  const checkpoints: CheckpointRecord[] = [];
  const triangulations: CognitiveTriangulationRecord[] = [];
  const subagentMissions = new Map<string, SubagentMissionRecord>();
  const subagentResults: SubagentResultRecord[] = [];
  const profiles = new Map<string, MemoryProfileRecord>();
  const edges: MemoryEdgeRecord[] = [];
  const dreamRuns: DreamRunRecord[] = [];

  const profileCompositeKey = (scope: MemoryProfileScope, scopeKey: string, entryKey: string) =>
    `${scope}:${scopeKey.toLowerCase()}:${entryKey.toLowerCase()}`;

  const inMemRecordFeedback = (input: { memoryId: string; verdict: "helpful" | "harmful" }): boolean => {
    const cleanId = extractIdToken(input.memoryId);
    const ref = reflections.find((r) => r.id === cleanId || r.id.startsWith(cleanId));
    if (ref) {
      if (input.verdict === "helpful") {
        ref.helpfulCount = (ref.helpfulCount ?? 0) + 1;
      } else {
        ref.harmfulCount = (ref.harmfulCount ?? 0) + 1;
        if (ref.harmfulCount >= 2 && !ref.archivedAt) {
          ref.archivedAt = new Date().toISOString();
        }
      }
      return true;
    }
    for (const p of profiles.values()) {
      if (p.id === cleanId || p.entryKey === input.memoryId) {
        if (input.verdict === "helpful") p.helpfulCount += 1;
        else p.harmfulCount += 1;
        return true;
      }
    }
    return false;
  };

  const inMemSupersede = (newerId: string, olderId: string, reason?: string): boolean => {
    const cleanOlder = extractIdToken(olderId);
    const older = reflections.find((r) => r.id === cleanOlder || r.id.startsWith(cleanOlder));
    if (!older) return false;
    const now = new Date().toISOString();
    older.invalidAt = now;
    edges.push({
      id: randomUUID(),
      sourceId: newerId,
      relation: "SUPERSEDES",
      targetId: older.id,
      ...(reason ? { metadata: { reason } } : {}),
      validAt: now,
      createdAt: now,
    });
    return true;
  };

  return {
    rememberFact(fact) {
      facts.set(fact.key, normalizeFact(fact, facts.get(fact.key)));
    },
    suggest(input) {
      const produced = buildSuggestions([...facts.values()], reflections, input, undefined, decisions);
      suggestions.splice(0, suggestions.length, ...produced.map(clone));
      return produced;
    },
    recordDecision(decision) {
      const exists = decisions.some(
        (d) => d.suggestionKey === decision.suggestionKey && d.decision === decision.decision && d.reason === decision.reason,
      );
      if (!exists) {
        decisions.push({ ...decision });
      }
    },
    recordSession(session) {
      sessions.set(session.id, clone(session));
    },
    getSessionRecord(sessionId) {
      const found = sessions.get(sessionId);
      return found ? clone(found) : undefined;
    },
    recordOutcome(outcome) {
      outcomes.push(clone(outcome));
    },
    recordReflection(reflection) {
      const hash = computeReflectionHash(reflection);
      const existing = reflections.find((r) => computeReflectionHash(r) === hash);
      if (existing) {
        return clone(existing);
      }
      const record: LearningReflectionRecord = {
        id: randomUUID(),
        sessionId: reflection.sessionId,
        taskMode: reflection.taskMode,
        taskSummary: reflection.taskSummary,
        correctApproach: reflection.correctApproach,
        wrongPathsEncountered: [...reflection.wrongPathsEncountered],
        skillsEvaluated: reflection.skillsEvaluated ? clone(reflection.skillsEvaluated) : [],
        lessonsLearned: reflection.lessonsLearned,
        ...(reflection.projectFingerprint ? { projectFingerprint: reflection.projectFingerprint } : {}),
        shownCount: 0,
        helpfulCount: 0,
        harmfulCount: 0,
        surpriseScore: computeSurpriseScore(reflection),
        createdAt: new Date().toISOString(),
      };
      reflections.push(record);
      for (const hid of reflection.helpfulMemoryIds ?? []) {
        inMemRecordFeedback({ memoryId: hid, verdict: "helpful" });
      }
      for (const iid of reflection.irrelevantMemoryIds ?? []) {
        inMemRecordFeedback({ memoryId: iid, verdict: "harmful" });
      }
      if (reflection.supersedesReflectionId) {
        inMemSupersede(record.id, reflection.supersedesReflectionId, "Explicit supersession via reflection");
      }
      return clone(record);
    },
    getReflections(filter) {
      let filtered = [...reflections];
      if (!filter?.includeArchived) {
        filtered = filtered.filter((r) => !r.invalidAt && !r.archivedAt);
      }
      if (filter?.taskMode) {
        filtered = filtered.filter((r) => r.taskMode === filter.taskMode);
      }
      filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return filtered.slice(0, filter?.limit ?? 50).map(clone);
    },
    getSkillEffectiveness() {
      return computeSkillEffectiveness(reflections);
    },
    upsertProfile(input) {
      const now = new Date().toISOString();
      const key = profileCompositeKey(input.scope, input.scopeKey, input.entryKey);
      const existing = profiles.get(key);
      const rec: MemoryProfileRecord = {
        id: existing?.id ?? randomUUID(),
        scope: input.scope,
        scopeKey: input.scopeKey,
        entryKey: input.entryKey,
        content: input.content.trim(),
        confidence: input.confidence ?? existing?.confidence ?? 0.9,
        helpfulCount: existing?.helpfulCount ?? 0,
        harmfulCount: existing?.harmfulCount ?? 0,
        source: input.source ?? "curated",
        status: "active",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      profiles.set(key, rec);
      // Enforce bounded cap (max 15 active entries per scope)
      const sameScope = [...profiles.values()]
        .filter((p) => p.status === "active" && p.scope === input.scope && p.scopeKey.toLowerCase() === input.scopeKey.toLowerCase())
        .sort((a, b) => b.helpfulCount - a.helpfulCount || b.updatedAt.localeCompare(a.updatedAt));
      if (sameScope.length > MAX_PROFILE_ENTRIES_PER_SCOPE) {
        for (const extra of sameScope.slice(MAX_PROFILE_ENTRIES_PER_SCOPE)) {
          extra.status = "archived";
        }
      }
      return clone(rec);
    },
    getActiveProfiles(projectFingerprint) {
      const targetProj = projectFingerprint?.trim().toLowerCase();
      return [...profiles.values()]
        .filter((p) => {
          if (p.status !== "active") return false;
          if (p.scope === "global_user") return true;
          return Boolean(targetProj && p.scope === "project" && p.scopeKey.toLowerCase() === targetProj);
        })
        .sort((a, b) => (a.scope === b.scope ? b.helpfulCount - a.helpfulCount : a.scope === "global_user" ? -1 : 1))
        .map(clone);
    },
    archiveProfile(scope, scopeKey, entryKey) {
      const key = profileCompositeKey(scope, scopeKey, entryKey);
      const existing = profiles.get(key);
      if (!existing) return false;
      existing.status = "archived";
      existing.updatedAt = new Date().toISOString();
      return true;
    },
    recordFeedback: inMemRecordFeedback,
    supersedeReflection: inMemSupersede,
    addMemoryEdge(sourceId, relation, targetId, metadata) {
      const now = new Date().toISOString();
      const edge: MemoryEdgeRecord = {
        id: randomUUID(),
        sourceId,
        relation,
        targetId,
        ...(metadata ? { metadata: clone(metadata) } : {}),
        validAt: now,
        createdAt: now,
      };
      edges.push(edge);
      return clone(edge);
    },
    runDream(options = {}) {
      const plan = analyzeDreamConsolidation(reflections, [...profiles.values()], options);
      let superseded = 0;
      let archived = 0;
      if (!options.dryRun) {
        const now = new Date().toISOString();
        for (const pair of plan.supersedePairs) {
          if (inMemSupersede(pair.newerId, pair.olderId, pair.reason)) superseded++;
        }
        for (const cand of plan.archiveCandidates) {
          const r = reflections.find((item) => item.id === cand.reflectionId);
          if (r && !r.archivedAt) {
            r.archivedAt = now;
            archived++;
          }
        }
      }
      const run: DreamRunRecord = {
        id: randomUUID(),
        mode: options.dryRun ? "dry_run" : "applied",
        reflectionsScanned: plan.reflectionsScanned,
        archivedCount: archived,
        supersededCount: superseded,
        promotedProfiles: 0,
        skillCandidatesCount: plan.clusters.filter((c) => c.recommendedAction === "promote_skill").length,
        summary: `Scanned ${plan.reflectionsScanned} reflections (${plan.activeBefore} active): ${plan.supersedePairs.length} superseded, ${plan.archiveCandidates.length} archive candidates, ${plan.clusters.length} recurring clusters.`,
        createdAt: new Date().toISOString(),
      };
      dreamRuns.push(run);
      return { plan, run: clone(run), applied: { superseded, archived, ftsReindexed: 0 } };
    },
    recordTrajectory(trajectory) {
      const record: TrajectoryRecord = {
        id: randomUUID(),
        sessionId: trajectory.sessionId,
        stepNumber: trajectory.stepNumber,
        toolName: trajectory.toolName,
        toolArgs: clone(trajectory.toolArgs),
        toolArgsHash: trajectory.toolArgsHash,
        toolResultSummary: trajectory.toolResultSummary,
        status: trajectory.status,
        durationMs: trajectory.durationMs,
        sentinelVerdict: trajectory.sentinelVerdict ? clone(trajectory.sentinelVerdict) : undefined,
        createdAt: new Date().toISOString(),
      };
      trajectories.push(record);
      if (trajectories.length > 5000) {
        trajectories.shift();
      }
      return clone(record);
    },
    getTrajectories(sessionId, limit = 50) {
      return trajectories
        .filter((t) => t.sessionId === sessionId)
        .sort((a, b) => a.stepNumber - b.stepNumber)
        .slice(0, limit)
        .map(clone);
    },
    recordCheckpoint(checkpoint) {
      const record: CheckpointRecord = {
        id: randomUUID(),
        sessionId: checkpoint.sessionId,
        checkpointName: checkpoint.checkpointName,
        state: checkpoint.state,
        groundedFiles: [...checkpoint.groundedFiles],
        circuitBreakerState: checkpoint.circuitBreakerState,
        metadata: checkpoint.metadata ? clone(checkpoint.metadata) : undefined,
        createdAt: new Date().toISOString(),
      };
      checkpoints.push(record);
      return clone(record);
    },
    getCheckpoints(sessionId) {
      return checkpoints
        .filter((c) => c.sessionId === sessionId)
        .map(clone);
    },
    recordTriangulation(triangulation) {
      const internalMemory = Array.isArray(triangulation.internalMemoryLearned)
        ? triangulation.internalMemoryLearned
        : triangulation.internalMemoryLearned
          ? [triangulation.internalMemoryLearned]
          : [];
      const externalGrounding = Array.isArray(triangulation.externalGroundingPatterns)
        ? triangulation.externalGroundingPatterns
        : triangulation.externalGroundingPatterns
          ? [triangulation.externalGroundingPatterns]
          : [];
      const record: CognitiveTriangulationRecord = {
        id: randomUUID(),
        sessionId: triangulation.sessionId,
        taskDescription: triangulation.taskDescription,
        confidenceScore: triangulation.confidenceScore,
        internalMemory,
        externalGrounding,
        dagOptions: clone(triangulation.dagOptions),
        chosenOption: triangulation.chosenOption,
        escalationTriggered: Boolean(triangulation.requiresResearchEscalation || triangulation.confidenceScore < 0.7),
        researchFindings: triangulation.researchFindings,
        adversarialRiskScore: triangulation.adversarialRiskScore,
        createdAt: new Date().toISOString(),
      };
      triangulations.push(record);
      return clone(record);
    },
    getTriangulations(sessionId) {
      return triangulations
        .filter((t) => t.sessionId === sessionId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(clone);
    },
    saveSubagentMission(mission) {
      subagentMissions.set(mission.id, clone(mission));
      return clone(mission);
    },
    getSubagentMission(missionId) {
      const m = subagentMissions.get(missionId);
      return m ? clone(m) : undefined;
    },
    listSubagentMissions(limit = 10) {
      return [...subagentMissions.values()]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit)
        .map(clone);
    },
    recordSubagentResult(input) {
      const record: SubagentResultRecord = {
        id: randomUUID(),
        ...input,
        findings: input.findings ? [...input.findings] : [],
        filesModified: input.filesModified ? [...input.filesModified] : [],
        rulings: input.rulings ? [...input.rulings] : [],
        createdAt: new Date().toISOString(),
      };
      subagentResults.push(record);
      return clone(record);
    },
    getSubagentResults(missionId) {
      return subagentResults.filter((r) => r.missionId === missionId).map(clone);
    },
    report() {
      const sessionValues = [...sessions.values()];
      const profileValues = [...profiles.values()];
      return {
        facts: [...facts.values()].map(clone),
        decisions: decisions.map((decision) => ({ ...decision })),
        suggestions: suggestions.map(clone),
        sessions: sessionValues.map(clone),
        outcomes: outcomes.map(clone),
        reflections: reflections.map(clone),
        profiles: profileValues.map(clone),
        edges: edges.map(clone),
        dreamRuns: dreamRuns.map(clone),
        healthMetrics: computeHealthMetrics(sessionValues, reflections, outcomes, profileValues, edges, dreamRuns),
      };
    },
  };
}

export async function createSqliteOrchestrationMemory(
  options: SqliteOrchestrationMemoryOptions,
): Promise<OrchestrationMemoryStore> {
  let sqlite: typeof import("node:sqlite") | undefined;
  try {
    sqlite = await import("node:sqlite");
  } catch {
    return createInMemoryOrchestrationMemory();
  }

  mkdirSync(path.dirname(options.filePath), { recursive: true });
  const database = new sqlite.DatabaseSync(options.filePath);
  database.exec(`
    CREATE TABLE IF NOT EXISTS memory_facts (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      key TEXT NOT NULL UNIQUE,
      value_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_decisions (
      id TEXT PRIMARY KEY,
      suggestion_key TEXT NOT NULL,
      decision TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orchestration_sessions (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      message TEXT NOT NULL,
      task_mode TEXT NOT NULL,
      route_json TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      memory_suggestions_json TEXT NOT NULL,
      final_workflow_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_outcomes (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      task_mode TEXT NOT NULL,
      workflow_json TEXT NOT NULL,
      verification_json TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS learning_reflections (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      task_mode TEXT NOT NULL,
      task_summary TEXT NOT NULL,
      correct_approach TEXT NOT NULL,
      wrong_paths_json TEXT NOT NULL,
      skills_evaluated_json TEXT NOT NULL,
      lessons_learned TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Hermes-Agent inspired: FTS5 Full-Text Search with BM25 ranking for reflections
    CREATE VIRTUAL TABLE IF NOT EXISTS learning_reflections_fts USING fts5(
      reflection_id UNINDEXED,
      task_mode,
      task_summary,
      correct_approach,
      lessons_learned,
      tokenize = 'unicode61'
    );

    -- Sync any existing reflections into FTS5 table
    INSERT INTO learning_reflections_fts (reflection_id, task_mode, task_summary, correct_approach, lessons_learned)
    SELECT id, task_mode, task_summary, correct_approach, lessons_learned
    FROM learning_reflections
    WHERE id NOT IN (SELECT reflection_id FROM learning_reflections_fts);

    CREATE TABLE IF NOT EXISTS katl_trajectories (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      step_number INTEGER NOT NULL,
      tool_name TEXT NOT NULL,
      tool_args_json TEXT NOT NULL,
      tool_args_hash TEXT NOT NULL,
      tool_result_summary TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      sentinel_verdict_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_katl_trajectories_session ON katl_trajectories(session_id, step_number);

    CREATE TABLE IF NOT EXISTS katl_checkpoints (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      checkpoint_name TEXT NOT NULL,
      state TEXT NOT NULL,
      grounded_files_json TEXT NOT NULL,
      circuit_breaker_state TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_katl_checkpoints_session ON katl_checkpoints(session_id, created_at);

    CREATE TABLE IF NOT EXISTS cognitive_triangulations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      task_description TEXT NOT NULL,
      confidence_score REAL NOT NULL,
      internal_memory_json TEXT NOT NULL,
      external_grounding_json TEXT NOT NULL,
      dag_options_json TEXT NOT NULL,
      chosen_option TEXT NOT NULL,
      escalation_triggered INTEGER NOT NULL DEFAULT 0,
      research_findings TEXT,
      adversarial_risk_score REAL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cognitive_triangulations_session ON cognitive_triangulations(session_id, created_at);

    CREATE TABLE IF NOT EXISTS subagent_missions (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      objective TEXT NOT NULL,
      mode TEXT NOT NULL,
      compressed_contracts INTEGER NOT NULL DEFAULT 1,
      tasks_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_subagent_missions_session ON subagent_missions(session_id, updated_at);

    CREATE TABLE IF NOT EXISTS subagent_results (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      files_modified_json TEXT NOT NULL,
      rulings_json TEXT NOT NULL,
      confidence REAL,
      token_estimate INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_subagent_results_mission ON subagent_results(mission_id, created_at);

    CREATE INDEX IF NOT EXISTS idx_learning_reflections_mode_time ON learning_reflections(task_mode, created_at);
    CREATE INDEX IF NOT EXISTS idx_orchestration_sessions_state_time ON orchestration_sessions(state, created_at);
    CREATE INDEX IF NOT EXISTS idx_workflow_outcomes_session ON workflow_outcomes(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_memory_facts_kind ON memory_facts(kind);
    CREATE INDEX IF NOT EXISTS idx_memory_decisions_key ON memory_decisions(suggestion_key);

    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
  `);

  // Backward-compatible schema migration for existing SQLite databases
  const existingCols = new Set(
    (database.prepare("PRAGMA table_info(learning_reflections)").all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!existingCols.has("project_fingerprint")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN project_fingerprint TEXT");
  }
  if (!existingCols.has("shown_count")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN shown_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!existingCols.has("helpful_count")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN helpful_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!existingCols.has("content_hash")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN content_hash TEXT");
  }
  if (!existingCols.has("harmful_count")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN harmful_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!existingCols.has("invalid_at")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN invalid_at TEXT");
  }
  if (!existingCols.has("archived_at")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN archived_at TEXT");
  }
  if (!existingCols.has("surprise_score")) {
    database.exec("ALTER TABLE learning_reflections ADD COLUMN surprise_score REAL");
  }
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_learning_reflections_hash ON learning_reflections(content_hash);
    CREATE INDEX IF NOT EXISTS idx_learning_reflections_project ON learning_reflections(project_fingerprint);
    CREATE INDEX IF NOT EXISTS idx_learning_reflections_active ON learning_reflections(invalid_at, archived_at);

    CREATE TABLE IF NOT EXISTS memory_profiles (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      entry_key TEXT NOT NULL,
      content TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.9,
      helpful_count INTEGER NOT NULL DEFAULT 0,
      harmful_count INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(scope, scope_key, entry_key)
    );
    CREATE INDEX IF NOT EXISTS idx_memory_profiles_scope ON memory_profiles(scope, scope_key, status);

    CREATE TABLE IF NOT EXISTS memory_edges (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      target_id TEXT NOT NULL,
      metadata_json TEXT,
      valid_at TEXT NOT NULL,
      invalid_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_edges_source ON memory_edges(source_id, relation);
    CREATE INDEX IF NOT EXISTS idx_memory_edges_target ON memory_edges(target_id, relation);

    CREATE TABLE IF NOT EXISTS dream_runs (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      reflections_scanned INTEGER NOT NULL,
      archived_count INTEGER NOT NULL,
      superseded_count INTEGER NOT NULL,
      promoted_profiles INTEGER NOT NULL,
      skill_candidates_count INTEGER NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const removeFromFts = (reflectionId: string): void => {
    try {
      database.prepare("DELETE FROM learning_reflections_fts WHERE reflection_id = ?").run(reflectionId);
    } catch {
      // Non-fatal if FTS unavailable
    }
  };

  const sqliteAddEdge = (
    sourceId: string,
    relation: MemoryEdgeRelation,
    targetId: string,
    metadata?: Record<string, unknown>,
  ): MemoryEdgeRecord => {
    const id = randomUUID();
    const now = new Date().toISOString();
    database
      .prepare(
        `INSERT INTO memory_edges (id, source_id, relation, target_id, metadata_json, valid_at, invalid_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(id, sourceId, relation, targetId, metadata ? JSON.stringify(metadata) : null, now, now);
    return {
      id,
      sourceId,
      relation,
      targetId,
      ...(metadata ? { metadata: clone(metadata) } : {}),
      validAt: now,
      createdAt: now,
    };
  };

  const sqliteRecordFeedback = (input: { memoryId: string; verdict: "helpful" | "harmful" }): boolean => {
    const cleanId = extractIdToken(input.memoryId);
    const refRow = database
      .prepare("SELECT id, harmful_count FROM learning_reflections WHERE id = ? OR id LIKE ? LIMIT 1")
      .get(cleanId, `${cleanId}%`) as { id: string; harmful_count: number | null } | undefined;
    if (refRow) {
      if (input.verdict === "helpful") {
        database
          .prepare("UPDATE learning_reflections SET helpful_count = COALESCE(helpful_count, 0) + 1 WHERE id = ?")
          .run(refRow.id);
      } else {
        const nextHarmful = (refRow.harmful_count ?? 0) + 1;
        if (nextHarmful >= 2) {
          database
            .prepare("UPDATE learning_reflections SET harmful_count = ?, archived_at = COALESCE(archived_at, ?) WHERE id = ?")
            .run(nextHarmful, new Date().toISOString(), refRow.id);
          removeFromFts(refRow.id);
        } else {
          database.prepare("UPDATE learning_reflections SET harmful_count = ? WHERE id = ?").run(nextHarmful, refRow.id);
        }
      }
      return true;
    }

    const profRow = database
      .prepare("SELECT id FROM memory_profiles WHERE id = ? OR entry_key = ? LIMIT 1")
      .get(cleanId, input.memoryId) as { id: string } | undefined;
    if (profRow) {
      const col = input.verdict === "helpful" ? "helpful_count" : "harmful_count";
      database
        .prepare(`UPDATE memory_profiles SET ${col} = COALESCE(${col}, 0) + 1, updated_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), profRow.id);
      return true;
    }
    return false;
  };

  const sqliteSupersede = (newerId: string, olderId: string, reason?: string): boolean => {
    const cleanOlder = extractIdToken(olderId);
    const olderRow = database
      .prepare("SELECT id FROM learning_reflections WHERE (id = ? OR id LIKE ?) AND invalid_at IS NULL LIMIT 1")
      .get(cleanOlder, `${cleanOlder}%`) as { id: string } | undefined;
    if (!olderRow) return false;
    const now = new Date().toISOString();
    database.prepare("UPDATE learning_reflections SET invalid_at = ? WHERE id = ?").run(now, olderRow.id);
    removeFromFts(olderRow.id);
    sqliteAddEdge(newerId, "SUPERSEDES", olderRow.id, reason ? { reason } : undefined);
    return true;
  };

  return {
    rememberFact(fact) {
      const existing = factByKey(database, fact.key);
      const normalized = normalizeFact(fact, existing);
      database
        .prepare(
          `INSERT INTO memory_facts (id, kind, key, value_json, confidence, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             kind = excluded.kind,
             value_json = excluded.value_json,
             confidence = excluded.confidence,
             source = excluded.source,
             updated_at = excluded.updated_at`,
        )
        .run(
          normalized.id,
          normalized.kind,
          normalized.key,
          JSON.stringify(normalized.value),
          normalized.confidence,
          normalized.source,
          normalized.createdAt,
          normalized.updatedAt,
        );
    },
    suggest(input) {
      const facts = allFacts(database);
      const decisions = allDecisions(database);
      // Avoid loading entire reflections table into RAM when FTS5 handles query
      const suggestions = buildSuggestions(facts, undefined, input, database, decisions);
      // Track exposure count cheaply for returned lesson suggestions
      for (const s of suggestions) {
        const refId = typeof s.value?.reflectionId === "string" ? s.value.reflectionId : undefined;
        if (refId) {
          try {
            database
              .prepare("UPDATE learning_reflections SET shown_count = COALESCE(shown_count, 0) + 1 WHERE id = ?")
              .run(refId);
          } catch {
            // Non-fatal telemetry update
          }
        }
      }
      return suggestions;
    },
    recordDecision(decision) {
      const existing = database
        .prepare(
          "SELECT id FROM memory_decisions WHERE suggestion_key = ? AND decision = ? AND COALESCE(reason, '') = ? LIMIT 1",
        )
        .get(decision.suggestionKey, decision.decision, decision.reason ?? "") as { id: string } | undefined;
      if (existing) {
        return;
      }
      database
        .prepare(
          `INSERT INTO memory_decisions (id, suggestion_key, decision, reason, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), decision.suggestionKey, decision.decision, decision.reason ?? null, new Date().toISOString());
    },
    recordSession(session) {
      database
        .prepare(
          `INSERT INTO orchestration_sessions
             (id, state, message, task_mode, route_json, questions_json, answers_json, memory_suggestions_json, final_workflow_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             state = excluded.state,
             message = excluded.message,
             task_mode = excluded.task_mode,
             route_json = excluded.route_json,
             questions_json = excluded.questions_json,
             answers_json = excluded.answers_json,
             memory_suggestions_json = excluded.memory_suggestions_json,
             final_workflow_json = excluded.final_workflow_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          session.id,
          session.state,
          session.message,
          session.taskMode,
          JSON.stringify(session.route),
          JSON.stringify(session.questions),
          JSON.stringify(session.answers),
          JSON.stringify(session.memorySuggestions),
          JSON.stringify(session.finalWorkflow),
          session.createdAt,
          session.updatedAt,
        );
    },
    getSessionRecord(sessionId) {
      const row = database
        .prepare("SELECT * FROM orchestration_sessions WHERE id = ? LIMIT 1")
        .get(sessionId) as SqliteSessionRow | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        state: row.state,
        message: row.message,
        taskMode: row.task_mode,
        route: JSON.parse(row.route_json) as Record<string, unknown>,
        questions: JSON.parse(row.questions_json) as unknown[],
        answers: JSON.parse(row.answers_json) as Record<string, string>,
        memorySuggestions: JSON.parse(row.memory_suggestions_json) as MemorySuggestion[],
        finalWorkflow: JSON.parse(row.final_workflow_json) as unknown[],
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },
    recordOutcome(outcome) {
      database
        .prepare(
          `INSERT INTO workflow_outcomes
             (id, session_id, task_mode, workflow_json, verification_json, outcome, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          outcome.id,
          outcome.sessionId,
          outcome.taskMode,
          JSON.stringify(outcome.workflow),
          JSON.stringify(outcome.verification),
          outcome.outcome,
          outcome.createdAt,
        );
    },
    recordReflection(reflection) {
      const contentHash = computeReflectionHash(reflection);
      const duplicate = database
        .prepare("SELECT * FROM learning_reflections WHERE content_hash = ? LIMIT 1")
        .get(contentHash) as SqliteReflectionRow | undefined;
      if (duplicate) {
        return rowToReflection(duplicate);
      }

      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const surpriseScore = computeSurpriseScore(reflection);
      database
        .prepare(
          `INSERT INTO learning_reflections
             (id, session_id, task_mode, task_summary, correct_approach, wrong_paths_json, skills_evaluated_json, lessons_learned, project_fingerprint, shown_count, helpful_count, harmful_count, surprise_score, content_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)`,
        )
        .run(
          id,
          reflection.sessionId ?? null,
          reflection.taskMode,
          reflection.taskSummary,
          reflection.correctApproach,
          JSON.stringify(reflection.wrongPathsEncountered),
          JSON.stringify(reflection.skillsEvaluated ?? []),
          reflection.lessonsLearned,
          reflection.projectFingerprint ?? null,
          surpriseScore,
          contentHash,
          createdAt,
        );

      try {
        database
          .prepare(
            `INSERT INTO learning_reflections_fts
               (reflection_id, task_mode, task_summary, correct_approach, lessons_learned)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(id, reflection.taskMode, reflection.taskSummary, reflection.correctApproach, reflection.lessonsLearned);
      } catch {
        // Fallback gracefully if FTS is unavailable
      }

      if (reflection.projectFingerprint) {
        sqliteAddEdge(id, "APPLIES_TO", `project:${reflection.projectFingerprint}`);
      }
      for (const hid of reflection.helpfulMemoryIds ?? []) {
        sqliteRecordFeedback({ memoryId: hid, verdict: "helpful" });
      }
      for (const iid of reflection.irrelevantMemoryIds ?? []) {
        sqliteRecordFeedback({ memoryId: iid, verdict: "harmful" });
      }
      if (reflection.supersedesReflectionId) {
        sqliteSupersede(id, reflection.supersedesReflectionId, "Explicit supersession via reflection");
      }

      return {
        id,
        sessionId: reflection.sessionId,
        taskMode: reflection.taskMode,
        taskSummary: reflection.taskSummary,
        correctApproach: reflection.correctApproach,
        wrongPathsEncountered: [...reflection.wrongPathsEncountered],
        skillsEvaluated: reflection.skillsEvaluated ? clone(reflection.skillsEvaluated) : [],
        lessonsLearned: reflection.lessonsLearned,
        ...(reflection.projectFingerprint ? { projectFingerprint: reflection.projectFingerprint } : {}),
        shownCount: 0,
        helpfulCount: 0,
        harmfulCount: 0,
        surpriseScore,
        createdAt,
      };
    },
    getReflections(filter) {
      const clauses: string[] = [];
      const params: (string | number)[] = [];
      if (!filter?.includeArchived) {
        clauses.push("invalid_at IS NULL AND archived_at IS NULL");
      }
      if (filter?.taskMode) {
        clauses.push("task_mode = ?");
        params.push(filter.taskMode);
      }
      let query = "SELECT * FROM learning_reflections";
      if (clauses.length > 0) {
        query += ` WHERE ${clauses.join(" AND ")}`;
      }
      query += " ORDER BY created_at DESC LIMIT ?";
      params.push(filter?.limit ?? 50);

      const statement = database.prepare(query);
      const rows = (statement.all as (...args: unknown[]) => unknown[])(...params) as unknown as SqliteReflectionRow[];
      return rows.map(rowToReflection);
    },
    getSkillEffectiveness() {
      const rows = database
        .prepare("SELECT skills_evaluated_json FROM learning_reflections WHERE skills_evaluated_json IS NOT NULL AND skills_evaluated_json != '[]'")
        .all() as Array<{ skills_evaluated_json: string }>;
      const pseudo: Array<{ skillsEvaluated?: LearningReflectionRecord["skillsEvaluated"] }> = [];
      for (const r of rows) {
        try {
          pseudo.push({ skillsEvaluated: JSON.parse(r.skills_evaluated_json || "[]") as LearningReflectionRecord["skillsEvaluated"] });
        } catch {
          // ignore malformed json
        }
      }
      return computeSkillEffectiveness(pseudo);
    },
    upsertProfile(input) {
      const now = new Date().toISOString();
      const scopeKey = input.scope === "global_user" ? "default" : input.scopeKey.trim();
      const existing = database
        .prepare("SELECT * FROM memory_profiles WHERE scope = ? AND scope_key = ? AND entry_key = ? LIMIT 1")
        .get(input.scope, scopeKey, input.entryKey.trim()) as SqliteProfileRow | undefined;
      const id = existing?.id ?? randomUUID();
      const confidence = input.confidence ?? existing?.confidence ?? 0.9;
      const source = input.source ?? "curated";
      database
        .prepare(
          `INSERT INTO memory_profiles
             (id, scope, scope_key, entry_key, content, confidence, helpful_count, harmful_count, source, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
           ON CONFLICT(scope, scope_key, entry_key) DO UPDATE SET
             content = excluded.content,
             confidence = excluded.confidence,
             source = excluded.source,
             status = 'active',
             updated_at = excluded.updated_at`,
        )
        .run(
          id,
          input.scope,
          scopeKey,
          input.entryKey.trim(),
          input.content.trim(),
          confidence,
          existing?.helpful_count ?? 0,
          existing?.harmful_count ?? 0,
          source,
          existing?.created_at ?? now,
          now,
        );

      // Enforce hard cap (max 15 active entries per scope, Claude Code / OpenAI style)
      const activeRows = (
        database
          .prepare(
            "SELECT id FROM memory_profiles WHERE scope = ? AND scope_key = ? AND status = 'active' ORDER BY helpful_count DESC, updated_at DESC",
          )
          .all as (...args: unknown[]) => unknown[]
      )(input.scope, scopeKey) as Array<{ id: string }>;
      if (activeRows.length > MAX_PROFILE_ENTRIES_PER_SCOPE) {
        for (const extra of activeRows.slice(MAX_PROFILE_ENTRIES_PER_SCOPE)) {
          database
            .prepare("UPDATE memory_profiles SET status = 'archived', updated_at = ? WHERE id = ?")
            .run(now, extra.id);
        }
      }

      const saved = database
        .prepare("SELECT * FROM memory_profiles WHERE id = ? LIMIT 1")
        .get(id) as unknown as SqliteProfileRow;
      return rowToProfile(saved);
    },
    getActiveProfiles(projectFingerprint) {
      const targetProj = projectFingerprint?.trim();
      const rows = targetProj
        ? ((
            database
              .prepare(
                `SELECT * FROM memory_profiles
                 WHERE status = 'active'
                   AND (scope = 'global_user' OR (scope = 'project' AND LOWER(scope_key) = LOWER(?)))
                 ORDER BY CASE WHEN scope = 'global_user' THEN 0 ELSE 1 END, helpful_count DESC, updated_at DESC`,
              )
              .all as (...args: unknown[]) => unknown[]
          )(targetProj) as SqliteProfileRow[])
        : (database
            .prepare(
              `SELECT * FROM memory_profiles
               WHERE status = 'active' AND scope = 'global_user'
               ORDER BY helpful_count DESC, updated_at DESC`,
            )
            .all() as unknown as SqliteProfileRow[]);
      return rows.map(rowToProfile);
    },
    archiveProfile(scope, scopeKey, entryKey) {
      const normScopeKey = scope === "global_user" ? "default" : scopeKey.trim();
      const res = database
        .prepare(
          "UPDATE memory_profiles SET status = 'archived', updated_at = ? WHERE scope = ? AND LOWER(scope_key) = LOWER(?) AND entry_key = ? AND status = 'active'",
        )
        .run(new Date().toISOString(), scope, normScopeKey, entryKey.trim());
      return Number(res.changes ?? 0) > 0;
    },
    recordFeedback: sqliteRecordFeedback,
    supersedeReflection: sqliteSupersede,
    addMemoryEdge: sqliteAddEdge,
    runDream(options = {}) {
      const allRefs = allReflections(database);
      const allProfs = allProfiles(database);
      const plan = analyzeDreamConsolidation(allRefs, allProfs, options);

      let superseded = 0;
      let archived = 0;
      let ftsReindexed = 0;
      const now = new Date().toISOString();

      if (!options.dryRun) {
        for (const pair of plan.supersedePairs) {
          if (sqliteSupersede(pair.newerId, pair.olderId, pair.reason)) {
            superseded++;
          }
        }
        for (const cand of plan.archiveCandidates) {
          const res = database
            .prepare("UPDATE learning_reflections SET archived_at = ? WHERE id = ? AND archived_at IS NULL")
            .run(now, cand.reflectionId);
          if (Number(res.changes ?? 0) > 0) {
            archived++;
          }
        }
        // Rebuild FTS5 cleanly with ONLY active (non-archived, non-superseded) reflections
        try {
          database.exec("DELETE FROM learning_reflections_fts");
          database.exec(`
            INSERT INTO learning_reflections_fts (reflection_id, task_mode, task_summary, correct_approach, lessons_learned)
            SELECT id, task_mode, task_summary, correct_approach, lessons_learned
            FROM learning_reflections
            WHERE invalid_at IS NULL AND archived_at IS NULL
          `);
          const cntRow = database
            .prepare("SELECT COUNT(*) as cnt FROM learning_reflections_fts")
            .get() as { cnt: number } | undefined;
          ftsReindexed = cntRow?.cnt ?? 0;
        } catch {
          // Non-fatal if FTS unavailable
        }
      }

      const runId = randomUUID();
      const skillCandidatesCount = plan.clusters.filter((c) => c.recommendedAction === "promote_skill").length;
      const summary = `Auto-Dream (${options.dryRun ? "dry_run" : "applied"}): scanned ${plan.reflectionsScanned} (${plan.activeBefore} active) -> superseded ${options.dryRun ? plan.supersedePairs.length : superseded}, archived ${options.dryRun ? plan.archiveCandidates.length : archived}, ${plan.clusters.length} clusters (${skillCandidatesCount} skill candidates).`;
      database
        .prepare(
          `INSERT INTO dream_runs
             (id, mode, reflections_scanned, archived_count, superseded_count, promoted_profiles, skill_candidates_count, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          runId,
          options.dryRun ? "dry_run" : "applied",
          plan.reflectionsScanned,
          archived,
          superseded,
          0,
          skillCandidatesCount,
          summary,
          now,
        );

      const run: DreamRunRecord = {
        id: runId,
        mode: options.dryRun ? "dry_run" : "applied",
        reflectionsScanned: plan.reflectionsScanned,
        archivedCount: archived,
        supersededCount: superseded,
        promotedProfiles: 0,
        skillCandidatesCount,
        summary,
        createdAt: now,
      };
      return {
        plan,
        run,
        applied: { superseded, archived, ftsReindexed },
      };
    },
    recordTrajectory(trajectory) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      database
        .prepare(
          `INSERT INTO katl_trajectories
             (id, session_id, step_number, tool_name, tool_args_json, tool_args_hash, tool_result_summary, status, duration_ms, sentinel_verdict_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          trajectory.sessionId,
          trajectory.stepNumber,
          trajectory.toolName,
          JSON.stringify(trajectory.toolArgs),
          trajectory.toolArgsHash,
          trajectory.toolResultSummary,
          trajectory.status,
          trajectory.durationMs,
          trajectory.sentinelVerdict ? JSON.stringify(trajectory.sentinelVerdict) : null,
          createdAt,
        );
      return { id, ...trajectory, createdAt };
    },
    getTrajectories(sessionId, limit = 50) {
      const stmt = database.prepare("SELECT * FROM katl_trajectories WHERE session_id = ? ORDER BY step_number ASC LIMIT ?");
      const rows = (stmt.all as (...args: unknown[]) => unknown[])(sessionId, limit) as unknown as Array<{
        id: string;
        session_id: string;
        step_number: number;
        tool_name: string;
        tool_args_json: string;
        tool_args_hash: string;
        tool_result_summary: string;
        status: "success" | "failure" | "blocked" | "tripped";
        duration_ms: number;
        sentinel_verdict_json: string | null;
        created_at: string;
      }>;
      return rows.map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        stepNumber: r.step_number,
        toolName: r.tool_name,
        toolArgs: JSON.parse(r.tool_args_json || "{}") as Record<string, unknown>,
        toolArgsHash: r.tool_args_hash,
        toolResultSummary: r.tool_result_summary,
        status: r.status,
        durationMs: r.duration_ms,
        sentinelVerdict: r.sentinel_verdict_json ? (JSON.parse(r.sentinel_verdict_json) as Record<string, unknown>) : undefined,
        createdAt: r.created_at,
      }));
    },
    recordCheckpoint(checkpoint) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      database
        .prepare(
          `INSERT INTO katl_checkpoints
             (id, session_id, checkpoint_name, state, grounded_files_json, circuit_breaker_state, metadata_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          checkpoint.sessionId,
          checkpoint.checkpointName,
          checkpoint.state,
          JSON.stringify(checkpoint.groundedFiles),
          checkpoint.circuitBreakerState,
          checkpoint.metadata ? JSON.stringify(checkpoint.metadata) : null,
          createdAt,
        );
      return { id, ...checkpoint, createdAt };
    },
    getCheckpoints(sessionId) {
      const stmt = database.prepare("SELECT * FROM katl_checkpoints WHERE session_id = ? ORDER BY created_at DESC");
      const rows = (stmt.all as (...args: unknown[]) => unknown[])(sessionId) as unknown as Array<{
        id: string;
        session_id: string;
        checkpoint_name: string;
        state: string;
        grounded_files_json: string;
        circuit_breaker_state: "CLOSED" | "HALF_OPEN" | "OPEN";
        metadata_json: string | null;
        created_at: string;
      }>;
      return rows.map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        checkpointName: r.checkpoint_name,
        state: r.state,
        groundedFiles: JSON.parse(r.grounded_files_json || "[]") as string[],
        circuitBreakerState: r.circuit_breaker_state,
        metadata: r.metadata_json ? (JSON.parse(r.metadata_json) as Record<string, unknown>) : undefined,
        createdAt: r.created_at,
      }));
    },
    recordTriangulation(triangulation) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const internalMemory = Array.isArray(triangulation.internalMemoryLearned)
        ? triangulation.internalMemoryLearned
        : triangulation.internalMemoryLearned
          ? [triangulation.internalMemoryLearned]
          : [];
      const externalGrounding = Array.isArray(triangulation.externalGroundingPatterns)
        ? triangulation.externalGroundingPatterns
        : triangulation.externalGroundingPatterns
          ? [triangulation.externalGroundingPatterns]
          : [];
      const escalationTriggered = Boolean(
        triangulation.requiresResearchEscalation || triangulation.confidenceScore < 0.7,
      );

      database
        .prepare(
          `INSERT INTO cognitive_triangulations
             (id, session_id, task_description, confidence_score, internal_memory_json, external_grounding_json, dag_options_json, chosen_option, escalation_triggered, research_findings, adversarial_risk_score, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          triangulation.sessionId,
          triangulation.taskDescription,
          triangulation.confidenceScore,
          JSON.stringify(internalMemory),
          JSON.stringify(externalGrounding),
          JSON.stringify(triangulation.dagOptions),
          triangulation.chosenOption,
          escalationTriggered ? 1 : 0,
          triangulation.researchFindings ?? null,
          triangulation.adversarialRiskScore ?? null,
          createdAt,
        );

      return {
        id,
        sessionId: triangulation.sessionId,
        taskDescription: triangulation.taskDescription,
        confidenceScore: triangulation.confidenceScore,
        internalMemory,
        externalGrounding,
        dagOptions: clone(triangulation.dagOptions),
        chosenOption: triangulation.chosenOption,
        escalationTriggered,
        researchFindings: triangulation.researchFindings,
        adversarialRiskScore: triangulation.adversarialRiskScore,
        createdAt,
      };
    },
    getTriangulations(sessionId) {
      const stmt = database.prepare("SELECT * FROM cognitive_triangulations WHERE session_id = ? ORDER BY created_at DESC");
      const rows = (stmt.all as (...args: unknown[]) => unknown[])(sessionId) as unknown as Array<{
        id: string;
        session_id: string;
        task_description: string;
        confidence_score: number;
        internal_memory_json: string;
        external_grounding_json: string;
        dag_options_json: string;
        chosen_option: string;
        escalation_triggered: number;
        research_findings: string | null;
        adversarial_risk_score: number | null;
        created_at: string;
      }>;
      return rows.map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        taskDescription: r.task_description,
        confidenceScore: r.confidence_score,
        internalMemory: JSON.parse(r.internal_memory_json || "[]") as string[],
        externalGrounding: JSON.parse(r.external_grounding_json || "[]") as string[],
        dagOptions: JSON.parse(r.dag_options_json || "[]") as DAGOption[],
        chosenOption: r.chosen_option,
        escalationTriggered: Boolean(r.escalation_triggered),
        researchFindings: r.research_findings ?? undefined,
        adversarialRiskScore: r.adversarial_risk_score ?? undefined,
        createdAt: r.created_at,
      }));
    },
    saveSubagentMission(mission) {
      database
        .prepare(
          `INSERT INTO subagent_missions
             (id, session_id, objective, mode, compressed_contracts, tasks_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = excluded.status,
             tasks_json = excluded.tasks_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          mission.id,
          mission.sessionId ?? null,
          mission.objective,
          mission.mode,
          mission.compressedContracts ? 1 : 0,
          JSON.stringify(mission.tasks),
          mission.status,
          mission.createdAt,
          mission.updatedAt,
        );
      return clone(mission);
    },
    getSubagentMission(missionId) {
      const row = database
        .prepare("SELECT * FROM subagent_missions WHERE id = ? LIMIT 1")
        .get(missionId) as
        | {
            id: string;
            session_id: string | null;
            objective: string;
            mode: string;
            compressed_contracts: number;
            tasks_json: string;
            status: "planned" | "in_progress" | "synthesized";
            created_at: string;
            updated_at: string;
          }
        | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        sessionId: row.session_id ?? undefined,
        objective: row.objective,
        mode: row.mode,
        compressedContracts: Boolean(row.compressed_contracts),
        tasks: JSON.parse(row.tasks_json || "[]") as SubagentMissionRecord["tasks"],
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },
    listSubagentMissions(limit = 10) {
      const rows = (
        database
          .prepare("SELECT * FROM subagent_missions ORDER BY updated_at DESC LIMIT ?")
          .all as (...args: unknown[]) => unknown[]
      )(limit) as Array<{
        id: string;
        session_id: string | null;
        objective: string;
        mode: string;
        compressed_contracts: number;
        tasks_json: string;
        status: "planned" | "in_progress" | "synthesized";
        created_at: string;
        updated_at: string;
      }>;
      return rows.map((row) => ({
        id: row.id,
        sessionId: row.session_id ?? undefined,
        objective: row.objective,
        mode: row.mode,
        compressedContracts: Boolean(row.compressed_contracts),
        tasks: JSON.parse(row.tasks_json || "[]") as SubagentMissionRecord["tasks"],
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    },
    recordSubagentResult(input) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      database
        .prepare(
          `INSERT INTO subagent_results
             (id, mission_id, task_id, status, summary, findings_json, files_modified_json, rulings_json, confidence, token_estimate, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.missionId,
          input.taskId,
          input.status,
          input.summary,
          JSON.stringify(input.findings ?? []),
          JSON.stringify(input.filesModified ?? []),
          JSON.stringify(input.rulings ?? []),
          input.confidence ?? null,
          input.tokenEstimate ?? null,
          createdAt,
        );
      return {
        id,
        ...input,
        findings: input.findings ?? [],
        filesModified: input.filesModified ?? [],
        rulings: input.rulings ?? [],
        createdAt,
      };
    },
    getSubagentResults(missionId) {
      const rows = (
        database
          .prepare("SELECT * FROM subagent_results WHERE mission_id = ? ORDER BY created_at ASC")
          .all as (...args: unknown[]) => unknown[]
      )(missionId) as Array<{
        id: string;
        mission_id: string;
        task_id: string;
        status: "completed" | "blocked" | "failed";
        summary: string;
        findings_json: string;
        files_modified_json: string;
        rulings_json: string;
        confidence: number | null;
        token_estimate: number | null;
        created_at: string;
      }>;
      return rows.map((r) => ({
        id: r.id,
        missionId: r.mission_id,
        taskId: r.task_id,
        status: r.status,
        summary: r.summary,
        findings: JSON.parse(r.findings_json || "[]") as string[],
        filesModified: JSON.parse(r.files_modified_json || "[]") as string[],
        rulings: JSON.parse(r.rulings_json || "[]") as string[],
        ...(r.confidence !== null ? { confidence: r.confidence } : {}),
        ...(r.token_estimate !== null ? { tokenEstimate: r.token_estimate } : {}),
        createdAt: r.created_at,
      }));
    },
    report() {
      const sessions = allSessions(database);
      const reflections = allReflections(database);
      const outcomes = allOutcomes(database);
      const profiles = allProfiles(database);
      const edges = allEdges(database);
      const dreamRuns = allDreamRuns(database);
      return {
        facts: allFacts(database),
        decisions: allDecisions(database),
        suggestions: [],
        sessions,
        outcomes,
        reflections,
        profiles,
        edges,
        dreamRuns,
        healthMetrics: computeHealthMetrics(sessions, reflections, outcomes, profiles, edges, dreamRuns),
      };
    },
  };
}

const DEFAULT_FALLBACK_MESSAGE = "analyze and orchestrate current workspace task.";

function extractIdToken(raw: string): string {
  const trimmed = (raw || "").trim();
  if (trimmed.startsWith("lesson:")) {
    const parts = trimmed.split(":");
    return parts[parts.length - 1] ?? trimmed;
  }
  return trimmed;
}

function extractTokens(text: string): Set<string> {
  return extractDomainSignals(text).allTokens;
}

function computeReflectionHash(r: Pick<LearningReflectionInput, "taskMode" | "taskSummary" | "lessonsLearned">): string {
  const payload = [
    (r.taskMode || "").trim().toLowerCase(),
    (r.taskSummary || "").trim().toLowerCase().replace(/\s+/g, " "),
    (r.lessonsLearned || "").trim().toLowerCase().replace(/\s+/g, " "),
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

function computeSkillEffectiveness(
  reflections: Array<{ skillsEvaluated?: LearningReflectionRecord["skillsEvaluated"] }>,
): Map<string, SkillEffectivenessMetric> {
  const accum = new Map<string, { total: number; samples: number }>();
  for (const r of reflections) {
    for (const entry of r.skillsEvaluated ?? []) {
      if (!entry || typeof entry.skillId !== "string" || typeof entry.score !== "number") continue;
      // Normalize legacy 0..1 scores to 0..100 scale
      const normalizedScore = entry.score <= 1 ? entry.score * 100 : entry.score;
      const clamped = Math.max(0, Math.min(100, normalizedScore));
      const cur = accum.get(entry.skillId) ?? { total: 0, samples: 0 };
      cur.total += clamped;
      cur.samples += 1;
      accum.set(entry.skillId, cur);
    }
  }
  const result = new Map<string, SkillEffectivenessMetric>();
  for (const [skillId, stats] of accum.entries()) {
    result.set(skillId, {
      skillId,
      avgScore: Math.round((stats.total / stats.samples) * 10) / 10,
      samples: stats.samples,
    });
  }
  return result;
}

function computeHealthMetrics(
  sessions: OrchestrationSessionRecord[],
  reflections: LearningReflectionRecord[],
  outcomes: WorkflowOutcomeRecord[],
  profiles: MemoryProfileRecord[] = [],
  edges: MemoryEdgeRecord[] = [],
  dreamRuns: DreamRunRecord[] = [],
): MemoryHealthMetrics {
  const sessionIds = new Set(sessions.map((s) => s.id));
  const reflectedSessionIds = new Set(
    reflections.map((r) => r.sessionId).filter((id): id is string => Boolean(id && sessionIds.has(id))),
  );
  const reflectionRatePct =
    sessions.length === 0 ? 0 : Math.round((reflectedSessionIds.size / sessions.length) * 1000) / 10;
  const evaluatedReflections = reflections.filter((r) => (r.skillsEvaluated?.length ?? 0) > 0).length;
  const skillEvaluationRatePct =
    reflections.length === 0 ? 0 : Math.round((evaluatedReflections / reflections.length) * 1000) / 10;
  const defaultMessageSessions = sessions.filter(
    (s) => s.message.trim().toLowerCase() === DEFAULT_FALLBACK_MESSAGE,
  ).length;
  const completedOutcomes = outcomes.filter((o) => o.outcome !== "workflow-released").length;
  const activeReflections = reflections.filter((r) => !r.invalidAt && !r.archivedAt).length;
  const archivedOrSupersededReflections = reflections.length - activeReflections;
  const activeProfiles = profiles.filter((p) => p.status === "active").length;
  const feedbackHelpful =
    reflections.reduce((sum, r) => sum + (r.helpfulCount ?? 0), 0) +
    profiles.reduce((sum, p) => sum + p.helpfulCount, 0);
  const feedbackHarmful =
    reflections.reduce((sum, r) => sum + (r.harmfulCount ?? 0), 0) +
    profiles.reduce((sum, p) => sum + p.harmfulCount, 0);
  const totalFeedback = feedbackHelpful + feedbackHarmful;
  const suggestionPrecisionPct =
    totalFeedback > 0 ? Math.round((feedbackHelpful / totalFeedback) * 1000) / 10 : undefined;
  const lastDreamAt = dreamRuns[0]?.createdAt;
  const skillEff = [...computeSkillEffectiveness(reflections).values()]
    .sort((a, b) => b.samples - a.samples || b.avgScore - a.avgScore)
    .slice(0, 10);

  return {
    reflectionRatePct,
    skillEvaluationRatePct,
    defaultMessageSessions,
    completedOutcomes,
    activeReflections,
    archivedOrSupersededReflections,
    activeProfiles,
    graphEdges: edges.length,
    feedbackHelpful,
    feedbackHarmful,
    ...(suggestionPrecisionPct !== undefined ? { suggestionPrecisionPct } : {}),
    ...(lastDreamAt ? { lastDreamAt } : {}),
    topEvaluatedSkills: skillEff,
  };
}

function calculateReflectionRelevance(
  query: string,
  taskMode: string,
  r: LearningReflectionRecord,
  projectFingerprint?: string,
): { confidence: number; matchedWords: string[]; overlapRatio: number } {
  if (r.invalidAt || r.archivedAt) {
    return { confidence: 0, matchedWords: [], overlapRatio: 0 };
  }
  const qSignals = extractDomainSignals(query);
  if (qSignals.allTokens.size === 0 && qSignals.bigrams.size === 0) {
    return { confidence: 0, matchedWords: [], overlapRatio: 0 };
  }

  const refText = `${r.taskSummary || ""} ${r.lessonsLearned || ""} ${r.correctApproach || ""}`;
  const refSignals = extractDomainSignals(refText);

  const matchedTech: string[] = [];
  for (const t of qSignals.techTokens) {
    if (refSignals.techTokens.has(t)) matchedTech.push(t);
  }
  const matchedBigrams: string[] = [];
  for (const bg of qSignals.bigrams) {
    if (refSignals.bigrams.has(bg)) matchedBigrams.push(bg);
  }
  const matchedAll: string[] = [];
  for (const token of qSignals.allTokens) {
    if (refSignals.allTokens.has(token)) matchedAll.push(token);
  }

  // Strict precision gate (eliminates Vietnamese single-syllable false positives like "biết, sao, học, hoạt, động"):
  // Must match either >=2 tech tokens, OR 1 specific tech token (>=4 chars) + another match, OR >=2 Vietnamese domain bigrams.
  const strongTechCount = matchedTech.filter((t) => t.length >= 4).length;
  const hasRealSignal =
    matchedTech.length >= 2 ||
    (strongTechCount >= 1 && (matchedBigrams.length >= 1 || matchedAll.length >= 2)) ||
    matchedBigrams.length >= 2;

  if (!hasRealSignal) {
    return { confidence: 0, matchedWords: [], overlapRatio: 0 };
  }

  const denom = Math.max(1, qSignals.techTokens.size + qSignals.bigrams.size);
  const numerator = matchedTech.length * 1.2 + matchedBigrams.length * 1.1;
  const overlapRatio = Math.min(1.0, numerator / denom);
  const modeMatch = r.taskMode === taskMode ? 1.0 : r.taskMode === "general" ? 0.3 : 0.15;

  // Project scoping adjustment
  let scopeAdjust = 0;
  if (projectFingerprint && r.projectFingerprint) {
    const reqProj = projectFingerprint.trim().toLowerCase();
    const refProj = r.projectFingerprint.trim().toLowerCase();
    scopeAdjust = reqProj === refProj ? 0.12 : -0.22;
  }

  // ACE helpful/harmful empirical feedback + recency & fatigue adjustment
  let feedbackAdjust = 0;
  const helpful = r.helpfulCount ?? 0;
  const harmful = r.harmfulCount ?? 0;
  const shown = r.shownCount ?? 0;
  if (helpful > 0) feedbackAdjust += Math.min(0.12, helpful * 0.04);
  if (harmful > 0) feedbackAdjust -= Math.min(0.30, harmful * 0.15);
  if (shown >= 6 && helpful === 0) feedbackAdjust -= 0.10;

  let ageAdjust = 0;
  if (r.createdAt) {
    const ageDays = Math.max(0, (Date.now() - Date.parse(r.createdAt)) / (1000 * 60 * 60 * 24));
    if (Number.isFinite(ageDays)) {
      if (ageDays <= 30) ageAdjust = 0.03;
      else if (ageDays > 90) ageAdjust = -0.05;
    }
  }

  const rawConfidence = 0.72 * overlapRatio + 0.28 * modeMatch + scopeAdjust + feedbackAdjust + ageAdjust;
  const matchedDisplay = [...new Set([...matchedTech, ...matchedBigrams, ...matchedAll])];
  return {
    confidence: Math.max(0.05, Math.min(0.95, Math.round(rawConfidence * 100) / 100)),
    matchedWords: matchedDisplay,
    overlapRatio,
  };
}

function searchFtsReflections(
  database: import("node:sqlite").DatabaseSync,
  query: string,
  taskMode?: string,
  limit = 5,
  projectFingerprint?: string,
): Array<{ r: LearningReflectionRecord; confidence: number; matchedWords: string[] }> {
  const qSignals = extractDomainSignals(query);
  const meaningfulTokens = [...new Set([...qSignals.techTokens, ...qSignals.allTokens])]
    .sort((a, b) => b.length - a.length)
    .slice(0, 12);
  if (meaningfulTokens.length === 0) return [];

  const ftsQuery = meaningfulTokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
  try {
    const stmt = database.prepare(`
      SELECT 
        r.*,
        bm25(learning_reflections_fts) as rank
      FROM learning_reflections_fts fts
      JOIN learning_reflections r ON r.id = fts.reflection_id
      WHERE learning_reflections_fts MATCH ?
        AND r.invalid_at IS NULL
        AND r.archived_at IS NULL
      ORDER BY rank ASC
      LIMIT ?
    `);
    const rows = (stmt.all as (...args: unknown[]) => unknown[])(ftsQuery, limit * 6) as unknown as Array<
      SqliteReflectionRow & { rank: number }
    >;

    return rows
      .map((row) => {
        const rec = rowToReflection(row);
        const { confidence, matchedWords } = calculateReflectionRelevance(
          query,
          taskMode || "general",
          rec,
          projectFingerprint,
        );
        if (confidence <= 0) {
          return { r: rec, confidence: 0, matchedWords };
        }
        // Smoothly normalize SQLite negative BM25 rank into [0, 0.18] without saturation
        const absRank = Math.abs(row.rank || 0);
        const bm25Boost = (absRank / (absRank + 10)) * 0.18;
        const calibratedConfidence = Math.min(0.95, confidence + bm25Boost);

        return {
          r: rec,
          confidence: Math.round(calibratedConfidence * 100) / 100,
          matchedWords,
        };
      })
      .filter((item) => item.confidence >= 0.50)
      .sort((a, b) => b.confidence - a.confidence);
  } catch {
    return [];
  }
}

function buildSuggestions(
  facts: MemoryFact[],
  reflections: LearningReflectionRecord[] | undefined,
  input: MemorySuggestionInput,
  database?: import("node:sqlite").DatabaseSync,
  decisions: MemoryDecision[] = [],
): MemorySuggestion[] {
  const rejectedKeys = new Set(
    decisions.filter((d) => d.decision === "rejected").map((d) => d.suggestionKey),
  );
  const acceptedKeys = new Set(
    decisions.filter((d) => d.decision === "accepted").map((d) => d.suggestionKey),
  );

  const factSuggestions = facts
    .filter((fact) => fact.confidence >= 0.7 && !rejectedKeys.has(fact.key))
    .filter((fact) => factApplies(fact, input))
    .map((fact) => {
      const isOperatingRule = fact.kind === "operating-rule";
      const alreadyAccepted = acceptedKeys.has(fact.key);
      return {
        key: fact.key,
        title: suggestionTitle(fact),
        reason: suggestionReason(fact, input),
        value: clone(fact.value),
        confidence: fact.confidence,
        requiresConfirmation: isOperatingRule ? false : !alreadyAccepted,
        applied: isOperatingRule || alreadyAccepted,
      };
    });

  const query = (input.message || "").trim();
  // Never inject random reflections for empty or default fallback placeholder messages
  if (!query || query.toLowerCase() === DEFAULT_FALLBACK_MESSAGE) {
    return factSuggestions;
  }

  let scoredReflections: Array<{ r: LearningReflectionRecord; confidence: number; matchedWords: string[] }> = [];

  if (database) {
    scoredReflections = searchFtsReflections(database, query, input.taskMode, 5, input.projectFingerprint);
  }

  // Fallback to in-memory reflection scoring only for in-memory stores (when database is absent)
  if (!database && reflections && reflections.length > 0) {
    scoredReflections = reflections
      .filter((r) => r.lessonsLearned && r.lessonsLearned.trim().length > 0)
      .map((r) => {
        const { confidence, matchedWords } = calculateReflectionRelevance(
          query,
          input.taskMode,
          r,
          input.projectFingerprint,
        );
        return { r, confidence, matchedWords };
      })
      .filter((item) => item.confidence >= 0.45 && item.matchedWords.length > 0)
      .sort((a, b) => b.confidence - a.confidence);
  }

  const reflectionSuggestions: MemorySuggestion[] = scoredReflections
    .slice(0, 3)
    .map(({ r, confidence, matchedWords }) => {
      const shortSummary = r.taskSummary ? r.taskSummary.slice(0, 60) : "Previous session";
      const key = `lesson:${r.taskMode}:${r.id.slice(0, 8)}`;
      const matchNote = matchedWords.length > 0 ? ` [Khớp từ khóa: ${matchedWords.slice(0, 3).join(", ")}]` : "";
      const avoids =
        r.wrongPathsEncountered && r.wrongPathsEncountered.length > 0
          ? ` Cần tránh: ${r.wrongPathsEncountered.slice(0, 2).join("; ")}.`
          : "";
      return {
        key,
        title: `💡 [Bài học kinh nghiệm] ${shortSummary}${matchNote}`,
        reason: `Bài học từ phiên trước (Độ tin cậy: ${Math.round(confidence * 100)}%): "${r.lessonsLearned.slice(0, 160)}${r.lessonsLearned.length > 160 ? "..." : ""}". Phương pháp đúng: "${r.correctApproach.slice(0, 100)}".${avoids}`,
        value: {
          reflectionId: r.id,
          taskMode: r.taskMode,
          lessonsLearned: r.lessonsLearned,
          correctApproach: r.correctApproach,
          wrongPathsEncountered: r.wrongPathsEncountered,
          matchedKeywords: matchedWords,
        },
        confidence,
        requiresConfirmation: false,
        applied: true,
      };
    });

  return [...factSuggestions, ...reflectionSuggestions];
}

function factApplies(fact: MemoryFact, input: MemorySuggestionInput): boolean {
  if (fact.kind === "verification-default") {
    return true;
  }

  if (fact.kind === "workflow-default") {
    const skillId = fact.value.skillId;
    return typeof skillId === "string" && !input.workflowSkillIds.includes(skillId);
  }

  if (fact.kind === "task-mode-default") {
    return fact.value.taskMode === input.taskMode;
  }

  if (fact.kind === "operating-rule") {
    if (fact.value.appliesGlobally === true) {
      return true;
    }
    const queryText = `${input.message || ""} ${input.projectFingerprint || ""} ${input.taskMode || ""}`;
    const qTokens = extractTokens(queryText);
    if (qTokens.size === 0) return false;
    const factText = `${fact.key.replace(/[:_\-]/g, " ")} ${JSON.stringify(fact.value)}`;
    const fTokens = extractTokens(factText);
    let hits = 0;
    for (const token of qTokens) {
      if (fTokens.has(token)) hits++;
    }
    return hits >= 1;
  }

  return false;
}

function suggestionTitle(fact: MemoryFact): string {
  if (fact.kind === "verification-default") {
    return "Apply remembered verification gate";
  }
  if (fact.kind === "workflow-default") {
    return "Apply remembered workflow preference";
  }
  return "Apply remembered operating preference";
}

function suggestionReason(fact: MemoryFact, input: MemorySuggestionInput): string {
  const project = input.projectFingerprint ? ` for ${input.projectFingerprint}` : "";
  return `Memory fact '${fact.key}' matched task mode '${input.taskMode}'${project}. Confirmation is required before applying it.`;
}

function normalizeFact(input: MemoryFactInput, existing?: MemoryFact): MemoryFact {
  const now = new Date().toISOString();
  return {
    id: existing?.id ?? randomUUID(),
    kind: input.kind,
    key: input.key,
    value: clone(input.value),
    confidence: input.confidence,
    source: input.source,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

function factByKey(database: import("node:sqlite").DatabaseSync, key: string): MemoryFact | undefined {
  const row = database.prepare("SELECT * FROM memory_facts WHERE key = ?").get(key) as SqliteFactRow | undefined;
  return row ? rowToFact(row) : undefined;
}

function allFacts(database: import("node:sqlite").DatabaseSync): MemoryFact[] {
  return (database.prepare("SELECT * FROM memory_facts ORDER BY updated_at DESC").all() as unknown as SqliteFactRow[]).map(
    rowToFact,
  );
}

function allDecisions(database: import("node:sqlite").DatabaseSync): MemoryDecision[] {
  return (
    database.prepare("SELECT * FROM memory_decisions ORDER BY created_at DESC").all() as unknown as SqliteDecisionRow[]
  ).map((row) => ({
    suggestionKey: row.suggestion_key,
    decision: row.decision === "accepted" ? "accepted" : "rejected",
    ...(row.reason ? { reason: row.reason } : {}),
  }));
}

function allSessions(database: import("node:sqlite").DatabaseSync): OrchestrationSessionRecord[] {
  return (
    database
      .prepare("SELECT * FROM orchestration_sessions ORDER BY updated_at DESC")
      .all() as unknown as SqliteSessionRow[]
  ).map((row) => ({
    id: row.id,
    state: row.state,
    message: row.message,
    taskMode: row.task_mode,
    route: JSON.parse(row.route_json) as Record<string, unknown>,
    questions: JSON.parse(row.questions_json) as unknown[],
    answers: JSON.parse(row.answers_json) as Record<string, string>,
    memorySuggestions: JSON.parse(row.memory_suggestions_json) as MemorySuggestion[],
    finalWorkflow: JSON.parse(row.final_workflow_json) as unknown[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

function allOutcomes(database: import("node:sqlite").DatabaseSync): WorkflowOutcomeRecord[] {
  return (
    database.prepare("SELECT * FROM workflow_outcomes ORDER BY created_at DESC").all() as unknown as SqliteOutcomeRow[]
  ).map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    taskMode: row.task_mode,
    workflow: JSON.parse(row.workflow_json) as unknown[],
    verification: JSON.parse(row.verification_json) as WorkflowOutcomeRecord["verification"],
    outcome: row.outcome,
    createdAt: row.created_at,
  }));
}

interface SqliteFactRow {
  id: string;
  kind: string;
  key: string;
  value_json: string;
  confidence: number;
  source: string;
  created_at: string;
  updated_at: string;
}

interface SqliteDecisionRow {
  suggestion_key: string;
  decision: string;
  reason: string | null;
}

interface SqliteSessionRow {
  id: string;
  state: string;
  message: string;
  task_mode: string;
  route_json: string;
  questions_json: string;
  answers_json: string;
  memory_suggestions_json: string;
  final_workflow_json: string;
  created_at: string;
  updated_at: string;
}

interface SqliteOutcomeRow {
  id: string;
  session_id: string;
  task_mode: string;
  workflow_json: string;
  verification_json: string;
  outcome: string;
  created_at: string;
}

interface SqliteReflectionRow {
  id: string;
  session_id: string | null;
  task_mode: string;
  task_summary: string;
  correct_approach: string;
  wrong_paths_json: string;
  skills_evaluated_json: string;
  lessons_learned: string;
  project_fingerprint?: string | null;
  shown_count?: number | null;
  helpful_count?: number | null;
  harmful_count?: number | null;
  surprise_score?: number | null;
  invalid_at?: string | null;
  archived_at?: string | null;
  created_at: string;
}

interface SqliteProfileRow {
  id: string;
  scope: MemoryProfileScope;
  scope_key: string;
  entry_key: string;
  content: string;
  confidence: number;
  helpful_count: number;
  harmful_count: number;
  source: string;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

interface SqliteEdgeRow {
  id: string;
  source_id: string;
  relation: MemoryEdgeRelation;
  target_id: string;
  metadata_json: string | null;
  valid_at: string;
  invalid_at: string | null;
  created_at: string;
}

interface SqliteDreamRunRow {
  id: string;
  mode: "dry_run" | "applied";
  reflections_scanned: number;
  archived_count: number;
  superseded_count: number;
  promoted_profiles: number;
  skill_candidates_count: number;
  summary: string;
  created_at: string;
}

function rowToReflection(row: SqliteReflectionRow): LearningReflectionRecord {
  return {
    id: row.id,
    sessionId: row.session_id ?? undefined,
    taskMode: row.task_mode,
    taskSummary: row.task_summary,
    correctApproach: row.correct_approach,
    wrongPathsEncountered: JSON.parse(row.wrong_paths_json || "[]") as string[],
    skillsEvaluated: JSON.parse(row.skills_evaluated_json || "[]") as LearningReflectionRecord["skillsEvaluated"],
    lessonsLearned: row.lessons_learned,
    ...(row.project_fingerprint ? { projectFingerprint: row.project_fingerprint } : {}),
    ...(typeof row.shown_count === "number" ? { shownCount: row.shown_count } : {}),
    ...(typeof row.helpful_count === "number" ? { helpfulCount: row.helpful_count } : {}),
    ...(typeof row.harmful_count === "number" ? { harmfulCount: row.harmful_count } : {}),
    ...(typeof row.surprise_score === "number" ? { surpriseScore: row.surprise_score } : {}),
    ...(row.invalid_at ? { invalidAt: row.invalid_at } : {}),
    ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
    createdAt: row.created_at,
  };
}

function rowToProfile(row: SqliteProfileRow): MemoryProfileRecord {
  return {
    id: row.id,
    scope: row.scope,
    scopeKey: row.scope_key,
    entryKey: row.entry_key,
    content: row.content,
    confidence: row.confidence,
    helpfulCount: row.helpful_count,
    harmfulCount: row.harmful_count,
    source: row.source,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function allReflections(database: import("node:sqlite").DatabaseSync): LearningReflectionRecord[] {
  return (
    database.prepare("SELECT * FROM learning_reflections ORDER BY created_at DESC").all() as unknown as SqliteReflectionRow[]
  ).map(rowToReflection);
}

function allProfiles(database: import("node:sqlite").DatabaseSync): MemoryProfileRecord[] {
  return (
    database.prepare("SELECT * FROM memory_profiles ORDER BY updated_at DESC").all() as unknown as SqliteProfileRow[]
  ).map(rowToProfile);
}

function allEdges(database: import("node:sqlite").DatabaseSync): MemoryEdgeRecord[] {
  return (
    database.prepare("SELECT * FROM memory_edges ORDER BY created_at DESC LIMIT 200").all() as unknown as SqliteEdgeRow[]
  ).map((row) => ({
    id: row.id,
    sourceId: row.source_id,
    relation: row.relation,
    targetId: row.target_id,
    ...(row.metadata_json ? { metadata: JSON.parse(row.metadata_json) as Record<string, unknown> } : {}),
    validAt: row.valid_at,
    ...(row.invalid_at ? { invalidAt: row.invalid_at } : {}),
    createdAt: row.created_at,
  }));
}

function allDreamRuns(database: import("node:sqlite").DatabaseSync): DreamRunRecord[] {
  return (
    database.prepare("SELECT * FROM dream_runs ORDER BY created_at DESC LIMIT 20").all() as unknown as SqliteDreamRunRow[]
  ).map((row) => ({
    id: row.id,
    mode: row.mode,
    reflectionsScanned: row.reflections_scanned,
    archivedCount: row.archived_count,
    supersededCount: row.superseded_count,
    promotedProfiles: row.promoted_profiles,
    skillCandidatesCount: row.skill_candidates_count,
    summary: row.summary,
    createdAt: row.created_at,
  }));
}

function rowToFact(row: SqliteFactRow): MemoryFact {
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    value: JSON.parse(row.value_json) as Record<string, unknown>,
    confidence: row.confidence,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fallback for non-serializable objects
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}
