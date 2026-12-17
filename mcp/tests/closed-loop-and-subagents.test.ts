import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createSqliteOrchestrationMemory } from "../src/orchestration-memory.js";
import { createOrchestrator } from "../src/orchestrator.js";
import { createSkillRegistry } from "../src/registry.js";
import { routeIntent } from "../src/router.js";
import { buildSubagentMissionPlan, synthesizeSubagentMission } from "../src/subagent-coordinator.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("Closed-Loop Learning Fixes (Unicode FTS5, Scoping, Operating Rules, Rehydration)", () => {
  it("filters out irrelevant reflections and respects Vietnamese Unicode tokens + project scoping", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-closed-loop-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    // Store an unrelated student project reflection
    memory.recordReflection({
      taskMode: "general",
      taskSummary: "Chẩn đoán sạc pin laptop Dell Latitude E7470 trên Fedora",
      correctApproach: "Kiểm tra upower và ngưỡng sạc BIOS",
      wrongPathsEncountered: ["Đoán hỏng adapter không kiểm tra ACPI"],
      lessonsLearned: "Luôn đọc sysfs power_supply trước khi kết luận lỗi phần cứng pin Dell.",
      projectFingerprint: "fedora-laptop",
    });

    // Store a relevant SQLite FTS5 Vietnamese reflection
    memory.recordReflection({
      taskMode: "workflow-optimization",
      taskSummary: "Tối ưu truy xuất bộ nhớ SQLite FTS5 BM25 tiếng Việt cho Kilo-Kit",
      correctApproach: "Dùng Unicode tokenizer lọc stopword tiếng Việt và chuẩn hóa điểm BM25",
      wrongPathsEncountered: ["Dùng regex ASCII bỏ sót từ có dấu tiếng Việt"],
      lessonsLearned: "Chuẩn hóa BM25 và lọc stopword tiếng Việt giúp truy xuất bộ nhớ Kilo-Kit chính xác.",
      projectFingerprint: "KILO-KIT",
    });

    const suggestions = memory.suggest({
      taskMode: "workflow-optimization",
      workflowSkillIds: [],
      message: "Đánh giá và tối ưu truy xuất bộ nhớ SQLite tiếng Việt trong Kilo-Kit",
      projectFingerprint: "KILO-KIT",
    });

    const lessonKeys = suggestions.filter((s) => s.key.startsWith("lesson:"));
    expect(lessonKeys.length).toBe(1);
    expect(lessonKeys[0]?.title).toContain("SQLite FTS5");
    expect(lessonKeys[0]?.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it("never injects reflections for the default fallback placeholder message", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-default-msg-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    memory.recordReflection({
      taskMode: "agent-system",
      taskSummary: "Some past session",
      correctApproach: "Did something",
      wrongPathsEncountered: [],
      lessonsLearned: "Always analyze and orchestrate current workspace task carefully.",
    });

    const suggestions = memory.suggest({
      taskMode: "agent-system",
      workflowSkillIds: [],
      message: "Analyze and orchestrate current workspace task.",
    });

    expect(suggestions.filter((s) => s.key.startsWith("lesson:"))).toHaveLength(0);
  });

  it("activates operating-rule facts when relevant and deduplicates identical reflections & decisions", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-facts-dedup-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    memory.rememberFact({
      kind: "operating-rule",
      key: "preference:database:sqlite-wal",
      value: { journalMode: "WAL", synchronous: "NORMAL" },
      confidence: 1.0,
      source: "audit-decision",
    });

    const matched = memory.suggest({
      taskMode: "backend-api",
      workflowSkillIds: [],
      message: "Optimize sqlite database performance with WAL journal",
    });
    expect(matched.some((s) => s.key === "preference:database:sqlite-wal")).toBe(true);

    // Deduplicate identical reflections
    const r1 = memory.recordReflection({
      taskMode: "bug",
      taskSummary: "Fix duplicate record",
      correctApproach: "Hash content before insert",
      wrongPathsEncountered: [],
      lessonsLearned: "Prevent duplicate reflections with SHA-256 hash.",
    });
    const r2 = memory.recordReflection({
      taskMode: "bug",
      taskSummary: "Fix duplicate record",
      correctApproach: "Hash content before insert",
      wrongPathsEncountered: [],
      lessonsLearned: "Prevent duplicate reflections with SHA-256 hash.",
    });
    expect(r2.id).toBe(r1.id);
    expect(memory.getReflections()).toHaveLength(1);

    // Deduplicate identical decisions
    memory.recordDecision({ suggestionKey: "preference:database:sqlite-wal", decision: "accepted" });
    memory.recordDecision({ suggestionKey: "preference:database:sqlite-wal", decision: "accepted" });
    expect(memory.report().decisions).toHaveLength(1);
  });

  it("preserves original session message on continuation and rehydrates sessions from SQLite", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-rehydrate-"));
    const dbPath = path.join(dir, "orchestrator.sqlite");
    const registry = await createSkillRegistry({ repoRoot });

    const memory1 = await createSqliteOrchestrationMemory({ filePath: dbPath });
    const orch1 = createOrchestrator({ registry, memory: memory1 });

    const first = orch1.orchestrate({
      message: "Tạo tính năng thanh toán VietQR cho đơn hàng",
    });
    expect(first.state).toBe("brainstorming_required");

    // Continue without re-passing message (empty string) -> must NOT overwrite original message!
    const continued = orch1.orchestrate({
      message: "",
      sessionId: first.sessionId,
      brainstormingApproved: true,
    });
    expect(continued.message).toBe("Tạo tính năng thanh toán VietQR cho đơn hàng");

    // Simulate MCP server restart with a brand new orchestrator instance reading same SQLite
    const memory2 = await createSqliteOrchestrationMemory({ filePath: dbPath });
    const orch2 = createOrchestrator({ registry, memory: memory2 });
    const resumed = orch2.orchestrate({
      message: "",
      sessionId: first.sessionId,
    });
    expect(resumed.message).toBe("Tạo tính năng thanh toán VietQR cho đơn hàng");
    expect(resumed.brainstormingApproved !== false).toBe(true);
  });

  it("feeds empirical skill effectiveness scores from reflections back into routeIntent", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-skill-loop-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });
    const registry = await createSkillRegistry({ repoRoot });

    memory.recordReflection({
      taskMode: "workflow-optimization",
      taskSummary: "Session 1",
      correctApproach: "Approach 1",
      wrongPathsEncountered: [],
      skillsEvaluated: [{ skillId: "engineering/context-engineering", score: 98 }],
      lessonsLearned: "Context engineering worked great 1.",
    });
    memory.recordReflection({
      taskMode: "workflow-optimization",
      taskSummary: "Session 2",
      correctApproach: "Approach 2",
      wrongPathsEncountered: [],
      skillsEvaluated: [{ skillId: "engineering/context-engineering", score: 96 }],
      lessonsLearned: "Context engineering worked great 2.",
    });

    const eff = memory.getSkillEffectiveness?.();
    expect(eff?.get("engineering/context-engineering")?.samples).toBe(2);
    expect(eff?.get("engineering/context-engineering")?.avgScore).toBe(97);

    const routed = routeIntent(
      registry,
      { message: "Optimize workflow context and skills", limit: 5 },
      { skillEffectiveness: eff },
    );
    const entry = routed.decisionTrail.find((d) => d.skillId === "engineering/context-engineering");
    expect(entry?.scoreBreakdown.learnedEffectiveness).toBeGreaterThan(0);
  });

  it("matches Vietnamese diacritic signals cleanly (đánh giá, đặc tả, đăng nhập, nghiên cứu)", async () => {
    const registry = await createSkillRegistry({ repoRoot });
    expect(routeIntent(registry, { message: "đánh giá chất lượng mã nguồn backend" }).taskMode).toBe("review");
    expect(routeIntent(registry, { message: "viết đặc tả yêu cầu hệ thống" }).taskMode).toBe("spec");
    expect(routeIntent(registry, { message: "làm API đăng nhập bảo mật" }).taskMode).toBe("backend-api");
    expect(routeIntent(registry, { message: "nghiên cứu cơ chế bộ nhớ agent" }).taskMode).toBe("research");
  });
});

describe("Tool #25: kilo_coordinate_subagents (3 Roles, 3 Presets, Guardrails & Synthesis)", () => {
  it("recommends SKIP_SUBAGENTS for a trivial single-file edit", () => {
    const plan = buildSubagentMissionPlan({
      objective: "Fix typo in README",
      tasks: [
        {
          role: "Quick Editor",
          kind: "builder",
          scope: "Fix one typo in README.md",
          targetFiles: ["README.md"],
        },
      ],
    });
    expect(plan.recommendation).toBe("SKIP_SUBAGENTS");
    expect(plan.skipReason).toContain("1-file");
  });

  it("builds parallel_research preset as Wave 1 parallel researchers with compressed contracts", () => {
    const plan = buildSubagentMissionPlan({
      objective: "Evaluate SQLite FTS5 vs vector search for Kilo-Kit",
      preset: "parallel_research",
    });
    expect(plan.recommendation).toBe("DISPATCH");
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]?.parallel).toBe(true);
    expect(plan.mission.tasks).toHaveLength(3);
    expect(plan.mission.tasks.every((t) => t.kind === "researcher")).toBe(true);
    expect(plan.mission.tasks[0]?.brief).toContain("COMPRESSED RESEARCH CONTRACT");
  });

  it("auto-sequences overlapping inherit builders and appends a fresh independent reviewer", () => {
    const plan = buildSubagentMissionPlan({
      objective: "Upgrade memory retrieval and session persistence",
      tasks: [
        {
          id: "builder-a",
          role: "Memory Retrieval Builder",
          kind: "builder",
          scope: "Fix BM25 scoring in orchestration-memory.ts",
          targetFiles: ["mcp/src/orchestration-memory.ts"],
          workspaceMode: "inherit",
        },
        {
          id: "builder-b",
          role: "Session Rehydration Builder",
          kind: "builder",
          scope: "Add session persistence helpers in orchestration-memory.ts",
          targetFiles: ["mcp/src/orchestration-memory.ts"],
          workspaceMode: "inherit",
        },
      ],
    });

    expect(plan.recommendation).toBe("DISPATCH");
    expect(plan.conflictsDetected).toHaveLength(1);
    expect(plan.conflictsDetected[0]?.overlappingTargets).toContain("mcp/src/orchestration-memory.ts");

    const taskA = plan.mission.tasks.find((t) => t.id === "builder-a");
    const taskB = plan.mission.tasks.find((t) => t.id === "builder-b");
    const reviewer = plan.mission.tasks.find((t) => t.kind === "reviewer");
    expect(taskA?.wave).toBe(1);
    expect(taskB?.wave).toBe(2);
    expect(reviewer?.wave).toBe(3);
  });

  it("persists mission + results in SQLite and detects file collisions, out-of-scope edits, and low confidence on synthesize", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-subagent-db-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    const plan = buildSubagentMissionPlan({
      objective: "Refactor frontend & backend modules",
      tasks: [
        {
          id: "builder-fe",
          role: "Frontend Builder",
          kind: "builder",
          scope: "Update UI components",
          targetFiles: ["frontend/src"],
          workspaceMode: "share",
        },
        {
          id: "builder-be",
          role: "Backend Builder",
          kind: "builder",
          scope: "Update API routes",
          targetFiles: ["backend/src"],
          workspaceMode: "share",
        },
      ],
      autoAddReviewer: false,
    });

    memory.saveSubagentMission?.(plan.mission);
    memory.recordSubagentResult?.({
      missionId: plan.mission.id,
      taskId: "builder-fe",
      status: "completed",
      summary: "Updated UI components",
      filesModified: ["frontend/src/App.tsx", "shared/types.ts"],
      rulings: ["Ruling: Kept modal stateless — avoids stale state — low rework cost"],
      confidence: 0.9,
    });
    memory.recordSubagentResult?.({
      missionId: plan.mission.id,
      taskId: "builder-be",
      status: "completed",
      summary: "Updated API routes",
      filesModified: ["backend/src/api.ts", "shared/types.ts"],
      confidence: 0.55,
    });

    const loadedMission = memory.getSubagentMission?.(plan.mission.id);
    const loadedResults = memory.getSubagentResults?.(plan.mission.id) ?? [];
    expect(loadedMission).toBeDefined();

    const synthesis = synthesizeSubagentMission(loadedMission!, loadedResults);
    expect(synthesis.readinessVerdict).toBe("NEEDS_RESOLUTION");
    expect(synthesis.fileCollisions).toEqual([{ file: "shared/types.ts", tasks: ["builder-fe", "builder-be"] }]);
    expect(synthesis.outOfScopeEdits.length).toBeGreaterThanOrEqual(2);
    expect(synthesis.lowConfidenceFindings).toHaveLength(1);
    expect(synthesis.rulingsLedger).toHaveLength(1);
  });
});
