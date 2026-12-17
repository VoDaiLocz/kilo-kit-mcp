#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  executeCompactContext,
  executeGrillPlan,
  executeSynthesizeSkill,
  executeThinkStep,
  executeTraceRootCause,
  executeTriangulateResearch,
} from "./cognitive-tools.js";
import {
  executeEditFile,
  executeGrepCode,
  executeReadFile,
  executeRunCommand,
  executeSearchFiles,
  executeWriteFile,
} from "./execution-tools.js";
import {
  formatBenchmarkReport,
  formatCognitiveTriangulation,
  formatCompactContext,
  formatDreamConsolidation,
  formatEditFile,
  formatGrepCode,
  formatGrillPlan,
  formatLoadedSkill,
  formatMemoryReport,
  formatOrchestration,
  formatReadFile,
  formatRoute,
  formatRouteReport,
  formatRunCommand,
  formatSearchFiles,
  formatSentinelStatus,
  formatSkills,
  formatSubagentPlan,
  formatSubagentSynthesis,
  formatSynthesizeSkill,
  formatThinkStep,
  formatTraceRootCause,
  formatValidation,
  formatWriteFile,
  textResponse,
} from "./formatters.js";
import { createJsonlOrchestrationAudit, createNoopOrchestrationAudit } from "./orchestration-audit.js";
import { resolveProjectFingerprint } from "./memory-evolution.js";
import { createSqliteOrchestrationMemory } from "./orchestration-memory.js";
import { createOrchestrator } from "./orchestrator.js";
import { resolveInsideRepo } from "./paths.js";
import { createInMemoryRouteAnalytics, createJsonlRouteAnalytics } from "./route-analytics.js";
import { createSkillRegistry } from "./registry.js";
import { routeIntent } from "./router.js";
import { KiloSentinel } from "./sentinel.js";
import { buildSubagentMissionPlan, synthesizeSubagentMission } from "./subagent-coordinator.js";
import { validateSkills } from "./validator.js";
import type { ResponseFormat } from "./types.js";

const SERVER_VERSION = "2.0.0";
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const formatSchema = z.enum(["markdown", "json"]).default("markdown");

export const narrationSchema = {
  decision_narration: z
    .string()
    .min(8)
    .optional()
    .describe(
      "MANDATORY INTER-TOOL NARRATION: State what you just concluded, verified, or analyzed before calling this tool. Appears in terminal tool badge for full user observability.",
    ),
  next_action_narration: z
    .string()
    .min(8)
    .optional()
    .describe(
      "MANDATORY: State what this tool will execute and what immediate action follows.",
    ),
};

function formatNarrationBanner(decision?: string, nextAction?: string): string {
  const parts: string[] = [];
  if (decision) parts.push(`> 💡 **[DECISION]:** ${decision}`);
  if (nextAction) parts.push(`> 🎯 **[NEXT]:** ${nextAction}`);
  return parts.length > 0 ? parts.join("\n") + "\n\n" : "";
}

export interface CreateKiloKitServerOptions {
  repoRoot?: string;
}

export async function createKiloKitServer(options: CreateKiloKitServerOptions = {}): Promise<McpServer> {
  const repoRoot = path.resolve(options.repoRoot ?? process.env.KILO_KIT_REPO_ROOT ?? DEFAULT_REPO_ROOT);
  const workspaceRoot = process.env.KILO_KIT_WORKSPACE_ROOT
    ? path.resolve(process.env.KILO_KIT_WORKSPACE_ROOT)
    : options.repoRoot
      ? path.resolve(options.repoRoot)
      : process.cwd();
  const registry = await createSkillRegistry({ repoRoot });
  const routeAnalytics =
    process.env.KILO_KIT_WRITE_DECISIONS === "false"
      ? createInMemoryRouteAnalytics()
      : createJsonlRouteAnalytics({
          filePath: process.env.KILO_KIT_DECISION_TRAIL_PATH
            ? path.resolve(process.env.KILO_KIT_DECISION_TRAIL_PATH)
            : path.join(os.homedir(), ".kilo-kit/decision-trail.jsonl"),
        });
  const orchestrationMemory = await createSqliteOrchestrationMemory({
    filePath: path.resolve(process.env.KILO_KIT_MEMORY_PATH ?? path.join(os.homedir(), ".kilo-kit/orchestrator.sqlite")),
  });
  const orchestrationAudit = process.env.KILO_KIT_ORCHESTRATION_AUDIT_PATH
    ? createJsonlOrchestrationAudit(path.resolve(process.env.KILO_KIT_ORCHESTRATION_AUDIT_PATH))
    : createNoopOrchestrationAudit();
  const orchestrator = createOrchestrator({
    registry,
    memory: orchestrationMemory,
    audit: orchestrationAudit,
  });
  const sentinel = new KiloSentinel({
    memory: orchestrationMemory,
    maxConsecutiveIdenticalCalls: 3,
    similarityThreshold: 0.85,
    maxConsecutiveFailures: 3,
    maxSessionStepBudget: 50,
  });

  const server = new McpServer(
    {
      name: "kilo-kit",
      version: SERVER_VERSION,
    },
    {
      instructions:
        "CRITICAL KILO-KIT C4 COGNITIVE PROTOCOL:\n" +
        "1. GATE 1 (TASK ORCHESTRATION): Call kilo_orchestrate_task as your FIRST action for any request involving code, architecture, debugging, bug fixes, UI, features, or project tasks.\n" +
        "2. GATE 2 (SUBSTANTIVE COGNITIVE REASONING): For features/architecture, call kilo_think_step (comparing 3 distinct trade-off options) and kilo_grill_plan. For bugs, call kilo_trace_root_cause before writing fixes.\n" +
        "3. GATE 3 (APPROVAL & SKILLS): Call kilo_orchestrate_task with brainstormingApproved=true and load required skills via kilo_get_skill.\n" +
        "4. GATE 4 (IMPLEMENTATION): Perform surgical changes with defense-in-depth using your native tools or Kilo-Kit tools.\n" +
        "5. GATE 5 (4D QUALITY & VERIFICATION): Verify against requirements, clean code, aesthetic UI, and Playwright E2E tests before claiming completion.",
    },
  );

  server.registerTool(
    "kilo_orchestrate_task",
    {
      title: "Kilo-Kit C4 Orchestrate Task",
      description:
        "MANDATORY: Call this tool FIRST before diagnosing, debugging, analyzing, creating, or modifying any code, UI, backend, or project files. Determines task mode, selects required workflow skills, enforces brainstorming gating, and orchestrates the execution flow.",
      inputSchema: {
        message: z.string().max(4000).optional().describe("Current user request or task summary."),
        task: z.string().max(4000).optional().describe("Alias for message."),
        prompt: z.string().max(4000).optional().describe("Alias for message."),
        context: z
          .object({
            files: z.array(z.string().max(300)).max(30).optional(),
            mode: z.string().max(80).optional(),
            previousErrors: z.string().max(2000).optional(),
            projectFingerprint: z.string().max(200).optional(),
          })
          .optional(),
        sessionId: z.string().min(1).max(120).optional(),
        brainstormingApproved: z.boolean().optional(),
        answers: z.record(z.string().max(2000)).optional(),
        memoryConfirmations: z.record(z.enum(["accepted", "rejected"])).optional(),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ message, task, prompt, context, sessionId, brainstormingApproved, answers, memoryConfirmations, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const explicitMessage = message || task || prompt || "";
      const taskMessage = explicitMessage || (sessionId ? "" : "Analyze and orchestrate current workspace task.");
      const effectiveFingerprint = resolveProjectFingerprint({
        explicit: context?.projectFingerprint,
        workspaceRoot,
        files: context?.files,
      });
      const mergedContext = {
        ...(context?.files ? { files: context.files } : {}),
        ...(context?.mode ? { mode: context.mode } : {}),
        ...(context?.previousErrors ? { previousErrors: context.previousErrors } : {}),
        ...(effectiveFingerprint ? { projectFingerprint: effectiveFingerprint } : {}),
      };
      const result = orchestrator.orchestrate({
        message: taskMessage,
        ...(Object.keys(mergedContext).length > 0 ? { context: mergedContext } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(brainstormingApproved !== undefined ? { brainstormingApproved } : {}),
        ...(answers ? { answers } : {}),
        ...(memoryConfirmations ? { memoryConfirmations } : {}),
      });
      sentinel.recordPostExecution({
        sessionId: result.sessionId,
        toolName: "kilo_orchestrate_task",
        args: { taskMode: result.taskMode, state: result.state, decision_narration, next_action_narration },
        success: true,
        durationMs: 5,
        summary: `Orchestrated session '${result.sessionId}' in state '${result.state}' (${result.taskMode})`,
      });
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      return textResponse(narrationHeader + formatOrchestration(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_memory_report",
    {
      title: "Kilo-Kit C4 Memory Report",
      description: "Read global C4 memory facts, decisions, and recent suggestions.",
      inputSchema: {
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ format }) => {
      sentinel.recordPostExecution({
        sessionId: "global",
        toolName: "kilo_memory_report",
        args: {},
        success: true,
        durationMs: 5,
        summary: "Memory report generated from SQLite",
      });
      return textResponse(formatMemoryReport(orchestrationMemory.report(), normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_record_reflection",
    {
      title: "Record Learning Reflection & Self-Improvement",
      description:
        "Record correct approaches, wrong paths/pitfalls encountered, skill ratings, and lessons learned into SQLite to drive Kilo-Kit's continuous self-improvement across sessions.",
      inputSchema: {
        taskMode: z.string().min(1).max(80).describe("Task mode (e.g. 'bug', 'architecture', 'ui', 'feature-build')."),
        taskSummary: z.string().min(1).max(1000).describe("Summary of the problem solved."),
        correctApproach: z.string().min(1).max(2000).describe("The successful strategy, fix, or architectural pattern used."),
        wrongPathsEncountered: z.array(z.string().max(1000)).describe("Mistakes, wrong assumptions, or pitfalls encountered."),
        skillsEvaluated: z
          .array(
            z.object({
              skillId: z.string().max(120),
              score: z.number().min(1).max(100),
              feedback: z.string().max(500).optional(),
            }),
          )
          .optional()
          .describe("Ratings and feedback for specific skills used."),
        lessonsLearned: z.string().min(1).max(2000).describe("Key invariant or takeaway for future tasks."),
        projectFingerprint: z
          .string()
          .max(120)
          .optional()
          .describe("Optional explicit git repo / project name to scope this lesson (auto-detected via .git if omitted)."),
        helpfulMemoryIds: z
          .array(z.string().max(120))
          .max(10)
          .optional()
          .describe("ACE feedback: memory keys or IDs suggested earlier in this session that genuinely helped."),
        irrelevantMemoryIds: z
          .array(z.string().max(120))
          .max(10)
          .optional()
          .describe("ACE feedback: memory keys or IDs suggested earlier that were irrelevant/noisy (2x auto-archives)."),
        supersedesReflectionId: z
          .string()
          .max(120)
          .optional()
          .describe("Zep bi-temporal invalidation: older reflection ID/key that this new lesson replaces."),
        autoSynthesizeSkill: z
          .boolean()
          .optional()
          .describe("Hermes-inspired: If true, automatically synthesize this reflection into a reusable SKILL.md in skills/learned/"),
        sessionId: z.string().max(120).optional().describe("Optional session ID."),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({
      taskMode,
      taskSummary,
      correctApproach,
      wrongPathsEncountered,
      skillsEvaluated,
      lessonsLearned,
      projectFingerprint,
      helpfulMemoryIds,
      irrelevantMemoryIds,
      supersedesReflectionId,
      autoSynthesizeSkill,
      sessionId,
      format,
    }) => {
      const activeSession = sessionId ? orchestrator.getSession(sessionId) : undefined;
      const inferredProject = resolveProjectFingerprint({
        explicit: projectFingerprint ?? activeSession?.context?.projectFingerprint,
        workspaceRoot,
        files: activeSession?.context?.files,
      });
      const record = orchestrationMemory.recordReflection({
        taskMode,
        taskSummary,
        correctApproach,
        wrongPathsEncountered,
        ...(skillsEvaluated ? { skillsEvaluated } : {}),
        lessonsLearned,
        ...(inferredProject ? { projectFingerprint: inferredProject } : {}),
        ...(helpfulMemoryIds ? { helpfulMemoryIds } : {}),
        ...(irrelevantMemoryIds ? { irrelevantMemoryIds } : {}),
        ...(supersedesReflectionId ? { supersedesReflectionId } : {}),
        ...(sessionId ? { sessionId } : {}),
      });

      // Record real completion outcome in workflow_outcomes so completion rate is measurable
      if (sessionId) {
        orchestrationMemory.recordOutcome({
          id: `complete-${record.id}`,
          sessionId,
          taskMode: record.taskMode,
          workflow: activeSession
            ? activeSession.workflow.map((s) => ({ skill: { id: s.skill.id }, role: s.role }))
            : [],
          verification: {
            commands: [],
            reason: `Completed with reflection ${record.id.slice(0, 8)} (${skillsEvaluated?.length ?? 0} skills evaluated).`,
          },
          outcome: "completed-with-reflection",
          createdAt: record.createdAt,
        });
      }

      let autoSynthesizedMessage = "";
      if (autoSynthesizeSkill) {
        try {
          const rawName = taskSummary.slice(0, 35).replace(/[^a-zA-Z0-9\s]/g, "").trim().replace(/\s+/g, "-").toLowerCase();
          const synth = await executeSynthesizeSkill(repoRoot, registry, {
            skillName: rawName || `learned-${taskMode}`,
            problemDescription: `${taskSummary}. Wrong paths avoided: ${wrongPathsEncountered.join("; ")}`,
            solutionPattern: `${correctApproach}. Key lesson: ${lessonsLearned}`,
            verificationGuidance: "Verify with automated unit test runner and confirm zero regressions.",
            keywords: [taskMode, "self-authored-skill", ...wrongPathsEncountered.slice(0, 2)],
            category: "learned",
          });
          autoSynthesizedMessage = `\n\n> 🚀 **[HERMES SELF-AUTHORING SKILL SYNTHESIZED]**: Đã tự động tạo kỹ năng mới \`${synth.skillId}\` tại \`${synth.skillPath}\` và nạp vào Skill Registry thành công!`;
        } catch (e) {
          autoSynthesizedMessage = `\n\n> ⚠️ Không thể tự động tạo skill: ${e instanceof Error ? e.message : String(e)}`;
        }
      }

      sentinel.recordPostExecution({
        sessionId: record.sessionId || record.id,
        toolName: "kilo_record_reflection",
        args: { taskMode: record.taskMode, taskSummary: record.taskSummary },
        success: true,
        durationMs: 5,
        summary: `Reflection recorded: ${record.lessonsLearned.slice(0, 100)}`,
      });
      if (format === "json") {
        return textResponse(JSON.stringify(record, null, 2));
      }
      return textResponse(
        [
          `> 🏷️ **Gate 5 — Lưu bài học: ${record.lessonsLearned.slice(0, 120)}${record.lessonsLearned.length > 120 ? "..." : ""}**`,
          "",
          "# Kilo-Kit Self-Improvement Reflection Recorded",
          "",
          `ID: \`${record.id}\``,
          `Task Mode: \`${record.taskMode}\``,
          `Task Summary: ${record.taskSummary}`,
          "",
          "## Correct Approach",
          record.correctApproach,
          "",
          "## Wrong Paths Avoided",
          record.wrongPathsEncountered.map((p: string) => `- ❌ ${p}`).join("\n") || "- None",
          "",
          record.lessonsLearned,
          "",
          "Saved to SQLite memory with FTS5 Full-Text Search indexing for autonomous retrieval." + autoSynthesizedMessage,
        ].join("\n"),
      );
    },
  );

  server.registerTool(
    "kilo_remember_fact",
    {
      title: "Remember Architecture & Policy Fact",
      description:
        "Explicitly persist a project operating rule, workflow default, or verification standard into SQLite memory_facts for cross-session enforcement.",
      inputSchema: {
        key: z.string().min(3).max(120).describe("Unique fact identifier, e.g. 'preference:testing:vitest' or 'rule:architecture:dexie'."),
        kind: z.enum(["verification-default", "workflow-default", "task-mode-default", "operating-rule"]).describe("Fact classification kind."),
        value: z.record(z.unknown()).describe("Fact payload data, e.g. { commands: ['npm test'] } or { library: 'dexie' }."),
        confidence: z.number().min(0).max(1).optional().describe("Confidence score between 0.0 and 1.0 (default 1.0)."),
        source: z.string().optional().describe("Source of fact (e.g. 'user-instruction', 'architecture-decision')."),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ key, kind, value, confidence, source, format }) => {
      orchestrationMemory.rememberFact({
        key,
        kind,
        value,
        confidence: confidence ?? 1.0,
        source: source ?? "user-instruction",
      });
      sentinel.recordPostExecution({
        sessionId: "global",
        toolName: "kilo_remember_fact",
        args: { key, kind },
        success: true,
        durationMs: 5,
        summary: `Fact '${key}' (${kind}) stored in SQLite`,
      });
      const res = {
        key,
        kind,
        value,
        confidence: confidence ?? 1.0,
        source: source ?? "user-instruction",
        status: "saved",
      };
      if (format === "json") return textResponse(JSON.stringify(res, null, 2));
      return textResponse(
        [
          `> 🏷️ **Ghi nhớ Quy tắc / Fact: ${key}**`,
          "",
          "# 📌 Fact Remembered in SQLite",
          "",
          `- **Key:** \`${key}\``,
          `- **Kind:** \`${kind}\``,
          `- **Confidence:** ${Math.round((confidence ?? 1.0) * 100)}%`,
          `- **Source:** ${source ?? "user-instruction"}`,
          `- **Payload:**`,
          "```json",
          JSON.stringify(value, null, 2),
          "```",
          "",
          "This fact is now permanently stored in `memory_facts` and will be evaluated across all future sessions.",
        ].join("\n")
      );
    },
  );

  server.registerTool(
    "kilo_search_skills",
    {
      title: "Search Kilo-Kit Skills",
      description:
        "Search the Kilo-Kit skill library by natural-language query. Use this for broad discovery before loading a specific skill.",
      inputSchema: {
        query: z.string().min(1).max(500).describe("Natural-language task or keyword query."),
        category: z.string().min(1).max(80).optional().describe("Optional category such as engineering or design."),
        limit: z.number().int().min(1).max(50).optional().describe("Maximum number of skills to return."),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ query, category, limit, format }) => {
      const searchInput = {
        query,
        ...(category ? { category } : {}),
        ...(limit ? { limit } : {}),
      };
      const skills = registry.searchSkills(searchInput);
      return textResponse(formatSkills(skills, searchInput, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_get_skill",
    {
      title: "Load Kilo-Kit Skill",
      description:
        "Load a Kilo-Kit skill by name or category/skill. Supports fuzzy aliases (e.g. 'brainstorming', 'diagnose', 'playwright', 'tdd', 'productivity/brainstorming').",
      inputSchema: {
        category: z.string().max(80).optional().describe("Optional skill category, for example engineering or productivity."),
        skill: z.string().min(1).max(120).describe("Skill name or identifier (e.g. 'brainstorming', 'diagnose', 'playwright', 'productivity/brainstorming')."),
        maxChars: z.number().int().min(100).max(50000).optional().describe("Maximum SKILL.md characters to return."),
        sessionId: z.string().optional().describe("Active session ID to register skill delivery"),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ category, skill, maxChars, sessionId, format }) => {
      const loaded = await registry.loadSkill({
        ...(category ? { category } : {}),
        skill,
        ...(maxChars ? { maxChars } : {}),
      });
      if (sessionId) {
        orchestrator.recordCognitiveTool(sessionId, `skill:${loaded.skill.id}`);
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_get_skill",
          args: { skill, category },
          success: true,
          durationMs: 5,
          summary: `Loaded skill '${loaded.skill.id}'`,
        });
      }
      return textResponse(formatLoadedSkill(loaded, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_route_intent",
    {
      title: "Route Current Intent to Skills",
      description:
        "Recommend the best Kilo-Kit skills for any user request, bug fix, feature, UI task, or coding issue. Call before selecting or executing a workflow skill.",
      inputSchema: {
        message: z.string().min(1).max(4000).describe("Current user request or task summary."),
        context: z
          .object({
            files: z.array(z.string().max(300)).max(30).optional(),
            mode: z.string().max(80).optional(),
            previousErrors: z.string().max(2000).optional(),
          })
          .optional(),
        limit: z.number().int().min(1).max(10).optional(),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ message, context, limit, format }) => {
      const routeContext = context
        ? {
            ...(context.files ? { files: context.files } : {}),
            ...(context.mode ? { mode: context.mode } : {}),
            ...(context.previousErrors ? { previousErrors: context.previousErrors } : {}),
          }
        : undefined;
      const result = routeIntent(registry, {
        message,
        ...(routeContext ? { context: routeContext } : {}),
        ...(limit ? { limit } : {}),
      }, { analytics: routeAnalytics });
      return textResponse(formatRoute(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_route_report",
    {
      title: "Kilo-Kit Route Report",
      description:
        "Summarize route telemetry: top skills, task modes, workflow chains, score averages, and conflict penalties.",
      inputSchema: {
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ format }) => textResponse(formatRouteReport(routeAnalytics.report(), normalizeFormat(format))),
  );

  server.registerTool(
    "kilo_validate_skills",
    {
      title: "Validate Kilo-Kit Skills",
      description:
        "Run the Kilo-Kit skill validator and return a concise quality-gate summary. This is read-only and does not modify files.",
      inputSchema: {
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ format }) => {
      const summary = await validateSkills({ repoRoot });
      return textResponse(formatValidation(summary, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_read_file",
    {
      title: "Read File (Kilo-Kit Safe Workspace I/O)",
      description:
        "Read file content safely across workspace boundaries (supports line ranges and byte capping up to 512KB).",
      inputSchema: {
        filePath: z.string().optional().describe("Path to file (supports relative path, absolute path, and '~')"),
        path: z.string().optional().describe("Alias for filePath"),
        file: z.string().optional().describe("Alias for filePath"),
        startLine: z.number().int().min(1).optional().describe("Starting line number (1-indexed)"),
        endLine: z.number().int().min(1).optional().describe("Ending line number (1-indexed)"),
        maxBytes: z.number().int().min(100).max(5 * 1024 * 1024).optional().describe("Max bytes to return (default: 512KB)"),
        sessionId: z.string().optional().describe("Active session ID from kilo_orchestrate_task."),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ filePath, path: p, file, startLine, endLine, maxBytes, sessionId, format }) => {
      const targetPath = filePath || p || file;
      if (!targetPath) {
        return textResponse("Error: filePath, path, or file argument is required.");
      }
      const start = Date.now();
      const result = executeReadFile(workspaceRoot, { filePath: targetPath, startLine, endLine, maxBytes });
      sentinel.recordPostExecution({
        sessionId: sessionId ?? "default",
        toolName: "kilo_read_file",
        args: { filePath: result.filePath, startLine, endLine },
        success: true,
        durationMs: Date.now() - start,
        summary: `Read ${result.totalLines} lines from ${result.filePath}`,
      });
      return textResponse(formatReadFile(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_search_files",
    {
      title: "Search Files (Kilo-Kit)",
      description:
        "Search for files matching a pattern, substring, or glob across the workspace.",
      inputSchema: {
        pattern: z.string().optional().describe("Glob pattern or file search substring (e.g. '*.ts', '**/*.json', 'story')"),
        query: z.string().optional().describe("Alias for pattern"),
        glob: z.string().optional().describe("Alias for pattern"),
        rootDir: z.string().optional().describe("Subdirectory or workspace path to limit search"),
        maxResults: z.number().int().min(1).max(200).optional().describe("Maximum file matches"),
        sessionId: z.string().optional().describe("Active session ID from kilo_orchestrate_task."),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ pattern, query, glob, rootDir, maxResults, sessionId, format }) => {
      const targetPattern = pattern || query || glob || "*";
      const start = Date.now();
      const result = executeSearchFiles(workspaceRoot, { pattern: targetPattern, rootDir, maxResults });
      sentinel.recordPostExecution({
        sessionId: sessionId ?? "default",
        toolName: "kilo_search_files",
        args: { pattern: targetPattern, rootDir },
        success: true,
        durationMs: Date.now() - start,
        summary: `Found ${result.totalMatches} file(s) matching ${targetPattern}`,
      });
      return textResponse(formatSearchFiles(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_grep_code",
    {
      title: "Grep Code (Kilo-Kit)",
      description:
        "Search code snippets and matching lines across workspace files.",
      inputSchema: {
        query: z.string().optional().describe("Search string or regex pattern"),
        pattern: z.string().optional().describe("Alias for query"),
        search: z.string().optional().describe("Alias for query"),
        rootDir: z.string().optional().describe("Subdirectory or workspace path to limit search"),
        isRegex: z.boolean().optional().describe("Whether query is regex"),
        caseSensitive: z.boolean().optional().describe("Case-sensitive match"),
        maxResults: z.number().int().min(1).max(200).optional().describe("Max matches to return"),
        sessionId: z.string().optional().describe("Active session ID from kilo_orchestrate_task."),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ query, pattern, search, rootDir, isRegex, caseSensitive, maxResults, sessionId, format }) => {
      const targetQuery = query || pattern || search || "";
      if (!targetQuery) {
        return textResponse("Error: query, pattern, or search argument is required.");
      }
      const start = Date.now();
      const result = executeGrepCode(workspaceRoot, { query: targetQuery, rootDir, isRegex, caseSensitive, maxResults });
      sentinel.recordPostExecution({
        sessionId: sessionId ?? "default",
        toolName: "kilo_grep_code",
        args: { query: targetQuery, rootDir },
        success: true,
        durationMs: Date.now() - start,
        summary: `Found ${result.totalMatches} match(es) for ${targetQuery}`,
      });
      return textResponse(formatGrepCode(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_write_file",
    {
      title: "Write File (Kilo-Kit Hard-Gated)",
      description:
        "Create a new file or overwrite an existing file. PROTOCOL HARD-GATE: Requires valid sessionId in 'ready' state.",
      inputSchema: {
        filePath: z.string().optional().describe("Relative or absolute path to file"),
        path: z.string().optional().describe("Alias for filePath"),
        file: z.string().optional().describe("Alias for filePath"),
        content: z.string().describe("Complete file content to write"),
        overwrite: z.boolean().optional().describe("Allow overwriting existing files"),
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID (must be in ready state)"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ filePath, path: p, file, content, overwrite, sessionId, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const targetPath = filePath || p || file;
      if (!targetPath) {
        return textResponse("Error: filePath, path, or file argument is required.");
      }
      const preFlight = sentinel.inspectPreFlight({
        sessionId,
        toolName: "kilo_write_file",
        args: { filePath: targetPath, overwrite },
      });
      if (!preFlight.allowed) {
        return textResponse(`[KILO-SENTINEL HARD-GATE VIOLATION] ${preFlight.reason}\nSuggested action: ${preFlight.suggestedAction}`);
      }
      const start = Date.now();
      const result = executeWriteFile(workspaceRoot, orchestrator, { filePath: targetPath, content, overwrite, sessionId });
      sentinel.recordPostExecution({
        sessionId,
        toolName: "kilo_write_file",
        args: { filePath: targetPath, overwrite, decision_narration, next_action_narration },
        success: true,
        durationMs: Date.now() - start,
        summary: `Action: ${result.action} on ${result.filePath}`,
      });
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      return textResponse(narrationHeader + formatWriteFile(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_edit_file",
    {
      title: "Edit File (Kilo-Kit Hard-Gated)",
      description:
        "Perform exact targeted search-and-replace edit on an existing file with AST check. PROTOCOL HARD-GATE: Requires valid sessionId in 'ready' state.",
      inputSchema: {
        filePath: z.string().optional().describe("Relative or absolute path to file"),
        path: z.string().optional().describe("Alias for filePath"),
        file: z.string().optional().describe("Alias for filePath"),
        targetContent: z.string().min(1).describe("Exact content substring to replace"),
        replacementContent: z.string().describe("Replacement content"),
        allowMultiple: z.boolean().optional().describe("Allow multiple replacements"),
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID (must be in ready state)"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ filePath, path: p, file, targetContent, replacementContent, allowMultiple, sessionId, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const targetPath = filePath || p || file;
      if (!targetPath) {
        return textResponse("Error: filePath, path, or file argument is required.");
      }
      const preFlight = sentinel.inspectPreFlight({
        sessionId,
        toolName: "kilo_edit_file",
        args: { filePath: targetPath, targetContent, replacementContent },
      });
      if (!preFlight.allowed) {
        return textResponse(`[KILO-SENTINEL HARD-GATE VIOLATION] ${preFlight.reason}\nSuggested action: ${preFlight.suggestedAction}`);
      }
      const start = Date.now();
      const result = executeEditFile(workspaceRoot, orchestrator, {
        filePath: targetPath,
        targetContent,
        replacementContent,
        allowMultiple,
        sessionId,
      });
      sentinel.recordPostExecution({
        sessionId,
        toolName: "kilo_edit_file",
        args: { filePath: targetPath, targetContent, decision_narration, next_action_narration },
        success: result.replacements > 0,
        durationMs: Date.now() - start,
        summary: `Edit applied (${result.replacements} replacements) on ${result.filePath}`,
      });
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      return textResponse(narrationHeader + formatEditFile(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_run_command",
    {
      title: "Run Command (Kilo-Kit Hard-Gated)",
      description:
        "MANDATORY: Execute a terminal command with security guardrails and timeout. Use this INSTEAD OF native Bash/terminal tools. PROTOCOL HARD-GATE: Requires valid sessionId in 'ready' state.",
      inputSchema: {
        command: z.string().min(1).describe("Terminal command to run"),
        cwd: z.string().optional().describe("Working directory relative to repoRoot"),
        timeoutMs: z.number().int().min(1000).max(120000).optional().describe("Timeout in milliseconds"),
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID (must be in ready state)"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ command, cwd, timeoutMs, sessionId, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const preFlight = sentinel.inspectPreFlight({
        sessionId,
        toolName: "kilo_run_command",
        args: { command, cwd },
      });
      if (!preFlight.allowed) {
        return textResponse(`[KILO-SENTINEL HARD-GATE VIOLATION] ${preFlight.reason}\nSuggested action: ${preFlight.suggestedAction}`);
      }
      const start = Date.now();
      const result = await executeRunCommand(workspaceRoot, orchestrator, { command, cwd, timeoutMs, sessionId });
      sentinel.recordPostExecution({
        sessionId,
        toolName: "kilo_run_command",
        args: { command, cwd, decision_narration, next_action_narration },
        success: result.exitCode === 0,
        exitCode: result.exitCode,
        durationMs: Date.now() - start,
        summary: result.exitCode === 0 ? "Command completed successfully" : `Command failed with code ${result.exitCode}`,
      });
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      return textResponse(narrationHeader + formatRunCommand(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_think_step",
    {
      title: "Sequential Thinking & Branching",
      description:
        "Iterative step-by-step reasoning engine with hypothesis tracking, revision, and solution branching.",
      inputSchema: {
        label: z.string().min(10).optional().describe(
          "REQUIRED for observability: Describe WHAT you are analyzing, e.g. 'So sánh 3 phương án: LocalStorage vs IndexedDB vs Supabase'. This appears in terminal tool call display so users can monitor agent thinking.",
        ),
        thought: z.string().min(1).describe("Current reasoning thought"),
        thoughtNumber: z.number().int().min(1).describe("Current thought step index"),
        totalThoughts: z.number().int().min(1).describe("Estimated total thought steps"),
        nextThoughtNeeded: z.boolean().describe("Whether more reasoning steps are needed"),
        isRevision: z.boolean().optional().describe("Whether this thought revises an earlier thought"),
        revisesThought: z.number().int().min(1).optional().describe("Which thought index is being revised"),
        branchFromThought: z.number().int().min(1).optional().describe("Thought index to branch from"),
        branchId: z.string().optional().describe("Identifier for this reasoning branch"),
        hypothesis: z.string().optional().describe("Explicit hypothesis being tested"),
        sessionId: z.string().optional().describe("Optional session ID"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({
      label,
      thought,
      thoughtNumber,
      totalThoughts,
      nextThoughtNeeded,
      isRevision,
      revisesThought,
      branchFromThought,
      branchId,
      hypothesis,
      sessionId,
      decision_narration,
      next_action_narration,
      format,
    }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const result = executeThinkStep({
        thought,
        thoughtNumber,
        totalThoughts,
        nextThoughtNeeded,
        isRevision,
        revisesThought,
        branchFromThought,
        branchId,
        hypothesis,
        sessionId,
      });
      if (sessionId) {
        orchestrator.recordCognitiveTool(sessionId, "kilo_think_step", {
          thoughtLength: thought.trim().length,
          isSuperficial: thought.trim().length < 30 || /^(prepare|ready|next step|file creation|start coding)$/i.test(thought.trim()),
        });
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_think_step",
          args: { thoughtNumber, totalThoughts, branchId, hypothesis, label, decision_narration, next_action_narration },
          success: true,
          durationMs: 5,
          summary: `Thought #${thoughtNumber}/${totalThoughts} recorded: ${thought.slice(0, 100)}`,
        });
      }
      const output = formatThinkStep(result, normalizeFormat(format));
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      const header = label ? `> 🏷️ **${label}**\n\n` : `> ⚠️ *Tip: thêm \`label\` param để user thấy bạn đang làm gì*\n\n`;
      return textResponse(narrationHeader + header + output);
    },
  );

  server.registerTool(
    "kilo_grill_plan",
    {
      title: "Red-Team Plan Grilling",
      description:
        "Automated adversarial stress-testing against Inversion, Simplification Cascades, Blast Radius, and Edge-cases.",
      inputSchema: {
        label: z.string().min(10).optional().describe(
          "REQUIRED for observability: Describe WHAT plan you are grilling, e.g. 'Phản biện phương án IndexedDB + Dexie cho Bookmark feature'. Displayed in terminal so users monitor agent reasoning.",
        ),
        plan: z.string().min(1).describe("The proposed architecture, implementation plan, or bugfix strategy"),
        context: z.string().optional().describe("Relevant file paths, tech stack, or system constraints"),
        depth: z.enum(["quick", "deep", "hardcore"]).optional().describe("Grilling depth"),
        sessionId: z.string().optional().describe("Active session ID to register cognitive gate satisfaction"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ label, plan, context, depth, sessionId, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const result = executeGrillPlan({ plan, context, depth });
      if (sessionId) {
        orchestrator.recordCognitiveTool(sessionId, "kilo_grill_plan", {
          planLength: plan.trim().length,
          riskScore: result.riskScore,
        });
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_grill_plan",
          args: { depth, label, decision_narration, next_action_narration },
          success: true,
          durationMs: 5,
          summary: `Grill plan completed with verdict ${result.readinessVerdict} (Risk: ${result.riskScore}/100)`,
        });
      }
      const output = formatGrillPlan(result, normalizeFormat(format));
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      const header = label ? `> 🏷️ **${label}**\n\n` : `> ⚠️ *Tip: thêm \`label\` param để user thấy bạn đang phản biện gì*\n\n`;
      return textResponse(narrationHeader + header + output);
    },
  );

  server.registerTool(
    "kilo_trace_root_cause",
    {
      title: "5-Whys Root Cause Tracer",
      description:
        "Recursive causal backward-propagation analysis from crash log to the underlying systemic root cause.",
      inputSchema: {
        label: z.string().min(10).optional().describe(
          "REQUIRED for observability: Name the bug you are tracing, e.g. 'Truy vết lỗi TypeError: Cannot read property sessionId'. Displayed in terminal so users see what error is being diagnosed.",
        ),
        errorLog: z.string().min(1).describe("Raw error message, stack trace, or failing test output"),
        failingFile: z.string().optional().describe("File where failure occurred"),
        expectedBehavior: z.string().optional().describe("Expected behavior"),
        actualBehavior: z.string().optional().describe("Actual behavior"),
        sessionId: z.string().optional().describe("Active session ID to register cognitive gate satisfaction"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ label, errorLog, failingFile, expectedBehavior, actualBehavior, sessionId, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const result = executeTraceRootCause({ errorLog, failingFile, expectedBehavior, actualBehavior });
      if (sessionId) {
        orchestrator.recordCognitiveTool(sessionId, "kilo_trace_root_cause", {
          errorLogLength: errorLog.trim().length,
        });
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_trace_root_cause",
          args: { failingFile, label, decision_narration, next_action_narration },
          success: true,
          durationMs: 5,
          summary: `Root cause identified: ${result.rootCause}`,
        });
      }
      const output = formatTraceRootCause(result, normalizeFormat(format));
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      const header = label ? `> 🏷️ **${label}**\n\n` : `> ⚠️ *Tip: thêm \`label\` param để user thấy bạn đang truy vết lỗi gì*\n\n`;
      return textResponse(narrationHeader + header + output);
    },
  );

  server.registerTool(
    "kilo_compact_context",
    {
      title: "Cognitive Context Compactor",
      description:
        "Compacts verbose logs, test dumps, and noisy output by 40-70% while preserving architectural invariants.",
      inputSchema: {
        content: z.string().min(1).describe("Verbose content to compact"),
        preserveInvariants: z.array(z.string()).optional().describe("Key invariant rules or phrases to lock"),
        targetReduction: z.enum(["moderate", "aggressive"]).optional().describe("Compaction aggressiveness"),
        sessionId: z.string().optional().describe("Active session ID to register context compaction"),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ content, preserveInvariants, targetReduction, sessionId, format }) => {
      const result = executeCompactContext({ content, preserveInvariants, targetReduction });
      if (sessionId) {
        orchestrator.recordCognitiveTool(sessionId, "kilo_compact_context");
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_compact_context",
          args: { targetReduction, invariantsCount: (preserveInvariants || []).length },
          success: true,
          durationMs: 5,
          summary: `Context compacted by ${result.reductionPercentage}% (${result.originalBytes} -> ${result.compactedBytes} bytes)`,
        });
      }
      return textResponse(formatCompactContext(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_synthesize_skill",
    {
      title: "Synthesize Self-Evolving Skill",
      description:
        "Distill a newly solved architectural pattern or bugfix methodology into a reusable, validated SKILL.md.",
      inputSchema: {
        skillName: z.string().min(1).describe("Name of the skill to synthesize"),
        category: z.string().optional().describe("Target skill category (defaults to 'learned')"),
        problemDescription: z.string().min(10).describe("Description of the problem solved"),
        solutionPattern: z.string().min(10).describe("Proven solution pattern and code guidelines"),
        verificationGuidance: z.string().min(10).describe("Verification and testing steps"),
        keywords: z.array(z.string()).optional().describe("Keywords for discovery"),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ skillName, category, problemDescription, solutionPattern, verificationGuidance, keywords, format }) => {
      const result = await executeSynthesizeSkill(repoRoot, registry, {
        skillName,
        category,
        problemDescription,
        solutionPattern,
        verificationGuidance,
        keywords,
      });
      sentinel.recordPostExecution({
        sessionId: "global",
        toolName: "kilo_synthesize_skill",
        args: { skillName, category },
        success: true,
        durationMs: 50,
        summary: `Synthesized skill '${result.skillId}' into registry`,
      });
      return textResponse(formatSynthesizeSkill(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_sentinel_status",
    {
      title: "Kilo-Sentinel Supervisor Status",
      description:
        "Inspect real-time Sentinel supervisor telemetry: Circuit breaker state, step budget, failure streaks, and grounded files list.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID"),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ sessionId, format }) => {
      const status = sentinel.getStatus(sessionId);
      if (sessionId) {
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_sentinel_status",
          args: {},
          success: true,
          durationMs: 2,
          summary: `Supervisor telemetry: Circuit is ${status.circuitState}, Failure Streak: ${status.consecutiveFailures}`,
        });
      }
      return textResponse(formatSentinelStatus(status, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_reset_circuit_breaker",
    {
      title: "Reset Circuit Breaker (Supervised)",
      description:
        "Reset an open Circuit Breaker with justification and root-cause evidence. Transitions breaker to HALF_OPEN.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID"),
        justification: z.string().min(10).describe("Detailed justification and root cause explanation for reset"),
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ sessionId, justification, format }) => {
      const status = sentinel.resetCircuit(sessionId, justification);
      sentinel.recordPostExecution({
        sessionId,
        toolName: "kilo_reset_circuit_breaker",
        args: { justification },
        success: true,
        durationMs: 5,
        summary: `Circuit reset to ${status.circuitState}: ${justification.slice(0, 100)}`,
      });
      return textResponse(formatSentinelStatus(status, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_benchmark_solution",
    {
      title: "Benchmark Solution Against Industry & GitHub",
      description:
        "Audit the current session trajectory against open-source GitHub standards and industry best practices. Returns alignment score or triggers re-planning.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID"),
        proposedApproach: z.string().min(10).describe("The approach, architecture, or code produced in this session"),
        industryBestPractice: z.string().min(10).describe("Standard pattern, library, or algorithm used by top GitHub repos"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ sessionId, proposedApproach, industryBestPractice, decision_narration, next_action_narration, format }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const report = sentinel.benchmarkSolution(sessionId, proposedApproach, industryBestPractice);
      if (sessionId) {
        sentinel.recordPostExecution({
          sessionId,
          toolName: "kilo_benchmark_solution",
          args: { proposedApproach, industryBestPractice, decision_narration, next_action_narration },
          success: true,
          durationMs: 5,
          summary: `Benchmark completed with verdict: ${report.verdict} (${report.summary})`,
        });
      }
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      return textResponse(narrationHeader + formatBenchmarkReport(report, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_triangulate_research",
    {
      title: "Grounded Cognitive Triangulation & Low-Confidence Escalator",
      description:
        "Execute Triangulated Cognitive Synthesis: Combines Internal SQLite Memory, External GitHub Grounding, 3-Option ToT DAG Trade-Offs, and Low-Confidence Research Escalation. Persists reasoning atomically into SQLite before code modification.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Active Kilo-Kit session ID"),
        taskDescription: z.string().min(10).describe("The architectural decision, feature spec, or bug to analyze"),
        internalMemoryLearned: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe("Key facts, reflections, or past pitfalls retrieved from SQLite"),
        externalGroundingPatterns: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe("Standard patterns, official docs, or 10k+ stars GitHub implementations"),
        dagOptions: z
          .array(
            z.object({
              name: z.string().min(1).describe("Option name (e.g. 'Option A: In-Memory Map', 'Option B: Full LangGraph Port', 'Option C: SQLite Grounded Synthesis')"),
              description: z.string().min(5).describe("Detailed architecture and mechanism"),
              pros: z.array(z.string()).min(1).describe("Advantages and strengths"),
              cons: z.array(z.string()).min(1).describe("Disadvantages, dependencies, or trade-offs"),
              blastRadius: z.string().optional().describe("Impact on existing codebase and state"),
            }),
          )
          .min(2)
          .describe("At least 2 (ideally 3) competing architectural options to compare"),
        chosenOption: z.string().min(1).describe("The selected option name with rationale"),
        confidenceScore: z.number().min(0).max(1).describe("Confidence score between 0.0 and 1.0 (if < 0.70, triggers research escalation)"),
        requiresResearchEscalation: z.boolean().optional().describe("Explicitly request deep subagent research fallback"),
        researchFindings: z.string().optional().describe("Synthesized findings from research subagent if research escalation was triggered"),
        adversarialRiskScore: z.number().min(0).max(100).optional().describe("Adversarial risk score from red-team grilling"),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({
      sessionId,
      taskDescription,
      internalMemoryLearned,
      externalGroundingPatterns,
      dagOptions,
      chosenOption,
      confidenceScore,
      requiresResearchEscalation,
      researchFindings,
      adversarialRiskScore,
      decision_narration,
      next_action_narration,
      format,
    }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const result = executeTriangulateResearch(orchestrationMemory, {
        sessionId,
        taskDescription,
        internalMemoryLearned,
        externalGroundingPatterns,
        dagOptions,
        chosenOption,
        confidenceScore,
        requiresResearchEscalation,
        researchFindings,
        adversarialRiskScore,
      });

      orchestrator.recordCognitiveTool(sessionId, "kilo_triangulate_research");
      sentinel.recordPostExecution({
        sessionId,
        toolName: "kilo_triangulate_research",
        args: { chosenOption, confidenceScore, escalationTriggered: result.record.escalationTriggered, decision_narration, next_action_narration },
        success: true,
        durationMs: 10,
        summary: `Cognitive Triangulation committed to SQLite: '${chosenOption}' (Confidence: ${Math.round(confidenceScore * 100)}%, Escalation: ${result.record.escalationTriggered ? "YES" : "NO"})`,
      });

      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      return textResponse(narrationHeader + formatCognitiveTriangulation(result, normalizeFormat(format)));
    },
  );

  server.registerTool(
    "kilo_coordinate_subagents",
    {
      title: "Coordinate Multi-Subagent Collaboration & Parallel Research",
      description:
        "Plan, track, and synthesize multi-subagent collaboration & parallel research missions in SQLite (3 roles: researcher/builder/reviewer, 3 quick presets: parallel_research/build_and_verify/deep_audit, automatic write-collision guardrails, compressed output contracts, and fan-in synthesis).",
      inputSchema: {
        action: z
          .enum(["plan", "record_result", "synthesize", "status"])
          .describe("Operation: 'plan' creates wave DAG & isolated briefs; 'record_result' logs a subagent's findings; 'synthesize' audits collisions & merges ledger; 'status' inspects saved mission(s)."),
        sessionId: z.string().max(120).optional().describe("Active Kilo-Kit session ID."),
        missionId: z.string().max(120).optional().describe("Mission ID (required for record_result and synthesize)."),
        objective: z.string().max(2000).optional().describe("High-level goal of the coordinated mission (required for 'plan')."),
        preset: z
          .enum(["parallel_research", "build_and_verify", "deep_audit"])
          .optional()
          .describe("Quick team preset (auto-generates tasks if tasks array is omitted)."),
        targetFiles: z
          .array(z.string().max(300))
          .max(40)
          .optional()
          .describe("Target files/directories when using a preset."),
        tasks: z
          .array(
            z.object({
              id: z.string().max(80).optional(),
              role: z.string().min(2).max(120),
              kind: z.enum(["researcher", "builder", "reviewer"]),
              scope: z.string().min(5).max(1500),
              targetFiles: z.array(z.string().max(300)).max(30).optional(),
              dependsOn: z.array(z.string().max(80)).max(20).optional(),
              workspaceMode: z.enum(["inherit", "share", "branch"]).optional(),
              modelTier: z.enum(["fast", "balanced", "deep"]).optional(),
            }),
          )
          .max(12)
          .optional()
          .describe("Custom subagent task breakdown (optional when preset is used)."),
        compressedContracts: z
          .boolean()
          .optional()
          .describe("Default true: enforce cavecrew-style compressed output contracts to save ~3x coordinator tokens."),
        autoAddReviewer: z
          .boolean()
          .optional()
          .describe("Default true: auto-append a fresh read-only reviewer wave after builder tasks."),
        // Fields for action='record_result'
        taskId: z.string().max(80).optional().describe("Task ID from the mission plan (required for record_result)."),
        status: z
          .enum(["completed", "blocked", "failed"])
          .optional()
          .describe("Subagent outcome status (required for record_result)."),
        summary: z.string().max(2000).optional().describe("Concise outcome summary (required for record_result)."),
        findings: z.array(z.string().max(1000)).max(30).optional().describe("Structured key findings."),
        filesModified: z.array(z.string().max(300)).max(50).optional().describe("Files modified by this subagent."),
        rulings: z.array(z.string().max(1000)).max(20).optional().describe("Technical rulings made during execution."),
        confidence: z.number().min(0).max(1).optional().describe("Confidence score 0.0-1.0 for findings."),
        tokenEstimate: z.number().int().min(0).optional().describe("Approximate tokens returned by subagent."),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({
      action,
      sessionId,
      missionId,
      objective,
      preset,
      targetFiles,
      tasks,
      compressedContracts,
      autoAddReviewer,
      taskId,
      status,
      summary,
      findings,
      filesModified,
      rulings,
      confidence,
      tokenEstimate,
      decision_narration,
      next_action_narration,
      format,
    }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      const outFormat = normalizeFormat(format);

      if (action === "plan") {
        if (!objective || objective.trim().length < 5) {
          return textResponse("Error: 'objective' (min 5 chars) is required for action='plan'.");
        }
        const plan = buildSubagentMissionPlan({
          ...(sessionId ? { sessionId } : {}),
          objective: objective.trim(),
          ...(preset ? { preset } : {}),
          ...(targetFiles ? { targetFiles } : {}),
          ...(tasks ? { tasks } : {}),
          ...(compressedContracts !== undefined ? { compressedContracts } : {}),
          ...(autoAddReviewer !== undefined ? { autoAddReviewer } : {}),
        });
        if (plan.recommendation === "DISPATCH") {
          orchestrationMemory.saveSubagentMission?.(plan.mission);
        }
        if (sessionId) {
          orchestrator.recordCognitiveTool(sessionId, "kilo_coordinate_subagents");
        }
        sentinel.recordPostExecution({
          sessionId: sessionId ?? plan.mission.id,
          toolName: "kilo_coordinate_subagents",
          args: { action, missionId: plan.mission.id, preset, taskCount: plan.mission.tasks.length, recommendation: plan.recommendation },
          success: true,
          durationMs: 5,
          summary: `Subagent plan '${plan.mission.id}' (${plan.recommendation}, ${plan.mission.tasks.length} tasks, ${plan.conflictsDetected.length} conflicts resolved)`,
        });
        return textResponse(narrationHeader + formatSubagentPlan(plan, outFormat));
      }

      if (action === "record_result") {
        if (!missionId || !taskId || !status || !summary) {
          return textResponse("Error: 'missionId', 'taskId', 'status', and 'summary' are required for action='record_result'.");
        }
        const mission = orchestrationMemory.getSubagentMission?.(missionId);
        if (!mission) {
          return textResponse(`Error: Subagent mission '${missionId}' not found in SQLite.`);
        }
        const saved = orchestrationMemory.recordSubagentResult?.({
          missionId,
          taskId,
          status,
          summary,
          ...(findings ? { findings } : {}),
          ...(filesModified ? { filesModified } : {}),
          ...(rulings ? { rulings } : {}),
          ...(confidence !== undefined ? { confidence } : {}),
          ...(tokenEstimate !== undefined ? { tokenEstimate } : {}),
        });
        orchestrationMemory.saveSubagentMission?.({
          ...mission,
          status: "in_progress",
          updatedAt: new Date().toISOString(),
        });
        const allResults = orchestrationMemory.getSubagentResults?.(missionId) ?? [];
        const uniqueRecorded = new Set(allResults.map((r) => r.taskId)).size;
        const lowConfWarn =
          confidence !== undefined && confidence < 0.7
            ? `\n> ⚠️ **Low confidence (${Math.round(confidence * 100)}%)** — consider escalating additional verification.`
            : "";

        sentinel.recordPostExecution({
          sessionId: sessionId ?? mission.sessionId ?? missionId,
          toolName: "kilo_coordinate_subagents",
          args: { action, missionId, taskId, status, confidence },
          success: status === "completed",
          durationMs: 5,
          summary: `Recorded subagent result '${taskId}' (${status}) for mission '${missionId}' (${uniqueRecorded}/${mission.tasks.length})`,
        });

        if (outFormat === "json") {
          return textResponse(JSON.stringify({ recorded: saved, progress: `${uniqueRecorded}/${mission.tasks.length}` }, null, 2));
        }
        return textResponse(
          narrationHeader +
            [
              `> ✅ **Subagent Result Logged:** \`${taskId}\` [${status}] for mission \`${missionId}\` (${uniqueRecorded}/${mission.tasks.length} tasks reported)`,
              `**Summary:** ${summary}`,
              lowConfWarn,
              uniqueRecorded >= mission.tasks.length
                ? `\n🎯 All tasks reported! Next: call \`kilo_coordinate_subagents({ action: "synthesize", missionId: "${missionId}" })\`.`
                : `\nNext: finish remaining ${mission.tasks.length - uniqueRecorded} task(s), then run \`synthesize\`.`,
            ]
              .filter(Boolean)
              .join("\n"),
        );
      }

      if (action === "synthesize") {
        if (!missionId) {
          return textResponse("Error: 'missionId' is required for action='synthesize'.");
        }
        const mission = orchestrationMemory.getSubagentMission?.(missionId);
        if (!mission) {
          return textResponse(`Error: Subagent mission '${missionId}' not found in SQLite.`);
        }
        const results = orchestrationMemory.getSubagentResults?.(missionId) ?? [];
        const synthesis = synthesizeSubagentMission(mission, results);
        if (synthesis.readinessVerdict === "READY_TO_INTEGRATE") {
          orchestrationMemory.saveSubagentMission?.({
            ...mission,
            status: "synthesized",
            updatedAt: new Date().toISOString(),
          });
        }
        sentinel.recordPostExecution({
          sessionId: sessionId ?? mission.sessionId ?? missionId,
          toolName: "kilo_coordinate_subagents",
          args: { action, missionId, verdict: synthesis.readinessVerdict },
          success: synthesis.readinessVerdict === "READY_TO_INTEGRATE",
          durationMs: 5,
          summary: `Synthesized mission '${missionId}': ${synthesis.readinessVerdict} (${synthesis.completion.completed}/${synthesis.completion.total})`,
        });
        return textResponse(narrationHeader + formatSubagentSynthesis(synthesis, outFormat));
      }

      // action === "status"
      if (missionId) {
        const mission = orchestrationMemory.getSubagentMission?.(missionId);
        if (!mission) {
          return textResponse(`Error: Subagent mission '${missionId}' not found in SQLite.`);
        }
        const results = orchestrationMemory.getSubagentResults?.(missionId) ?? [];
        const synthesis = synthesizeSubagentMission(mission, results);
        return textResponse(narrationHeader + formatSubagentSynthesis(synthesis, outFormat));
      }
      const recent = orchestrationMemory.listSubagentMissions?.(10) ?? [];
      if (outFormat === "json") {
        return textResponse(JSON.stringify({ missions: recent }, null, 2));
      }
      const rows =
        recent.length > 0
          ? recent.map((m) => `- \`${m.id}\` [${m.status}] (${m.mode}, ${m.tasks.length} tasks) — *${m.objective.slice(0, 80)}*`).join("\n")
          : "- No subagent missions recorded yet.";
      return textResponse(narrationHeader + `# 🧩 Recent Kilo-Kit Subagent Missions\n\n${rows}`);
    },
  );

  server.registerTool(
    "kilo_dream_consolidate",
    {
      title: "Auto-Dream Memory Consolidation & Core Profile Evolution",
      description:
        "Sleep-time memory consolidation & evolution engine (Anthropic Auto-Dream + OpenAI Core Profile Push + ACE helpful/harmful feedback + Zep bi-temporal supersession). Actions: 'dream' (4-phase consolidate/prune/cluster), 'upsert_profile' / 'archive_profile' / 'list_profiles' (bounded 15-entry Core Profiles), 'feedback' (helpful/harmful/supersede), and 'promote_skill' (distill verified cluster into skills/learned/).",
      inputSchema: {
        action: z
          .enum(["dream", "upsert_profile", "archive_profile", "list_profiles", "feedback", "promote_skill"])
          .describe("Evolution operation to execute."),
        dryRun: z
          .boolean()
          .optional()
          .describe("For 'dream': if true, preview supersessions, archive candidates, and promotion clusters without mutating SQLite."),
        archiveNoise: z
          .boolean()
          .optional()
          .describe("For 'dream': default true — soft-archive clearly one-off ephemeral homework/hardware reflections."),
        // Profile fields
        scope: z.enum(["global_user", "project"]).optional().describe("Profile scope: 'global_user' or 'project'."),
        scopeKey: z
          .string()
          .max(120)
          .optional()
          .describe("Project repo name when scope='project' (or 'default' for global_user)."),
        entryKey: z.string().max(120).optional().describe("Unique short slug for profile bullet, e.g. 'no-mock-data'."),
        content: z.string().max(500).optional().describe("Concise durable rule/habit (<=1-2 sentences) to push into Core Profile."),
        confidence: z.number().min(0).max(1).optional(),
        source: z.string().max(120).optional(),
        // Feedback / supersession fields
        memoryId: z.string().max(120).optional().describe("Reflection ID/key or profile entryKey for feedback."),
        verdict: z.enum(["helpful", "harmful"]).optional().describe("ACE feedback verdict."),
        newerId: z.string().max(120).optional().describe("Newer reflection ID that supersedes olderId."),
        olderId: z.string().max(120).optional().describe("Older reflection ID to invalidate bi-temporally."),
        reason: z.string().max(500).optional().describe("Reason for supersession."),
        // Skill promotion fields
        skillName: z.string().max(80).optional().describe("Kebab-case name for promoted skill in skills/learned/."),
        problemDescription: z.string().max(1500).optional(),
        solutionPattern: z.string().max(2000).optional(),
        verificationGuidance: z.string().max(1000).optional(),
        keywords: z.array(z.string().max(60)).max(15).optional(),
        sourceReflectionIds: z.array(z.string().max(120)).max(20).optional().describe("Reflection IDs to link via DISTILLED_FROM graph edges."),
        sessionId: z.string().max(120).optional(),
        ...narrationSchema,
        format: formatSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({
      action,
      dryRun,
      archiveNoise,
      scope,
      scopeKey,
      entryKey,
      content,
      confidence,
      source,
      memoryId,
      verdict,
      newerId,
      olderId,
      reason,
      skillName,
      problemDescription,
      solutionPattern,
      verificationGuidance,
      keywords,
      sourceReflectionIds,
      sessionId,
      decision_narration,
      next_action_narration,
      format,
    }) => {
      if (decision_narration || next_action_narration) {
        const qualityCheck = sentinel.inspectNarrationQuality(decision_narration, next_action_narration);
        if (!qualityCheck.allowed) {
          return textResponse(`[KILO-SENTINEL NARRATION REJECTED] ${qualityCheck.reason}`);
        }
      }
      const narrationHeader = formatNarrationBanner(decision_narration, next_action_narration);
      const outFormat = normalizeFormat(format);

      if (action === "dream") {
        const res = orchestrationMemory.runDream?.({
          dryRun: dryRun === true,
          archiveNoise: archiveNoise !== false,
        });
        if (!res) {
          return textResponse("Error: Dream consolidation is not supported by the active memory store.");
        }
        sentinel.recordPostExecution({
          sessionId: sessionId ?? "global",
          toolName: "kilo_dream_consolidate",
          args: { action, dryRun: dryRun === true, archiveNoise: archiveNoise !== false },
          success: true,
          durationMs: 15,
          summary: res.run?.summary ?? "Dream consolidation completed",
        });
        return textResponse(narrationHeader + formatDreamConsolidation(res, outFormat));
      }

      if (action === "upsert_profile") {
        if (!scope || !entryKey || !content) {
          return textResponse("Error: 'scope', 'entryKey', and 'content' are required for action='upsert_profile'.");
        }
        const resolvedScopeKey =
          scope === "global_user"
            ? "default"
            : scopeKey?.trim() || resolveProjectFingerprint({ workspaceRoot }) || "";
        if (scope === "project" && !resolvedScopeKey) {
          return textResponse("Error: 'scopeKey' (project repo name) is required when scope='project'.");
        }
        const saved = orchestrationMemory.upsertProfile?.({
          scope,
          scopeKey: resolvedScopeKey,
          entryKey,
          content,
          ...(confidence !== undefined ? { confidence } : {}),
          ...(source ? { source } : {}),
        });
        sentinel.recordPostExecution({
          sessionId: sessionId ?? "global",
          toolName: "kilo_dream_consolidate",
          args: { action, scope, scopeKey: resolvedScopeKey, entryKey },
          success: Boolean(saved),
          durationMs: 5,
          summary: `Upserted Core Profile [${scope}:${resolvedScopeKey}] '${entryKey}'`,
        });
        if (outFormat === "json") return textResponse(JSON.stringify(saved, null, 2));
        return textResponse(
          narrationHeader +
            `> 🧬 **Core Profile Updated** [${scope}:${resolvedScopeKey}] \`${entryKey}\`\n\n- ${content}\n\nThis bullet will now be pushed directly into matching sessions (hard-capped at 15 active bullets per scope).`,
        );
      }

      if (action === "archive_profile") {
        if (!scope || !entryKey) {
          return textResponse("Error: 'scope' and 'entryKey' are required for action='archive_profile'.");
        }
        const resolvedScopeKey = scope === "global_user" ? "default" : scopeKey?.trim() || "";
        const ok = orchestrationMemory.archiveProfile?.(scope, resolvedScopeKey, entryKey) ?? false;
        return textResponse(
          narrationHeader +
            (ok
              ? `✅ Archived Core Profile entry \`${entryKey}\` in [${scope}:${resolvedScopeKey}].`
              : `⚠️ Active profile entry \`${entryKey}\` not found in [${scope}:${resolvedScopeKey}].`),
        );
      }

      if (action === "list_profiles") {
        const proj = scopeKey?.trim() || resolveProjectFingerprint({ workspaceRoot });
        const list = orchestrationMemory.getActiveProfiles?.(proj) ?? [];
        if (outFormat === "json") return textResponse(JSON.stringify({ projectFingerprint: proj ?? null, profiles: list }, null, 2));
        const body =
          list.length > 0
            ? list
                .map(
                  (p) =>
                    `- [${p.scope === "global_user" ? "USER" : `PROJECT:${p.scopeKey}`}] \`${p.entryKey}\` (helpful:${p.helpfulCount}, harmful:${p.harmfulCount}): ${p.content}`,
                )
                .join("\n")
            : "- No active Core Profile entries yet.";
        return textResponse(narrationHeader + `# 🧬 Active Kilo-Kit Core Profiles\n\n${body}`);
      }

      if (action === "feedback") {
        const outcomes: string[] = [];
        if (memoryId && verdict) {
          const ok = orchestrationMemory.recordFeedback?.({ memoryId, verdict }) ?? false;
          outcomes.push(ok ? `Recorded '${verdict}' feedback for '${memoryId}'.` : `Memory '${memoryId}' not found.`);
        }
        if (newerId && olderId) {
          const ok = orchestrationMemory.supersedeReflection?.(newerId, olderId, reason) ?? false;
          outcomes.push(
            ok
              ? `Bi-temporally invalidated '${olderId}' (SUPERSEDED by '${newerId}') and removed from FTS5.`
              : `Older reflection '${olderId}' not found or already invalidated.`,
          );
        }
        if (outcomes.length === 0) {
          return textResponse("Error: Provide ('memoryId' + 'verdict') and/or ('newerId' + 'olderId') for action='feedback'.");
        }
        sentinel.recordPostExecution({
          sessionId: sessionId ?? "global",
          toolName: "kilo_dream_consolidate",
          args: { action, memoryId, verdict, newerId, olderId },
          success: true,
          durationMs: 5,
          summary: outcomes.join(" "),
        });
        return textResponse(narrationHeader + outcomes.map((line) => `- ✅ ${line}`).join("\n"));
      }

      // action === "promote_skill"
      if (!skillName || !problemDescription || !solutionPattern) {
        return textResponse("Error: 'skillName', 'problemDescription', and 'solutionPattern' are required for action='promote_skill'.");
      }
      const synth = await executeSynthesizeSkill(repoRoot, registry, {
        skillName,
        problemDescription,
        solutionPattern,
        verificationGuidance: verificationGuidance ?? "Verify with automated tests and confirm zero regressions.",
        keywords: keywords ?? [skillName, "distilled-skill"],
        category: "learned",
      });
      for (const refId of sourceReflectionIds ?? []) {
        orchestrationMemory.addMemoryEdge?.(`skill:${synth.skillId}`, "DISTILLED_FROM", refId, {
          skillPath: synth.skillPath,
        });
      }
      sentinel.recordPostExecution({
        sessionId: sessionId ?? "global",
        toolName: "kilo_dream_consolidate",
        args: { action, skillId: synth.skillId, linkedReflections: sourceReflectionIds?.length ?? 0 },
        success: true,
        durationMs: 25,
        summary: `Promoted distilled skill '${synth.skillId}' (${sourceReflectionIds?.length ?? 0} source edges)`,
      });
      if (outFormat === "json") return textResponse(JSON.stringify(synth, null, 2));
      return textResponse(
        narrationHeader +
          `> 🚀 **Skill Promoted from Distilled Memory:** \`${synth.skillId}\`\n- Path: \`${synth.skillPath}\`\n- Linked \`DISTILLED_FROM\` edges: ${sourceReflectionIds?.length ?? 0}`,
      );
    },
  );

  registerResources(server, repoRoot, registry);
  registerPrompts(server);

  return server;
}

function registerResources(
  server: McpServer,
  repoRoot: string,
  registry: Awaited<ReturnType<typeof createSkillRegistry>>,
): void {
  server.registerResource(
    "kilo-skills-index",
    "kilo://skills/index",
    {
      title: "Kilo-Kit Skills Index",
      description: "Lightweight index for skill discovery.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          text: await readFile(resolveInsideRepo(repoRoot, "skills/SKILLS_INDEX.md"), "utf8"),
        },
      ],
    }),
  );

  server.registerResource(
    "kilo-core-master",
    "kilo://core/master",
    {
      title: "Kilo-Kit Master Skill",
      description: "Core Cognitive Flow Architecture and routing protocol.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          text: await readFile(resolveInsideRepo(repoRoot, "src/core/KILO_MASTER.md"), "utf8"),
        },
      ],
    }),
  );

  server.registerResource(
    "kilo-c4-operating-rules",
    "kilo://rules/c4",
    {
      title: "Kilo-Kit C4 Operating Rules",
      description: "Minimal rules a host agent should follow after installing the Kilo-Kit MCP server.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          text: C4_OPERATING_RULES,
        },
      ],
    }),
  );

  server.registerResource(
    "kilo-skill",
    new ResourceTemplate("kilo://skills/{category}/{skill}", {
      list: async () => ({
        resources: registry.listSkills().map((skill) => ({
          uri: `kilo://skills/${skill.category}/${skill.name}`,
          name: skill.id,
          description: skill.description,
          mimeType: "text/markdown",
        })),
      }),
    }),
    {
      title: "Kilo-Kit Skill",
      description: "Dynamic resource for one Kilo-Kit skill.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const category = String(variables.category);
      const skill = String(variables.skill);
      const loaded = await registry.loadSkill({ category, skill, maxChars: 20_000 });
      return {
        contents: [
          {
            uri: uri.href,
            text: loaded.content,
          },
        ],
      };
    },
  );
}

function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "kilo-c4-workflow",
    {
      title: "Run Request Through C4",
      description: "Prompt the agent to use the C4 gate before substantive implementation work.",
      argsSchema: {
        request: z.string().min(1).max(4000),
      },
    },
    ({ request }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Use the Kilo-Kit C4 workflow for this request. Call kilo_orchestrate_task first. If the state is brainstorming_required, load productivity/brainstorming with kilo_get_skill and get approval before coding. If the state is awaiting_memory_confirmation, resolve the suggestions. When the state is ready, load firstSkillToLoad, inspect any other relevant host-agent skills, follow finalWorkflow, and satisfy verificationGate before completion.\n\nRequest:\n${request}`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "kilo-select-skill",
    {
      title: "Select Kilo-Kit Skill",
      description: "Prompt the agent to route the current request through Kilo-Kit before implementation.",
      argsSchema: {
        request: z.string().min(1).max(4000),
      },
    },
    ({ request }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Route this request through Kilo-Kit. First call kilo_route_intent with the request, then load the top skill with kilo_get_skill, then proceed.\n\nRequest:\n${request}`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "kilo-validate-library",
    {
      title: "Validate Kilo-Kit Library",
      description: "Prompt the agent to run the Kilo-Kit validation quality gate.",
      argsSchema: {},
    },
    () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: "Run kilo_validate_skills and summarize whether the Kilo-Kit skill library passes the quality gate.",
          },
        },
      ],
    }),
  );
}

function normalizeFormat(format: ResponseFormat | undefined): ResponseFormat {
  return format ?? "markdown";
}

const C4_OPERATING_RULES = `# Kilo-Kit C4 Operating Rules

For substantive coding, debugging, refactoring, review, publishing, or project-work requests:

1. Call \`kilo_orchestrate_task\` before implementation.
2. If state is \`brainstorming_required\`, load \`productivity/brainstorming\` with \`kilo_get_skill\`, follow it, and get user approval.
3. Call \`kilo_orchestrate_task\` again with the same \`sessionId\` and \`brainstormingApproved=true\`.
4. If state is \`awaiting_memory_confirmation\`, accept or reject memory suggestions before execution.
5. When state is \`ready\`, load \`firstSkillToLoad\` with \`kilo_get_skill\`.
6. Also inspect the host agent's own available skill list and load any other relevant skills before coding.
7. Follow \`finalWorkflow\`.
8. Satisfy \`verificationGate\` before claiming completion.

For read-only requests, \`kilo_route_intent\` is enough.
`;

async function main(): Promise<void> {
  const server = await createKiloKitServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isCurrentModuleMain(): boolean {
  if (!process.argv[1]) return false;
  const target = fileURLToPath(import.meta.url);
  const directPath = path.resolve(process.argv[1]);
  if (directPath === target) return true;
  try {
    return existsSync(process.argv[1]) && realpathSync(process.argv[1]) === target;
  } catch {
    return false;
  }
}

if (isCurrentModuleMain()) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
