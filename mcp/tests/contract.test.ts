import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createKiloKitServer } from "../src/server.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("Kilo-Kit MCP Contract & Discovery Snapshot", () => {
  it("initializes MCP server and registers all 26 tools", async () => {
    const server = await createKiloKitServer({ repoRoot });
    expect(server).toBeDefined();

    // Check registered tools count and names
    const registeredTools: string[] = Object.keys((server as any)._registeredTools ?? {});
    expect(registeredTools.length).toBe(26);

    const expectedTools = [
      "kilo_orchestrate_task",
      "kilo_memory_report",
      "kilo_record_reflection",
      "kilo_remember_fact",
      "kilo_search_skills",
      "kilo_get_skill",
      "kilo_route_intent",
      "kilo_route_report",
      "kilo_validate_skills",
      "kilo_read_file",
      "kilo_search_files",
      "kilo_grep_code",
      "kilo_write_file",
      "kilo_edit_file",
      "kilo_run_command",
      "kilo_think_step",
      "kilo_grill_plan",
      "kilo_trace_root_cause",
      "kilo_compact_context",
      "kilo_synthesize_skill",
      "kilo_sentinel_status",
      "kilo_reset_circuit_breaker",
      "kilo_benchmark_solution",
      "kilo_triangulate_research",
      "kilo_coordinate_subagents",
      "kilo_dream_consolidate",
    ];

    for (const tool of expectedTools) {
      expect(registeredTools).toContain(tool);
    }

    // Verify execution & discovery tools descriptions
    const toolsMap = (server as any)._registeredTools;
    expect(toolsMap.kilo_read_file.description).toBeDefined();
    expect(toolsMap.kilo_search_files.description).toBeDefined();
    expect(toolsMap.kilo_grep_code.description).toBeDefined();
    expect(toolsMap.kilo_write_file.description).toBeDefined();
    expect(toolsMap.kilo_edit_file.description).toBeDefined();
    expect(toolsMap.kilo_run_command.description).toBeDefined();

    // Verify sessionId exists in schemas
    expect(toolsMap.kilo_search_files.inputSchema.shape.sessionId).toBeDefined();
    expect(toolsMap.kilo_grep_code.inputSchema.shape.sessionId).toBeDefined();
    expect(toolsMap.kilo_read_file.inputSchema.shape.sessionId).toBeDefined();

    // Verify Triple-Lock narrationSchema exists in core cognitive & modifying tools
    expect(toolsMap.kilo_orchestrate_task.inputSchema.shape.decision_narration).toBeDefined();
    expect(toolsMap.kilo_think_step.inputSchema.shape.decision_narration).toBeDefined();
    expect(toolsMap.kilo_grill_plan.inputSchema.shape.decision_narration).toBeDefined();
    expect(toolsMap.kilo_write_file.inputSchema.shape.decision_narration).toBeDefined();
    expect(toolsMap.kilo_edit_file.inputSchema.shape.decision_narration).toBeDefined();
    expect(toolsMap.kilo_run_command.inputSchema.shape.decision_narration).toBeDefined();
  });

  it("registers required resources and prompts", async () => {
    const server = await createKiloKitServer({ repoRoot });
    const registeredResources = Object.keys((server as any)._registeredResources ?? {});
    expect(registeredResources).toContain("kilo://skills/index");
    expect(registeredResources).toContain("kilo://core/master");
    expect(registeredResources).toContain("kilo://rules/c4");

    const registeredPrompts = Object.keys((server as any)._registeredPrompts ?? {});
    expect(registeredPrompts).toContain("kilo-c4-workflow");
  });
});
