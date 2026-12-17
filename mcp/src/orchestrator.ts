import { randomUUID } from "node:crypto";

import type { OrchestrationAuditWriter } from "./orchestration-audit.js";
import { createNoopOrchestrationAudit } from "./orchestration-audit.js";
import type { OrchestrationMemoryStore } from "./orchestration-memory.js";
import type {
  MemorySuggestion,
  OrchestrationInput,
  OrchestrationResult,
  OrchestrationState,
  TaskTier,
  TaskTierClassification,
  VerificationGate,
} from "./orchestration-types.js";
import type { SkillRegistry } from "./registry.js";
import { routeIntent } from "./router.js";
import type { RouteIntentResult, RouteWorkflowStep, SkillRecord } from "./types.js";

export interface CreateOrchestratorOptions {
  registry: SkillRegistry;
  memory: OrchestrationMemoryStore;
  audit?: OrchestrationAuditWriter;
}

export interface CognitiveToolMetadata {
  thoughtLength?: number;
  isSuperficial?: boolean;
  riskScore?: number;
  planLength?: number;
  errorLogLength?: number;
}

export interface KiloOrchestrator {
  orchestrate(input: OrchestrationInput): OrchestrationResult;
  getSession(sessionId: string): OrchestrationSession | undefined;
  isSessionReady(sessionId?: string): { ready: boolean; state: OrchestrationState | "missing"; reason?: string };
  recordCognitiveTool(sessionId: string, toolName: string, meta?: CognitiveToolMetadata): void;
}

export interface OrchestrationSession {
  sessionId: string;
  message: string;
  createdAt: string;
  route: RouteIntentResult;
  workflow: RouteWorkflowStep[];
  taskTier: TaskTierClassification;
  brainstormingApproved: boolean;
  answers: Record<string, string>;
  memorySuggestions: MemorySuggestion[];
  memoryConfirmations: Record<string, "accepted" | "rejected">;
  context?: OrchestrationInput["context"];
  cognitiveToolsUsed: Set<string>;
  cognitiveMeta: Map<string, CognitiveToolMetadata>;
  outcomeReleased?: boolean;
}

export function createOrchestrator(options: CreateOrchestratorOptions): KiloOrchestrator {
  const sessions = new Map<string, OrchestrationSession>();
  const audit = options.audit ?? createNoopOrchestrationAudit();

  return {
    getSession(sessionId: string) {
      return sessions.get(sessionId);
    },
    recordCognitiveTool(sessionId: string, toolName: string, meta?: CognitiveToolMetadata) {
      const session = sessions.get(sessionId);
      if (session) {
        session.cognitiveToolsUsed.add(toolName);
        if (meta) {
          session.cognitiveMeta.set(toolName, meta);
        }
      }
    },
    isSessionReady(sessionId?: string) {
      if (!sessionId) {
        return {
          ready: false,
          state: "missing",
          reason: "No sessionId provided. You must call kilo_orchestrate_task to obtain a valid sessionId before writing/editing files or executing commands.",
        };
      }
      const session = sessions.get(sessionId);
      if (!session) {
        return {
          ready: false,
          state: "missing",
          reason: `Session '${sessionId}' not found. You must initialize the task with kilo_orchestrate_task first.`,
        };
      }
      const suggestions = ensureMemorySuggestions(options.memory, session);
      const pendingSuggestions = suggestions.filter(
        (suggestion) => suggestion.requiresConfirmation && session.memoryConfirmations[suggestion.key] === undefined,
      );
      const state = selectState(session, pendingSuggestions);
      if (state === "brainstorming_required") {
        return {
          ready: false,
          state,
          reason: `Session '${sessionId}' is in state 'brainstorming_required'. You must get user approval (brainstormingApproved=true) via kilo_orchestrate_task before code modification or command execution.`,
        };
      }
      if (state === "awaiting_memory_confirmation") {
        return {
          ready: false,
          state,
          reason: `Session '${sessionId}' is awaiting memory confirmation. Accept or reject memory suggestions via kilo_orchestrate_task before proceeding.`,
        };
      }
      if (state === "cognitive_required") {
        const cognitiveGate = checkCognitiveGate(session);
        return {
          ready: false,
          state: "cognitive_required",
          reason: cognitiveGate.reason,
        };
      }
      return { ready: true, state: "ready" };
    },
    orchestrate(input) {
      const session = getOrCreateSession(sessions, options.registry, options.memory, input);
      mergeInput(session, input);

      const missingInfo: string[] = [];
      const suggestions = ensureMemorySuggestions(options.memory, session);
      const pendingSuggestions = suggestions.filter(
        (suggestion) => suggestion.requiresConfirmation && session.memoryConfirmations[suggestion.key] === undefined,
      );
      const acceptedSuggestions = suggestions.filter(
        (suggestion) => session.memoryConfirmations[suggestion.key] === "accepted",
      );

      const state = selectState(session, pendingSuggestions);
      for (const [suggestionKey, decision] of Object.entries(input.memoryConfirmations ?? {})) {
        options.memory.recordDecision({ suggestionKey, decision });
      }

      const verificationGate = buildVerificationGate(acceptedSuggestions, session);
      const finalWorkflow = state === "ready" ? executableWorkflow(session) : undefined;
      const firstSkillToLoad =
        state === "brainstorming_required" ? findSkillById(options.registry, "productivity/brainstorming") : finalWorkflow?.[0]?.skill;
      const nextAction = buildNextAction(state, session, pendingSuggestions, firstSkillToLoad);
      persistSession(options.memory, session, state, verificationGate, finalWorkflow);
      const auditRef = audit.record({
        sessionId: session.sessionId,
        state,
        taskMode: session.route.taskMode,
        message: session.message,
        nextAction,
      });

      const coreProfile = options.memory.getActiveProfiles?.(session.context?.projectFingerprint) ?? [];

      return {
        sessionId: session.sessionId,
        state,
        message: session.message,
        taskMode: session.route.taskMode,
        taskTier: session.taskTier,
        questions: [],
        missingInfo,
        route: session.route,
        workflow: session.workflow,
        ...(coreProfile.length > 0 ? { coreProfile } : {}),
        memorySuggestions: suggestions,
        ...(finalWorkflow ? { finalWorkflow } : {}),
        ...(firstSkillToLoad ? { firstSkillToLoad } : {}),
        verificationGate,
        nextAction,
        ...(auditRef ? { auditRef } : {}),
      };
    },
  };
}

function getOrCreateSession(
  sessions: Map<string, OrchestrationSession>,
  registry: SkillRegistry,
  memory: OrchestrationMemoryStore,
  input: OrchestrationInput,
): OrchestrationSession {
  if (input.sessionId && sessions.has(input.sessionId)) {
    return sessions.get(input.sessionId)!;
  }

  // Rehydrate persisted session from SQLite if server restarted between turns
  let effectiveMessage = input.message;
  let restoredCreatedAt: string | undefined;
  let restoredAnswers: Record<string, string> = {};
  let restoredSuggestions: MemorySuggestion[] = [];
  let restoredApproved = false;
  if (input.sessionId) {
    const persisted = memory.getSessionRecord?.(input.sessionId);
    if (persisted) {
      effectiveMessage =
        effectiveMessage && effectiveMessage.trim() && effectiveMessage.trim() !== "Analyze and orchestrate current workspace task."
          ? effectiveMessage
          : persisted.message;
      restoredCreatedAt = persisted.createdAt;
      restoredAnswers = persisted.answers ?? {};
      restoredSuggestions = persisted.memorySuggestions ?? [];
      restoredApproved = persisted.state === "ready" || persisted.state === "cognitive_required";
    }
  }
  if (!effectiveMessage || !effectiveMessage.trim()) {
    effectiveMessage = "Analyze and orchestrate current workspace task.";
  }

  const skillEffectiveness = memory.getSkillEffectiveness?.();
  const route = routeIntent(
    registry,
    {
      message: effectiveMessage,
      ...(input.context
        ? {
            context: {
              ...(input.context.files ? { files: input.context.files } : {}),
              ...(input.context.mode ? { mode: input.context.mode } : {}),
              ...(input.context.previousErrors ? { previousErrors: input.context.previousErrors } : {}),
            },
          }
        : {}),
      limit: 5,
    },
    skillEffectiveness ? { skillEffectiveness } : {},
  );
  const workflow = ensureBrainstormingFirst(registry, route.workflow, { ...input, message: effectiveMessage });
  const taskTier = classifyTaskTier(effectiveMessage, input.context);
  const session: OrchestrationSession = {
    sessionId: input.sessionId ?? randomUUID(),
    message: effectiveMessage,
    createdAt: restoredCreatedAt ?? new Date().toISOString(),
    route,
    workflow,
    taskTier,
    brainstormingApproved: input.brainstormingApproved === true || restoredApproved || taskTier.autoApproved,
    answers: restoredAnswers,
    memorySuggestions: restoredSuggestions,
    memoryConfirmations: {},
    cognitiveToolsUsed: new Set<string>(),
    cognitiveMeta: new Map<string, CognitiveToolMetadata>(),
    ...(input.context ? { context: input.context } : {}),
  };

  sessions.set(session.sessionId, session);
  return session;
}

function persistSession(
  memory: OrchestrationMemoryStore,
  session: OrchestrationSession,
  state: OrchestrationState,
  verificationGate: VerificationGate,
  finalWorkflow: RouteWorkflowStep[] | undefined,
): void {
  const now = new Date().toISOString();
  memory.recordSession({
    id: session.sessionId,
    state,
    message: session.message,
    taskMode: session.route.taskMode,
    route: slimRouteForStorage(session.route),
    questions: [],
    answers: { ...session.answers },
    memorySuggestions: session.memorySuggestions.map((suggestion) => ({ ...suggestion })),
    finalWorkflow: slimWorkflowForStorage(finalWorkflow ?? []),
    createdAt: session.createdAt,
    updatedAt: now,
  });

  if (state === "ready" && finalWorkflow && !session.outcomeReleased) {
    session.outcomeReleased = true;
    memory.recordOutcome({
      id: randomUUID(),
      sessionId: session.sessionId,
      taskMode: session.route.taskMode,
      workflow: slimWorkflowForStorage(finalWorkflow),
      verification: verificationGate,
      outcome: "workflow-released",
      createdAt: now,
    });
  }
}

function slimRouteForStorage(route: RouteIntentResult): Record<string, unknown> {
  return {
    taskMode: route.taskMode,
    recommended: route.recommended.map((r) => ({
      skillId: r.skill.id,
      confidence: r.confidence,
      score: r.score,
    })),
    workflow: route.workflow.map((step) => ({
      skillId: step.skill.id,
      role: step.role,
    })),
  };
}

function slimWorkflowForStorage(workflow: RouteWorkflowStep[]): unknown[] {
  return workflow.map((step) => ({
    skill: { id: step.skill.id, category: step.skill.category, title: step.skill.title },
    role: step.role,
    reason: step.reason,
  }));
}

function mergeInput(session: OrchestrationSession, input: OrchestrationInput): void {
  const incoming = (input.message || "").trim();
  if (incoming && incoming !== "Analyze and orchestrate current workspace task.") {
    session.message = incoming;
  }
  session.answers = { ...session.answers, ...(input.answers ?? {}) };
  session.brainstormingApproved = session.brainstormingApproved || input.brainstormingApproved === true;
  session.memoryConfirmations = { ...session.memoryConfirmations, ...(input.memoryConfirmations ?? {}) };
  if (input.context) {
    session.context = { ...session.context, ...input.context };
  }
}

function ensureMemorySuggestions(
  memory: OrchestrationMemoryStore,
  session: OrchestrationSession,
): MemorySuggestion[] {
  if (session.memorySuggestions.length > 0) {
    return session.memorySuggestions;
  }

  session.memorySuggestions = memory.suggest({
    taskMode: session.route.taskMode,
    workflowSkillIds: session.workflow.map((step) => step.skill.id),
    message: session.message,
    ...(session.context?.projectFingerprint ? { projectFingerprint: session.context.projectFingerprint } : {}),
  });
  return session.memorySuggestions;
}

function selectState(
  session: OrchestrationSession,
  pendingSuggestions: MemorySuggestion[],
): OrchestrationState {
  const tier = session.taskTier?.tier ?? "tier_2_standard";

  if (tier === "tier_0_inspect" || tier === "tier_1_micro") {
    if (pendingSuggestions.length > 0) {
      return "awaiting_memory_confirmation";
    }
    return "ready";
  }

  if (isSubstantiveWork(session) && !session.brainstormingApproved) {
    return "brainstorming_required";
  }
  if (pendingSuggestions.length > 0) {
    return "awaiting_memory_confirmation";
  }
  if (isSubstantiveWork(session)) {
    const cognitiveGate = checkCognitiveGate(session);
    if (!cognitiveGate.passed) {
      return "cognitive_required";
    }
  }
  return "ready";
}

export function classifyTaskTier(
  message: string,
  context?: OrchestrationInput["context"],
): TaskTierClassification {
  const msg = message.trim();

  // Tier 3: Heavy / Architecture / Security / Migrations
  if (
    /(security|vulnerability|exploit|cve|lỗ hổng|rò rỉ|bảo mật|architecture|architectural|refactor whole|rewrite|redesign|migration|di chuyển csdl|breaking change)/i.test(
      msg,
    )
  ) {
    return {
      tier: "tier_3_heavy",
      reason: "High blast radius: Architecture, Security, or breaking changes require strict 5-Gate protocol with Red-Team adversarial grill.",
      autoApproved: false,
      requiresCognitiveGate: true,
    };
  }

  // Tier 0: Inspect / Read-only / Query / Status / Git check
  if (isPureInspectRequest(msg)) {
    return {
      tier: "tier_0_inspect",
      reason: "Read-only inspection or informational query: zero modification blast radius.",
      autoApproved: true,
      requiresCognitiveGate: false,
    };
  }

  // Tier 1: Micro fix / Fast-path / Single file typo / Docs / Run test
  if (isMicroFixRequest(msg, context)) {
    return {
      tier: "tier_1_micro",
      reason: "Micro change: Single file typo, documentation, comments, or isolated verification test.",
      autoApproved: true,
      requiresCognitiveGate: false,
    };
  }

  // Tier 2: Standard Feature / Bug
  return {
    tier: "tier_2_standard",
    reason: "Standard development or bugfix: requires cognitive reasoning & pre-flight verification.",
    autoApproved: false,
    requiresCognitiveGate: true,
  };
}

function isPureInspectRequest(message: string): boolean {
  if (
    /(fix|sửa|build|tạo|thêm|add|implement|refactor|write|viết|modify|thay đổi|delete|remove|xóa|install|cài đặt|migrate|update|cập nhật|hoàn thiện|cải thiện|improve|optimize|tối ưu|nâng cấp|upgrade|change|tách|dọn|sync|đồng bộ)/i.test(
      message,
    )
  ) {
    return false;
  }
  return /(?:^|[^\p{L}\p{N}])(status|show|read|explain|what is|what's|la sao|là sao|giải thích|là gì|list|view|inspect|describe|check|compare|search|kiểm tra|xem|grep|find|diff|log|report|audit)(?:$|[^\p{L}\p{N}])/iu.test(
    message,
  );
}

function isMicroFixRequest(message: string, context?: OrchestrationInput["context"]): boolean {
  if (
    /(typo|chính tả|docstring|comment|chú thích|readme|format|lint|prettier|run test|chạy test|npm test|vitest|pytest|cargo test|go test)/i.test(
      message,
    )
  ) {
    if (!/(refactor|architecture|system|redesign|migration|overhaul)/i.test(message)) {
      return true;
    }
  }

  if (context?.files && context.files.length === 1 && message.length < 80) {
    if (/(fix small|quick fix|minor|sửa nhỏ|cập nhật nhỏ)/i.test(message)) {
      return true;
    }
  }

  return false;
}

function ensureBrainstormingFirst(
  registry: SkillRegistry,
  workflow: RouteWorkflowStep[],
  input: OrchestrationInput,
): RouteWorkflowStep[] {
  const existing = workflow.filter((step) => step.skill.id !== "productivity/brainstorming");
  const brainstorming = findSkillById(registry, "productivity/brainstorming");
  if (!brainstorming) {
    return workflow;
  }

  const step = {
    skill: brainstorming,
    role: "prepare" as const,
    reason: "Load and follow the real /brainstorming skill before substantive work.",
  };

  if (input.context?.mode === "brainstorming" || /\bbrainstorm(?:ing)?\b/i.test(input.message)) {
    return [step, ...existing];
  }

  if (isReadOnlyRequest(input.message)) {
    return workflow;
  }

  return [step, ...existing];
}

function findSkillById(registry: SkillRegistry, id: string): SkillRecord | undefined {
  const [category, skill] = id.split("/");
  if (!category || !skill) {
    return undefined;
  }

  try {
    return registry.getSkill(category, skill);
  } catch {
    return undefined;
  }
}

function buildVerificationGate(
  acceptedSuggestions: MemorySuggestion[],
  session?: OrchestrationSession,
): VerificationGate {
  const commands = acceptedSuggestions.flatMap((suggestion) => {
    const commands = suggestion.value.commands;
    return Array.isArray(commands) ? commands.filter((command): command is string => typeof command === "string") : [];
  });

  if (commands.length > 0) {
    return {
      commands: [...new Set(commands)],
      reason: "Memory-confirmed verification commands must pass before completion.",
    };
  }

  const files = session?.context?.files ?? [];
  const projectCommands: string[] = [];

  if (files.some((f) => /package\.json|package-lock\.json|\.tsx?$|\.jsx?$/.test(f))) {
    projectCommands.push("npm test");
  } else if (files.some((f) => /pyproject\.toml|requirements\.txt|setup\.py|\.py$/.test(f))) {
    projectCommands.push("pytest");
  } else if (files.some((f) => /Cargo\.toml|\.rs$/.test(f))) {
    projectCommands.push("cargo test");
  } else if (files.some((f) => /go\.mod|\.go$/.test(f))) {
    projectCommands.push("go test ./...");
  }

  return {
    commands: projectCommands,
    reason:
      projectCommands.length > 0
        ? "Inferred project verification commands before completion."
        : "Run the project's native verification commands (test, lint, typecheck) before completion.",
  };
}

function buildNextAction(
  state: OrchestrationState,
  session: OrchestrationSession,
  pendingSuggestions: MemorySuggestion[],
  firstSkillToLoad: SkillRecord | undefined,
): string {
  if (state === "brainstorming_required") {
    return [
      `1. USER REPORT (MANDATORY): Announce task mode '${session.route.taskMode}' and brainstorming scope to the terminal user.`,
      `2. Load productivity/brainstorming with kilo_get_skill, follow its hard-gate, get user approval, then call kilo_orchestrate_task again with brainstormingApproved=true.`,
    ].join("\n");
  }
  if (state === "awaiting_memory_confirmation") {
    return `Accept or reject memory suggestions before execution: ${pendingSuggestions.map((item) => item.key).join(", ")}.`;
  }
  if (state === "cognitive_required") {
    const req = COGNITIVE_REQUIREMENTS[session.route.taskMode] ?? {
      required: ["kilo_think_step", "kilo_grill_plan"],
      label: session.route.taskMode || "development",
    };
    const missing = req.required.filter((tool) => !session.cognitiveToolsUsed.has(tool));
    const toolList = missing.map((t) => `\`${t}\``).join(" and ");
    return [
      `[GATE 2: COGNITIVE REASONING GATE]`,
      `Brainstorming approved. You MUST execute cognitive reasoning before modifying code:`,
      `1. USER REPORT (MANDATORY): Output a 1-sentence [NEXT] update to the terminal user describing what 3 options you are analyzing.`,
      `2. Call ${toolList} with sessionId: "${session.sessionId}".`,
      `3. USER REPORT (MANDATORY): Announce the chosen option and key rationale before issuing the next tool call.`,
      `- If you inspected >4 files, call \`kilo_compact_context\` with sessionId: "${session.sessionId}" to lock architectural invariants [INVARIANT].`,
      `- For complex features, call \`kilo_benchmark_solution\` with sessionId: "${session.sessionId}" to audit against industry standards.`,
    ].join("\n");
  }
  if (state === "ready") {
    const workflow = executableWorkflow(session);
    if (workflow.length > 0) {
      const order = workflow.map((step) => step.skill.id).join(" -> ");
      const stepLines = workflow
        .map((step, idx) => `   ${idx + 1}. [${step.role}] \`${step.skill.id}\`: ${step.reason}`)
        .join("\n");
      return [
        `[GATE 3 -> GATE 4 -> GATE 5: READY TO EXECUTE]`,
        `1. GATE 3 (SKILL DELIVERY & USER REPORT):`,
        `   -> USER REPORT (MANDATORY): Announce finalized plan & chosen approach to user terminal before coding.`,
        `   -> Load workflow skill(s) before coding: Call \`kilo_get_skill\` with skill "${workflow[0]?.skill.id}" and sessionId "${session.sessionId}".`,
        `   -> (Optional) Call \`kilo_sentinel_status\` with sessionId "${session.sessionId}" to inspect supervisor telemetry.`,
        `2. GATE 4 (SURGICAL IMPLEMENTATION):`,
        `   Execute the workflow steps with defense-in-depth:`,
        stepLines,
        `3. GATE 5 (4D QUALITY & SELF-IMPROVEMENT):`,
        `   -> Verify against requirements and run test commands.`,
        `   -> Call \`kilo_record_reflection\` with sessionId "${session.sessionId}" to record lessons learned into SQLite memory.`,
      ].join("\n");
    }
  }
  if (firstSkillToLoad) {
    return `Load ${firstSkillToLoad.id} with kilo_get_skill, then follow the final workflow.`;
  }
  return session.route.nextAction;
}

function executableWorkflow(session: OrchestrationSession): RouteWorkflowStep[] {
  if (!session.brainstormingApproved) {
    return session.workflow;
  }

  return session.workflow.filter((step) => step.skill.id !== "productivity/brainstorming");
}

function isSubstantiveWork(session: OrchestrationSession): boolean {
  return !isReadOnlyRequest(session.message);
}

function isReadOnlyRequest(message: string): boolean {
  if (
    /(fix|sửa|build|tạo|thêm|add|implement|refactor|write|viết|update|cập nhật|change|thay đổi|delete|remove|xóa|install|cài|tối ưu|chậm|rối|bảo trì|tách|lỗ hổng|rò rỉ|test)/i.test(
      message,
    )
  ) {
    return false;
  }
  return /\b(status|show|read|explain|what is|what's|la sao|là sao|giải thích|là gì|list|view|inspect|describe|check|compare|search|kiểm tra|xem)\b/i.test(message);
}

function toJsonObject(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function toJsonArray(value: unknown): unknown[] {
  return JSON.parse(JSON.stringify(value)) as unknown[];
}

// ---------------------------------------------------------------------------
// Cognitive Gate — enforced at MCP protocol level (not markdown hints)
// ---------------------------------------------------------------------------

const COGNITIVE_REQUIREMENTS: Record<string, { required: string[]; label: string }> = {
  "bug":                   { required: ["kilo_trace_root_cause"],                           label: "bug fix" },
  "bug-test-first":        { required: ["kilo_trace_root_cause"],                           label: "bug fix with TDD" },
  "feature-build":         { required: ["kilo_think_step", "kilo_grill_plan"],              label: "feature build" },
  "workflow-optimization": { required: ["kilo_think_step", "kilo_grill_plan"],              label: "workflow optimization" },
  "architecture":          { required: ["kilo_think_step", "kilo_grill_plan"],              label: "architecture" },
  "ui":                    { required: ["kilo_think_step", "kilo_grill_plan"],              label: "UI & frontend design" },
  "mcp":                   { required: ["kilo_think_step", "kilo_grill_plan"],              label: "MCP development" },
  "spec":                  { required: ["kilo_think_step", "kilo_grill_plan"],              label: "spec planning" },
  "security":              { required: ["kilo_trace_root_cause", "kilo_grill_plan"],        label: "security hardening" },
  "backend-api":           { required: ["kilo_think_step", "kilo_grill_plan"],              label: "backend API development" },
  "research":              { required: ["kilo_think_step", "kilo_grill_plan"],              label: "deep research & data synthesis" },
  "general":               { required: ["kilo_think_step", "kilo_grill_plan"],              label: "general development" },
};

function checkCognitiveGate(session: OrchestrationSession): { passed: boolean; reason: string } {
  const req = COGNITIVE_REQUIREMENTS[session.route.taskMode] ?? {
    required: ["kilo_think_step", "kilo_grill_plan"],
    label: session.route.taskMode || "development",
  };

  // 1. Substance validation: verify that think_step (if called) was not just a placeholder
  const thinkMeta = session.cognitiveMeta.get("kilo_think_step");
  if (thinkMeta && thinkMeta.isSuperficial) {
    return {
      passed: false,
      reason: `[KILO-KIT COGNITIVE GATE] Thought submitted to kilo_think_step was superficial or placeholder (< 30 chars). You must articulate a substantive 3-option Trade-Off DAG (comparing Option A, Option B, and Option C with pros/cons/blast-radius) before code modification is unlocked.`,
    };
  }

  // 2. Substance validation: verify that grill_plan (if called) received a real plan
  const grillMeta = session.cognitiveMeta.get("kilo_grill_plan");
  if (grillMeta && grillMeta.planLength !== undefined && grillMeta.planLength < 30) {
    return {
      passed: false,
      reason: `[KILO-KIT COGNITIVE GATE] Plan submitted to kilo_grill_plan was too brief (< 30 chars). Provide a concrete architecture or implementation plan for adversarial red-teaming.`,
    };
  }

  // 3. Required tools presence check
  const missing = req.required.filter((tool) => !session.cognitiveToolsUsed.has(tool));
  if (missing.length > 0) {
    const toolList = missing.map((t) => `\`${t}\``).join(" and ");
    return {
      passed: false,
      reason: `[KILO-KIT COGNITIVE GATE] Task mode '${session.route.taskMode}' (${req.label}) requires ${toolList} before writing or executing code. Call ${toolList} with the current plan/error, then retry.`,
    };
  }

  return { passed: true, reason: "" };
}
