import type { RouteIntentResult, RouteWorkflowStep, SkillRecord } from "./types.js";

export type OrchestrationState =
  | "new"
  | "routed_internal"
  | "brainstorming_required"
  | "cognitive_required"
  | "questioning"
  | "memory_check"
  | "awaiting_memory_confirmation"
  | "ready"
  | "blocked";

export type TaskTier = "tier_0_inspect" | "tier_1_micro" | "tier_2_standard" | "tier_3_heavy";

export interface TaskTierClassification {
  tier: TaskTier;
  reason: string;
  autoApproved: boolean;
  requiresCognitiveGate: boolean;
}

export type QuestionKind = "text" | "choice" | "confirmation";

export interface OrchestrationQuestion {
  id: string;
  prompt: string;
  kind: QuestionKind;
  required: boolean;
  category?: string;
  skillId?: string;
  choices?: string[];
}

export interface QuestionTemplate {
  id: string;
  label: string;
  questions: OrchestrationQuestion[];
}

export interface QuestionTemplateInput {
  taskMode: string;
  workflowSkillIds: string[];
  recommendedSkillIds: string[];
}

export interface MemoryFactInput {
  kind: string;
  key: string;
  value: Record<string, unknown>;
  confidence: number;
  source: string;
}

export interface MemoryFact extends MemoryFactInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemorySuggestion {
  key: string;
  title: string;
  reason: string;
  value: Record<string, unknown>;
  confidence: number;
  requiresConfirmation: boolean;
  applied: boolean;
}

export interface MemorySuggestionInput {
  taskMode: string;
  workflowSkillIds: string[];
  projectFingerprint?: string;
  message?: string;
}

export interface MemoryDecision {
  suggestionKey: string;
  decision: "accepted" | "rejected";
  reason?: string;
}

export interface SkillScoreInput {
  skillId: string;
  score: number;
  feedback?: string | undefined;
}

export interface LearningReflectionInput {
  sessionId?: string | undefined;
  taskMode: string;
  taskSummary: string;
  correctApproach: string;
  wrongPathsEncountered: string[];
  skillsEvaluated?: SkillScoreInput[] | undefined;
  lessonsLearned: string;
  projectFingerprint?: string | undefined;
  helpfulMemoryIds?: string[] | undefined;
  irrelevantMemoryIds?: string[] | undefined;
  supersedesReflectionId?: string | undefined;
}

export interface LearningReflectionRecord extends LearningReflectionInput {
  id: string;
  createdAt: string;
  shownCount?: number | undefined;
  helpfulCount?: number | undefined;
  harmfulCount?: number | undefined;
  surpriseScore?: number | undefined;
  invalidAt?: string | undefined;
  archivedAt?: string | undefined;
}

export type MemoryProfileScope = "global_user" | "project";

export interface MemoryProfileInput {
  scope: MemoryProfileScope;
  scopeKey: string;
  entryKey: string;
  content: string;
  confidence?: number | undefined;
  source?: string | undefined;
}

export interface MemoryProfileRecord {
  id: string;
  scope: MemoryProfileScope;
  scopeKey: string;
  entryKey: string;
  content: string;
  confidence: number;
  helpfulCount: number;
  harmfulCount: number;
  source: string;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export type MemoryEdgeRelation = "SUPERSEDES" | "APPLIES_TO" | "DISTILLED_FROM";

export interface MemoryEdgeRecord {
  id: string;
  sourceId: string;
  relation: MemoryEdgeRelation;
  targetId: string;
  metadata?: Record<string, unknown> | undefined;
  validAt: string;
  invalidAt?: string | undefined;
  createdAt: string;
}

export interface DreamRunRecord {
  id: string;
  mode: "dry_run" | "applied";
  reflectionsScanned: number;
  archivedCount: number;
  supersededCount: number;
  promotedProfiles: number;
  skillCandidatesCount: number;
  summary: string;
  createdAt: string;
}

export interface MemoryHealthMetrics {
  reflectionRatePct: number;
  skillEvaluationRatePct: number;
  defaultMessageSessions: number;
  completedOutcomes: number;
  activeReflections: number;
  archivedOrSupersededReflections: number;
  activeProfiles: number;
  graphEdges: number;
  feedbackHelpful: number;
  feedbackHarmful: number;
  suggestionPrecisionPct?: number | undefined;
  lastDreamAt?: string | undefined;
  topEvaluatedSkills: Array<{ skillId: string; avgScore: number; samples: number }>;
}

export interface MemoryReport {
  facts: MemoryFact[];
  decisions: MemoryDecision[];
  suggestions: MemorySuggestion[];
  sessions: OrchestrationSessionRecord[];
  outcomes: WorkflowOutcomeRecord[];
  reflections: LearningReflectionRecord[];
  profiles?: MemoryProfileRecord[] | undefined;
  edges?: MemoryEdgeRecord[] | undefined;
  dreamRuns?: DreamRunRecord[] | undefined;
  healthMetrics?: MemoryHealthMetrics | undefined;
}

export interface OrchestrationSessionRecord {
  id: string;
  state: string;
  message: string;
  taskMode: string;
  route: Record<string, unknown>;
  questions: unknown[];
  answers: Record<string, string>;
  memorySuggestions: MemorySuggestion[];
  finalWorkflow: unknown[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowOutcomeRecord {
  id: string;
  sessionId: string;
  taskMode: string;
  workflow: unknown[];
  verification: VerificationGate;
  outcome: string;
  createdAt: string;
}

export interface VerificationGate {
  commands: string[];
  reason: string;
}

export type CircuitBreakerState = "CLOSED" | "HALF_OPEN" | "OPEN";

export interface SentinelInspectionResult {
  allowed: boolean;
  circuitState: CircuitBreakerState;
  code?: "CIRCUIT_BREAKER_OPEN" | "PREFLIGHT_GROUNDING_VIOLATION" | "EDIT_THRASHING_LOOP_DETECTED" | "EXACT_REPETITION_TRIPPED" | "STEP_BUDGET_EXHAUSTED" | undefined;
  reason?: string | undefined;
  suggestedAction?: string | undefined;
}

export interface SentinelSessionStatus {
  sessionId: string;
  circuitState: CircuitBreakerState;
  tripReason?: string | undefined;
  stepsRecorded: number;
  maxStepBudget: number;
  consecutiveFailures: number;
  groundedFiles: string[];
  totalProbes: number;
}

export interface TrajectoryInput {
  sessionId: string;
  stepNumber: number;
  toolName: string;
  toolArgs: Record<string, unknown>;
  toolArgsHash: string;
  toolResultSummary: string;
  status: "success" | "failure" | "blocked" | "tripped";
  durationMs: number;
  sentinelVerdict?: Record<string, unknown> | undefined;
}

export interface TrajectoryRecord extends TrajectoryInput {
  id: string;
  createdAt: string;
}

export interface CheckpointInput {
  sessionId: string;
  checkpointName: string;
  state: string;
  groundedFiles: string[];
  circuitBreakerState: CircuitBreakerState;
  metadata?: Record<string, unknown> | undefined;
}

export interface CheckpointRecord extends CheckpointInput {
  id: string;
  createdAt: string;
}

export interface DAGOption {
  name: string;
  description: string;
  pros: string[];
  cons: string[];
  blastRadius?: string | undefined;
}

export interface CognitiveTriangulationInput {
  sessionId: string;
  taskDescription: string;
  internalMemoryLearned?: string[] | string | undefined;
  externalGroundingPatterns?: string[] | string | undefined;
  dagOptions: DAGOption[];
  chosenOption: string;
  confidenceScore: number; // 0.0 to 1.0
  requiresResearchEscalation?: boolean | undefined;
  researchFindings?: string | undefined;
  adversarialRiskScore?: number | undefined;
}

export interface CognitiveTriangulationRecord {
  id: string;
  sessionId: string;
  taskDescription: string;
  confidenceScore: number;
  internalMemory: string[];
  externalGrounding: string[];
  dagOptions: DAGOption[];
  chosenOption: string;
  escalationTriggered: boolean;
  researchFindings?: string | undefined;
  adversarialRiskScore?: number | undefined;
  createdAt: string;
}

export interface BenchmarkReport {
  sessionId: string;
  verdict: "ALIGNED" | "REPLAN_TRIGGERED";
  summary: string;
  keyDifferences: string[];
  recommendations: string[];
  suggestedSkills: string[];
  timestamp: string;
}

export interface SubagentMissionTask {
  id: string;
  role: string;
  kind: "researcher" | "builder" | "reviewer";
  wave: number;
  scope: string;
  targetFiles: string[];
  dependsOn: string[];
  workspaceMode: "inherit" | "share" | "branch";
  modelTier: "fast" | "balanced" | "deep";
  outputContract: string;
  brief: string;
}

export interface SubagentMissionRecord {
  id: string;
  sessionId?: string | undefined;
  objective: string;
  mode: string;
  compressedContracts: boolean;
  tasks: SubagentMissionTask[];
  status: "planned" | "in_progress" | "synthesized";
  createdAt: string;
  updatedAt: string;
}

export interface SubagentResultInput {
  missionId: string;
  taskId: string;
  status: "completed" | "blocked" | "failed";
  summary: string;
  findings?: string[] | undefined;
  filesModified?: string[] | undefined;
  rulings?: string[] | undefined;
  confidence?: number | undefined;
  tokenEstimate?: number | undefined;
}

export interface SubagentResultRecord extends SubagentResultInput {
  id: string;
  createdAt: string;
}

export interface OrchestrationInput {
  message: string;
  context?: {
    files?: string[];
    mode?: string;
    previousErrors?: string;
    projectFingerprint?: string;
  };
  sessionId?: string;
  brainstormingApproved?: boolean;
  answers?: Record<string, string>;
  memoryConfirmations?: Record<string, "accepted" | "rejected">;
}

export interface OrchestrationResult {
  sessionId: string;
  state: OrchestrationState;
  message: string;
  taskMode: string;
  taskTier?: TaskTierClassification | undefined;
  questions: OrchestrationQuestion[];
  missingInfo: string[];
  route: RouteIntentResult;
  workflow: RouteWorkflowStep[];
  coreProfile?: MemoryProfileRecord[] | undefined;
  memorySuggestions: MemorySuggestion[];
  finalWorkflow?: RouteWorkflowStep[];
  firstSkillToLoad?: SkillRecord;
  verificationGate: VerificationGate;
  nextAction: string;
  auditRef?: string;
}
