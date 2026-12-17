import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MAX_PROFILE_ENTRIES_PER_SCOPE, resolveProjectFingerprint } from "../src/memory-evolution.js";
import { createSqliteOrchestrationMemory } from "../src/orchestration-memory.js";
import { createOrchestrator } from "../src/orchestrator.js";
import { createSkillRegistry } from "../src/registry.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("Kilo-Kit Dream & Evolve Engine (Tool #26 + Core Profiles + Bi-Temporal + ACE Feedback)", () => {
  it("eliminates Vietnamese single-syllable false positives (live regression from session 573dd73d)", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-vn-precision-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    memory.recordReflection({
      taskMode: "general",
      taskSummary: "Giải thích vì sao orderid lại xuất hiện ở từng món trong Order-details",
      correctApproach: "Giải thích trực diện bằng sự so sánh 2 bảng Orders và Order-details",
      wrongPathsEncountered: ["Giải thích bằng thuật ngữ hàn lâm 1NF 2NF 3NF"],
      lessonsLearned: "Người học thường nghĩ orderid chỉ xuất hiện ở một bảng duy nhất, cần giải thích Foreign Key trực quan.",
    });

    memory.recordReflection({
      taskMode: "bug",
      taskSummary: "Chuẩn hóa 4 Sơ đồ hoạt động (Hình 2.5 đến 2.8) theo đúng phong cách thiết kế Spotify",
      correctApproach: "Khung bảng Swimlane 2 tầng chia 2 làn Actor và Hệ thống",
      wrongPathsEncountered: ["Vẽ nhiều nút End State gây phân tán luồng"],
      lessonsLearned: "Khi thiết kế sơ đồ hoạt động theo mẫu cụ thể cần phân tích từng bước tự học cho chuẩn.",
    });

    const suggestions = memory.suggest({
      taskMode: "general",
      workflowSkillIds: [],
      message:
        "xem cái sql để xem cái phiên ms nó hoạt động thế nào nhưng tôi k biết thiết kế sao cho nó thành 1 hệ thống tự học tự cải tiến dần resreasch các repo xem hướng đi ngta giải quyết cái bài toán này như nào",
    });

    expect(suggestions.filter((s) => s.key.startsWith("lesson:"))).toHaveLength(0);
  });

  it("never mistakes os.homedir() basename for a project fingerprint, and resolves real git repos", () => {
    const homeResolved = resolveProjectFingerprint({ workspaceRoot: os.homedir() });
    expect(homeResolved).toBeUndefined();

    const explicitHome = resolveProjectFingerprint({ explicit: path.basename(os.homedir()) });
    expect(explicitHome).toBeUndefined();

    const repoResolved = resolveProjectFingerprint({ workspaceRoot: repoRoot });
    expect(repoResolved).toBe(path.basename(path.resolve(repoRoot)));
  });

  it("pushes bounded Core Profiles (global_user + matching project) into orchestrate() and caps at 15 entries", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-profiles-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });
    const registry = await createSkillRegistry({ repoRoot });

    for (let i = 1; i <= 18; i++) {
      memory.upsertProfile?.({
        scope: "global_user",
        scopeKey: "default",
        entryKey: `habit-${i}`,
        content: `Durable user rule #${i}`,
      });
    }
    memory.upsertProfile?.({
      scope: "project",
      scopeKey: "KILO-KIT",
      entryKey: "zero-infra-sqlite",
      content: "Keep Kilo-Kit MCP zero-external-infra using Node 22 node:sqlite + FTS5.",
    });
    memory.upsertProfile?.({
      scope: "project",
      scopeKey: "other-project",
      entryKey: "unrelated-rule",
      content: "Only applies to other-project.",
    });

    const activeForKilo = memory.getActiveProfiles?.("KILO-KIT") ?? [];
    const globalActive = activeForKilo.filter((p) => p.scope === "global_user");
    const projectActive = activeForKilo.filter((p) => p.scope === "project");
    expect(globalActive.length).toBe(MAX_PROFILE_ENTRIES_PER_SCOPE);
    expect(projectActive.map((p) => p.entryKey)).toEqual(["zero-infra-sqlite"]);

    const orchestrator = createOrchestrator({ registry, memory });
    const res = orchestrator.orchestrate({
      message: "Kiểm tra trạng thái hệ thống",
      context: { projectFingerprint: "KILO-KIT" },
    });
    expect(res.coreProfile?.some((p) => p.entryKey === "zero-infra-sqlite")).toBe(true);
    expect(res.coreProfile?.some((p) => p.entryKey === "unrelated-rule")).toBe(false);
  });

  it("auto-archives reflections after 2 harmful feedbacks and supports bi-temporal SUPERSEDES invalidation", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-feedback-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    const noisy = memory.recordReflection({
      taskMode: "architecture",
      taskSummary: "Old Feature-Folder NestJS layout for StrideHub",
      correctApproach: "Move all NestJS files into feature folders",
      wrongPathsEncountered: ["Mixed controller folders"],
      lessonsLearned: "Use NestJS Feature-Folder architecture for StrideHub backend.",
      projectFingerprint: "stridehub-app",
    });

    const replacement = memory.recordReflection({
      taskMode: "architecture",
      taskSummary: "Layered CNWeb NestJS layout for StrideHub",
      correctApproach: "Use classic layered controllers/services/models folders matching CNWeb course",
      wrongPathsEncountered: ["Feature-Folder confused student workflow"],
      lessonsLearned: "Use classic layered controllers/services/models architecture for StrideHub NestJS backend.",
      projectFingerprint: "stridehub-app",
      supersedesReflectionId: noisy.id,
    });

    // Superseded reflection must no longer be retrieved by FTS5!
    const suggestions = memory.suggest({
      taskMode: "architecture",
      workflowSkillIds: [],
      message: "Refactor StrideHub NestJS backend folder architecture",
      projectFingerprint: "stridehub-app",
    });
    expect(suggestions.some((s) => s.value.reflectionId === noisy.id)).toBe(false);
    expect(suggestions.some((s) => s.value.reflectionId === replacement.id)).toBe(true);

    // Graph edge SUPERSEDES must exist
    const report = memory.report();
    expect(report.edges?.some((e) => e.relation === "SUPERSEDES" && e.sourceId === replacement.id && e.targetId === noisy.id)).toBe(true);

    // Now test 2x harmful auto-archiving on a separate reflection
    const bad = memory.recordReflection({
      taskMode: "bug",
      taskSummary: "Temporary Playwright timeout workaround",
      correctApproach: "Sleep 10 seconds before clicking button",
      wrongPathsEncountered: ["Flaky test"],
      lessonsLearned: "Hardcode sleep 10000ms in Playwright tests.",
    });
    memory.recordFeedback?.({ memoryId: bad.id, verdict: "harmful" });
    memory.recordFeedback?.({ memoryId: bad.id, verdict: "harmful" });
    const afterHarm = memory.suggest({
      taskMode: "bug",
      workflowSkillIds: [],
      message: "Playwright timeout button click flaky test",
    });
    expect(afterHarm.some((s) => s.value.reflectionId === bad.id)).toBe(false);
  });

  it("runs 4-phase Auto-Dream consolidation (dryRun preview & applied mode) and rebuilds clean active-only FTS5", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kilo-dream-"));
    const memory = await createSqliteOrchestrationMemory({ filePath: path.join(dir, "orchestrator.sqlite") });

    // One-off noise reflections
    memory.recordReflection({
      taskMode: "general",
      taskSummary: "Chẩn đoán sạc pin laptop Dell Latitude E7470 trên Fedora",
      correctApproach: "Kiểm tra ACPI và adapter",
      wrongPathsEncountered: [],
      lessonsLearned: "Kiểm tra sysfs power_supply khi sạc pin E7470.",
    });

    // Near-duplicate reflections (newer supersedes older)
    memory.recordReflection({
      taskMode: "backend-api",
      taskSummary: "Enable SQLite WAL mode and composite index for concurrent MCP queries",
      correctApproach: "Set PRAGMA journal_mode=WAL and create composite index on task_mode created_at",
      wrongPathsEncountered: ["Lock contention under default rollback journal"],
      lessonsLearned: "Always enable SQLite WAL mode with composite index for concurrent MCP access.",
    });
    memory.recordReflection({
      taskMode: "backend-api",
      taskSummary: "Enable SQLite WAL mode with composite index for concurrent MCP queries v2",
      correctApproach: "Set PRAGMA journal_mode=WAL synchronous=NORMAL and composite index on task_mode created_at",
      wrongPathsEncountered: ["Lock contention under default rollback journal"],
      lessonsLearned: "Always enable SQLite WAL mode and synchronous NORMAL with composite index for concurrent MCP access.",
    });

    const dry = memory.runDream?.({ dryRun: true, archiveNoise: true });
    expect(dry?.plan.archiveCandidates.length).toBeGreaterThanOrEqual(1);
    expect(dry?.plan.supersedePairs.length).toBeGreaterThanOrEqual(1);
    expect(dry?.applied.archived).toBe(0);

    const applied = memory.runDream?.({ dryRun: false, archiveNoise: true });
    expect(applied?.applied.archived).toBeGreaterThanOrEqual(1);
    expect(applied?.applied.superseded).toBeGreaterThanOrEqual(1);
    expect(applied?.applied.ftsReindexed).toBe(1);

    const report = memory.report();
    expect(report.healthMetrics?.activeReflections).toBe(1);
    expect(report.healthMetrics?.archivedOrSupersededReflections).toBe(2);
    expect(report.healthMetrics?.lastDreamAt).toBeDefined();
  });
});
