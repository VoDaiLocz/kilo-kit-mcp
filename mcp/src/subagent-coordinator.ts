import { randomUUID } from "node:crypto";

import type {
  SubagentMissionRecord,
  SubagentMissionTask,
  SubagentResultRecord,
} from "./orchestration-types.js";

export type SubagentRoleKind = "researcher" | "builder" | "reviewer";
export type SubagentPreset = "parallel_research" | "build_and_verify" | "deep_audit";
export type SubagentWorkspaceMode = "inherit" | "share" | "branch";
export type SubagentModelTier = "fast" | "balanced" | "deep";

export interface SubagentTaskInput {
  id?: string | undefined;
  role: string;
  kind: SubagentRoleKind;
  scope: string;
  targetFiles?: string[] | undefined;
  dependsOn?: string[] | undefined;
  workspaceMode?: SubagentWorkspaceMode | undefined;
  modelTier?: SubagentModelTier | undefined;
}

export interface PlanSubagentMissionInput {
  sessionId?: string | undefined;
  objective: string;
  preset?: SubagentPreset | undefined;
  tasks?: SubagentTaskInput[] | undefined;
  targetFiles?: string[] | undefined;
  compressedContracts?: boolean | undefined;
  autoAddReviewer?: boolean | undefined;
}

export interface SubagentConflictWarning {
  taskA: string;
  taskB: string;
  overlappingTargets: string[];
  resolution: string;
}

export interface SubagentPlanOutput {
  recommendation: "DISPATCH" | "SKIP_SUBAGENTS";
  skipReason?: string | undefined;
  mission: SubagentMissionRecord;
  waves: Array<{ wave: number; parallel: boolean; tasks: SubagentMissionTask[] }>;
  conflictsDetected: SubagentConflictWarning[];
  dispatchGuidance: string;
}

export interface SubagentSynthesisOutput {
  missionId: string;
  objective: string;
  mode: string;
  completion: {
    completed: number;
    blocked: number;
    failed: number;
    pending: number;
    total: number;
  };
  readinessVerdict: "READY_TO_INTEGRATE" | "NEEDS_RESOLUTION" | "INCOMPLETE";
  fileCollisions: Array<{ file: string; tasks: string[] }>;
  outOfScopeEdits: Array<{ taskId: string; file: string }>;
  lowConfidenceFindings: Array<{ taskId: string; confidence: number; summary: string }>;
  rulingsLedger: Array<{ taskId: string; ruling: string }>;
  unifiedFindings: Array<{ taskId: string; role: string; status: string; summary: string; findings: string[] }>;
  nextAction: string;
}

const READ_ONLY_KINDS = new Set<SubagentRoleKind>(["researcher", "reviewer"]);

export function buildPresetTasks(
  preset: SubagentPreset,
  objective: string,
  targetFiles: string[] = [],
): SubagentTaskInput[] {
  const cleanTargets = targetFiles.map(normalizePathToken).filter(Boolean);

  if (preset === "parallel_research") {
    return [
      {
        id: "researcher-codebase",
        role: "Codebase Scout",
        kind: "researcher",
        scope: `Inspect local codebase for "${objective}": locate exact files, entry points, types, and existing patterns.`,
        targetFiles: cleanTargets,
        workspaceMode: "inherit",
        modelTier: "fast",
      },
      {
        id: "researcher-external",
        role: "Docs & Best-Practice Researcher",
        kind: "researcher",
        scope: `Research official documentation, GitHub references, and proven 2026 patterns relevant to "${objective}".`,
        workspaceMode: "inherit",
        modelTier: "balanced",
      },
      {
        id: "researcher-risks",
        role: "Edge-Case & Trade-off Analyst",
        kind: "researcher",
        scope: `Identify failure modes, performance traps, security risks, and simplest architecture options for "${objective}".`,
        targetFiles: cleanTargets,
        workspaceMode: "inherit",
        modelTier: "fast",
      },
    ];
  }

  if (preset === "deep_audit") {
    return [
      {
        id: "researcher-architecture",
        role: "Architecture & Clean-Code Auditor",
        kind: "researcher",
        scope: `Audit structure, module boundaries, dead code, duplication, and maintainability for "${objective}".`,
        targetFiles: cleanTargets,
        workspaceMode: "inherit",
        modelTier: "balanced",
      },
      {
        id: "researcher-security-perf",
        role: "Security & Performance Auditor",
        kind: "researcher",
        scope: `Audit security boundaries, input validation, DB/IO bottlenecks, and failure recovery for "${objective}".`,
        targetFiles: cleanTargets,
        workspaceMode: "inherit",
        modelTier: "balanced",
      },
      {
        id: "reviewer-synthesis",
        role: "Severity & Priority Reviewer",
        kind: "reviewer",
        scope: `Cross-check all audit findings for "${objective}", remove false positives, and rank concrete fixes P0->P2.`,
        targetFiles: cleanTargets,
        dependsOn: ["researcher-architecture", "researcher-security-perf"],
        workspaceMode: "inherit",
        modelTier: "balanced",
      },
    ];
  }

  // preset === "build_and_verify"
  return [
    {
      id: "builder-main",
      role: "Scoped Implementer",
      kind: "builder",
      scope: `Implement "${objective}" strictly within target files and run native build/test verification.`,
      targetFiles: cleanTargets,
      workspaceMode: "inherit",
      modelTier: "balanced",
    },
    {
      id: "reviewer-fresh",
      role: "Fresh Independent Reviewer",
      kind: "reviewer",
      scope: `Independently inspect git diff and test output for "${objective}" against spec, edge cases, and regressions (zero self-review bias).`,
      targetFiles: cleanTargets,
      dependsOn: ["builder-main"],
      workspaceMode: "inherit",
      modelTier: "balanced",
    },
  ];
}

export function buildSubagentMissionPlan(input: PlanSubagentMissionInput): SubagentPlanOutput {
  const missionId = `mission-${randomUUID().slice(0, 8)}`;
  const compressed = input.compressedContracts !== false;
  const effectiveMode = input.preset ?? "custom";

  const rawTasks: SubagentTaskInput[] =
    input.tasks && input.tasks.length > 0
      ? input.tasks
      : buildPresetTasks(input.preset ?? "parallel_research", input.objective, input.targetFiles ?? []);

  // Harness guardrail: skip subagent overhead for trivial single-file tasks
  const isTrivialSingleFile =
    !input.preset &&
    rawTasks.length === 1 &&
    (rawTasks[0]?.targetFiles?.length ?? 0) === 1 &&
    rawTasks[0]?.kind === "builder";

  const normalizedTasks: SubagentTaskInput[] = rawTasks.map((t, idx) => ({
    ...t,
    id: (t.id && t.id.trim()) || `${t.kind}-${idx + 1}`,
    targetFiles: (t.targetFiles ?? []).map(normalizePathToken).filter(Boolean),
    dependsOn: [...(t.dependsOn ?? [])],
  }));

  const builderIds = normalizedTasks.filter((t) => t.kind === "builder").map((t) => t.id!);
  const hasReviewerAlready = normalizedTasks.some((t) => t.kind === "reviewer");
  const shouldAddReviewer =
    !isTrivialSingleFile && input.autoAddReviewer !== false && builderIds.length > 0 && !hasReviewerAlready;

  if (shouldAddReviewer) {
    normalizedTasks.push({
      id: "reviewer-fresh",
      role: "Fresh Independent Reviewer",
      kind: "reviewer",
      scope: `Independently verify all builder outputs for "${input.objective}" against spec fidelity, diff quality, edge cases, and test evidence.`,
      targetFiles: [...new Set(normalizedTasks.flatMap((t) => t.targetFiles ?? []))],
      dependsOn: builderIds,
      workspaceMode: "inherit",
      modelTier: "balanced",
    });
  }

  // Assign Waves:
  // Wave 1: researchers (parallel read-only)
  // Wave 2+: builders (parallel if disjoint/isolated worktree, else auto-sequenced on collision)
  // Final Wave: reviewers (fresh independent verification)
  const researcherIds = normalizedTasks.filter((t) => t.kind === "researcher").map((t) => t.id!);
  const waveMap = new Map<string, number>();
  const conflictsDetected: SubagentConflictWarning[] = [];

  for (const t of normalizedTasks) {
    if (t.kind === "researcher") {
      waveMap.set(t.id!, 1);
    }
  }

  const baseBuilderWave = researcherIds.length > 0 ? 2 : 1;
  const builders = normalizedTasks.filter((t) => t.kind === "builder");
  for (const b of builders) {
    const depWaves = (b.dependsOn ?? []).map((dep) => waveMap.get(dep) ?? 0);
    const maxDep = depWaves.length > 0 ? Math.max(...depWaves) : 0;
    waveMap.set(b.id!, Math.max(baseBuilderWave, maxDep + 1));
  }

  // Write-ownership collision guard across same-wave builders
  for (let i = 0; i < builders.length; i++) {
    for (let j = i + 1; j < builders.length; j++) {
      const a = builders[i]!;
      const b = builders[j]!;
      const waveA = waveMap.get(a.id!) ?? baseBuilderWave;
      const waveB = waveMap.get(b.id!) ?? baseBuilderWave;
      if (waveA !== waveB) continue;

      const wsA = a.workspaceMode ?? "inherit";
      const wsB = b.workspaceMode ?? "inherit";
      const overlaps = findOverlappingTargets(a.targetFiles ?? [], b.targetFiles ?? []);

      if (overlaps.length > 0 && wsA === "inherit" && wsB === "inherit") {
        const nextWave = waveA + 1;
        waveMap.set(b.id!, nextWave);
        b.dependsOn = [...new Set([...(b.dependsOn ?? []), a.id!])];
        conflictsDetected.push({
          taskA: a.id!,
          taskB: b.id!,
          overlappingTargets: overlaps,
          resolution: `Auto-sequenced '${b.id}' to Wave ${nextWave} after '${a.id}' to prevent concurrent write collision on inherit workspace (or switch builders to workspace='branch'/'share').`,
        });
      }
    }
  }

  const maxPriorWave = Math.max(0, ...waveMap.values());
  for (const t of normalizedTasks) {
    if (t.kind === "reviewer") {
      const depWaves = (t.dependsOn ?? []).map((dep) => waveMap.get(dep) ?? 0);
      const minWave = Math.max(maxPriorWave + 1, ...depWaves.map((w) => w + 1));
      waveMap.set(t.id!, minWave);
    }
  }

  const missionTasks: SubagentMissionTask[] = normalizedTasks.map((t) => {
    const isReadOnly = READ_ONLY_KINDS.has(t.kind);
    const workspaceMode: SubagentWorkspaceMode = isReadOnly
      ? "inherit"
      : t.workspaceMode ?? (builders.length > 1 ? "share" : "inherit");
    const modelTier: SubagentModelTier =
      t.modelTier ?? (t.kind === "researcher" ? "fast" : "balanced");
    const wave = waveMap.get(t.id!) ?? 1;
    const outputContract = buildOutputContract(t.kind, compressed);
    const brief = buildIsolatedBrief({
      missionId,
      objective: input.objective,
      taskId: t.id!,
      role: t.role,
      kind: t.kind,
      scope: t.scope,
      targetFiles: t.targetFiles ?? [],
      workspaceMode,
      isReadOnly,
      outputContract,
    });

    return {
      id: t.id!,
      role: t.role,
      kind: t.kind,
      wave,
      scope: t.scope,
      targetFiles: t.targetFiles ?? [],
      dependsOn: t.dependsOn ?? [],
      workspaceMode,
      modelTier,
      outputContract,
      brief,
    };
  });

  const waveNumbers = [...new Set(missionTasks.map((t) => t.wave))].sort((a, b) => a - b);
  const waves = waveNumbers.map((wave) => {
    const tasksInWave = missionTasks.filter((t) => t.wave === wave);
    return {
      wave,
      parallel: tasksInWave.length > 1,
      tasks: tasksInWave,
    };
  });

  const now = new Date().toISOString();
  const mission: SubagentMissionRecord = {
    id: missionId,
    sessionId: input.sessionId,
    objective: input.objective,
    mode: effectiveMode,
    compressedContracts: compressed,
    tasks: missionTasks,
    status: "planned",
    createdAt: now,
    updatedAt: now,
  };

  if (isTrivialSingleFile) {
    return {
      recommendation: "SKIP_SUBAGENTS",
      skipReason:
        "Single isolated 1-file edit detected. Harness best-practice: execute inline in main thread with direct edit + test verification (faster, cheaper, zero coordination overhead).",
      mission,
      waves,
      conflictsDetected,
      dispatchGuidance: "Execute directly in the main thread without spawning subagents.",
    };
  }

  const dispatchGuidance = [
    `Execute waves in order (${waves.map((w) => `Wave ${w.wave}: ${w.tasks.length} ${w.parallel ? "parallel" : "single"}`).join(" -> ")}).`,
    "Dispatch each subagent with ONLY its isolated `brief` (never forward full parent conversation history).",
    `After each subagent completes, call \`kilo_coordinate_subagents({ action: "record_result", missionId: "${missionId}", taskId, status, summary, findings, filesModified, rulings, confidence })\`.`,
    `When all waves finish, call \`kilo_coordinate_subagents({ action: "synthesize", missionId: "${missionId}" })\` to run conflict checks and generate the Synthesis Ledger.`,
  ].join("\n");

  return {
    recommendation: "DISPATCH",
    mission,
    waves,
    conflictsDetected,
    dispatchGuidance,
  };
}

export function synthesizeSubagentMission(
  mission: SubagentMissionRecord,
  results: SubagentResultRecord[],
): SubagentSynthesisOutput {
  const latestByTask = new Map<string, SubagentResultRecord>();
  for (const r of results) {
    latestByTask.set(r.taskId, r);
  }

  let completed = 0;
  let blocked = 0;
  let failed = 0;
  let pending = 0;

  const fileEditors = new Map<string, Set<string>>();
  const outOfScopeEdits: Array<{ taskId: string; file: string }> = [];
  const lowConfidenceFindings: Array<{ taskId: string; confidence: number; summary: string }> = [];
  const rulingsLedger: Array<{ taskId: string; ruling: string }> = [];
  const unifiedFindings: SubagentSynthesisOutput["unifiedFindings"] = [];

  for (const task of mission.tasks) {
    const res = latestByTask.get(task.id);
    if (!res) {
      pending++;
      continue;
    }
    if (res.status === "completed") completed++;
    else if (res.status === "blocked") blocked++;
    else failed++;

    for (const file of res.filesModified ?? []) {
      const norm = normalizePathToken(file);
      if (!norm) continue;
      const set = fileEditors.get(norm) ?? new Set<string>();
      set.add(task.id);
      fileEditors.set(norm, set);

      if (task.targetFiles.length > 0 && !matchesAnyTarget(norm, task.targetFiles)) {
        outOfScopeEdits.push({ taskId: task.id, file: norm });
      }
    }

    if (typeof res.confidence === "number" && res.confidence < 0.7) {
      lowConfidenceFindings.push({
        taskId: task.id,
        confidence: res.confidence,
        summary: res.summary,
      });
    }

    for (const ruling of res.rulings ?? []) {
      if (ruling.trim()) {
        rulingsLedger.push({ taskId: task.id, ruling: ruling.trim() });
      }
    }

    unifiedFindings.push({
      taskId: task.id,
      role: task.role,
      status: res.status,
      summary: res.summary,
      findings: res.findings ?? [],
    });
  }

  const fileCollisions = [...fileEditors.entries()]
    .filter(([, tasks]) => tasks.size > 1)
    .map(([file, tasks]) => ({ file, tasks: [...tasks] }));

  let readinessVerdict: SubagentSynthesisOutput["readinessVerdict"] = "READY_TO_INTEGRATE";
  if (pending > 0) {
    readinessVerdict = "INCOMPLETE";
  } else if (blocked > 0 || failed > 0 || fileCollisions.length > 0 || outOfScopeEdits.length > 0) {
    readinessVerdict = "NEEDS_RESOLUTION";
  }

  const nextAction =
    readinessVerdict === "READY_TO_INTEGRATE"
      ? `All ${completed}/${mission.tasks.length} subagent tasks succeeded with zero file collisions. Proceed to final verification and call kilo_record_reflection.`
      : readinessVerdict === "INCOMPLETE"
        ? `${pending} subagent task(s) still pending. Finish remaining waves and record their results.`
        : `Resolve ${blocked + failed} blocked/failed task(s), ${fileCollisions.length} file collision(s), or ${outOfScopeEdits.length} out-of-scope edit(s) before merging.`;

  return {
    missionId: mission.id,
    objective: mission.objective,
    mode: mission.mode,
    completion: {
      completed,
      blocked,
      failed,
      pending,
      total: mission.tasks.length,
    },
    readinessVerdict,
    fileCollisions,
    outOfScopeEdits,
    lowConfidenceFindings,
    rulingsLedger,
    unifiedFindings,
    nextAction,
  };
}

function buildOutputContract(kind: SubagentRoleKind, compressed: boolean): string {
  if (!compressed) {
    return "Return a concise structured Markdown summary with findings, files modified (if any), verification command results, confidence (0.0-1.0), and rulings.";
  }
  if (kind === "researcher") {
    return [
      "COMPRESSED RESEARCH CONTRACT (~3x lower context cost):",
      "- Format each finding: `<path:line or url> — \`symbol/topic\` — concise fact (<=20 words)`",
      "- Include `confidence: <0.0-1.0>` and `gaps: <unknowns or none>`",
      "- End with `totals: <N findings, M sources>` — NO filler prose.",
    ].join("\n");
  }
  if (kind === "builder") {
    return [
      "COMPRESSED BUILDER CONTRACT:",
      "- `<path:line-range> — <exact change <=15 words>`",
      "- `verified: <exact test/build command & PASS/FAIL>`",
      "- `rulings: Ruling: <decision> — <why> — <cost if wrong>` (or `none`)",
      "- If blocked/out-of-scope, start first line with `BLOCKED:` or `OUT_OF_SCOPE:`.",
    ].join("\n");
  }
  return [
    "COMPRESSED REVIEWER CONTRACT (Fresh-Context Anti-Bias):",
    "- `<path:line> — [BLOCKER|WARN|NOTE] <problem>. <concrete fix>.`",
    "- `verdict: APPROVED | CHANGES_REQUESTED`",
    "- `totals: N_BLOCKER N_WARN N_NOTE` — sorted by file then line ascending.",
  ].join("\n");
}

function buildIsolatedBrief(params: {
  missionId: string;
  objective: string;
  taskId: string;
  role: string;
  kind: SubagentRoleKind;
  scope: string;
  targetFiles: string[];
  workspaceMode: SubagentWorkspaceMode;
  isReadOnly: boolean;
  outputContract: string;
}): string {
  const ownershipLine = params.isReadOnly
    ? "READ-ONLY ONLY: Do NOT modify any files. Inspect, verify, and report evidence."
    : params.targetFiles.length > 0
      ? `WRITE OWNERSHIP BOUNDARY: ONLY modify files matching [${params.targetFiles.join(", ")}] (workspace: ${params.workspaceMode}). Never edit outside your lane.`
      : `WRITE SCOPE (workspace: ${params.workspaceMode}): Keep edits strictly minimal and scoped to your task.`;

  return [
    `[KILO-C4 SUBAGENT BRIEF | Mission: ${params.missionId} | Task: ${params.taskId}]`,
    `Role: ${params.role} (${params.kind})`,
    `Objective: ${params.objective}`,
    `Scope: ${params.scope}`,
    ownershipLine,
    "Rulings-Not-Stalls: Do NOT stall on routine choices; record technical decisions as `Ruling: <what> — <why> — <cost if wrong>`. Stop ONLY on destructive ops, security risks, or broken specs.",
    "",
    params.outputContract,
  ].join("\n");
}

function normalizePathToken(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function findOverlappingTargets(filesA: string[], filesB: string[]): string[] {
  const overlaps: string[] = [];
  for (const a of filesA) {
    for (const b of filesB) {
      if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) {
        overlaps.push(a.length >= b.length ? a : b);
      }
    }
  }
  return [...new Set(overlaps)];
}

function matchesAnyTarget(file: string, targets: string[]): boolean {
  return targets.some((t) => file === t || file.startsWith(`${t}/`) || file.endsWith(`/${t}`));
}
