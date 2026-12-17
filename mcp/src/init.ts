#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

import { resolveExecutableInPath } from "./paths.js";

const START_MARKER = "<!-- KILO-KIT:C4:START -->";
const END_MARKER = "<!-- KILO-KIT:C4:END -->";
const MAX_BOOTSTRAP_FILE_BYTES = 256 * 1024;

export type BootstrapClient = "gemini" | "codex" | "claude";

export interface BootstrapTarget {
  client: BootstrapClient;
  filePath: string;
  displayName: string;
}

export interface BootstrapOptions {
  client: BootstrapClient | "all";
  cwd: string;
}

export interface BootstrapResult {
  client: BootstrapClient;
  filePath: string;
  action: "created" | "updated";
}

const CLIENT_FILES: Record<BootstrapClient, { fileName: string; displayName: string }> = {
  gemini: {
    fileName: "GEMINI.md",
    displayName: "Gemini CLI",
  },
  codex: {
    fileName: "AGENTS.md",
    displayName: "OpenAI Codex",
  },
  claude: {
    fileName: "CLAUDE.md",
    displayName: "Claude Code",
  },
};

export function bootstrap(options: BootstrapOptions): BootstrapResult[] {
  validateTargetDirectory(options.cwd);
  const targets = resolveTargets(options);
  return targets.map((target) => writeBootstrapBlock(target));
}

function resolveTargets(options: BootstrapOptions): BootstrapTarget[] {
  const clients = options.client === "all" ? (Object.keys(CLIENT_FILES) as BootstrapClient[]) : [options.client];
  return clients.map((client) => {
    const config = CLIENT_FILES[client];
    return {
      client,
      filePath: path.resolve(options.cwd, config.fileName),
      displayName: config.displayName,
    };
  });
}

function writeBootstrapBlock(target: BootstrapTarget): BootstrapResult {
  assertSafeTarget(target.filePath);

  const block = buildBootstrapBlock(target);
  let action: BootstrapResult["action"] = "created";
  let nextContent = block;

  try {
    const current = readFileSync(target.filePath, "utf8");
    action = "updated";
    nextContent = replaceOrAppendBlock(current, block);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }

  writeFileAtomic(target.filePath, nextContent);

  return {
    client: target.client,
    filePath: target.filePath,
    action,
  };
}

function replaceOrAppendBlock(current: string, block: string): string {
  const start = current.indexOf(START_MARKER);
  const end = current.indexOf(END_MARKER);
  const hasStart = start >= 0;
  const hasEnd = end >= 0;

  if (hasStart !== hasEnd || (hasStart && end < start)) {
    throw new Error(
      `Refusing to update bootstrap file because the Kilo-Kit marker block is malformed. Fix or remove ${START_MARKER} / ${END_MARKER} manually.`,
    );
  }

  if (start >= 0 && end > start) {
    const afterEnd = end + END_MARKER.length;
    return `${current.slice(0, start)}${block}${current.slice(afterEnd)}`;
  }

  const separator = current.length === 0 ? "" : current.endsWith("\n") ? "\n" : "\n\n";
  return `${current}${separator}${block}`;
}

function buildBootstrapBlock(target: BootstrapTarget): string {
  return `${START_MARKER}
## Kilo-Kit C4 v3.0 Cognitive Protocol

Applies to: ${target.displayName}, Antigravity, Gemini CLI, Claude Code, OpenAI Codex

### 🧠 DIVISION OF LABOR (VỎ NÃO & CHÂN TAY):
- **Kilo-Kit MCP (Cortex):** High-level cognitive reasoning, 5-Whys root cause tracing, Tree-of-Thoughts DAG planning, adversarial red-teaming, context compaction, skill delivery, and SQLite learning memory.
- **Execution Limbs:** Perform surgical changes with defense-in-depth using your native tools or Kilo-Kit tools with Kilo-Sentinel supervision.

### 🏛️ MANDATORY 5-GATE COGNITIVE PROTOCOL:

1. **Gate 1 (Hard-Gate & Grounded Probe):** 
   - Call MCP tool \`kilo_orchestrate_task\` with the user's request as your FIRST action.
   - Perform read-only exploratory probing (\`view_file\`, \`grep_search\`, or \`kilo_read_file\`) to build a Grounded Diagnostic Model.

2. **Gate 2 (Substantive Cognitive Reasoning & Benchmarking):**
   - **For Features / Architecture:** MUST call \`kilo_think_step\` (DAG with 3 trade-off options) and \`kilo_grill_plan\` (Adversarial Red-Team stress test). Call \`kilo_benchmark_solution\` to audit against industry standards.
   - **For Multi-File Work / Parallel Research:** Call \`kilo_coordinate_subagents\` (\`preset: "parallel_research" | "build_and_verify" | "deep_audit"\`) to plan isolated waves, prevent write collisions, and synthesize results in SQLite.
   - **For Bugs / Errors:** MUST call \`kilo_trace_root_cause\` with \`{ errorLog, failingFile }\` to extract the 5-Whys causal chain before writing any fix.
   - **For Context Overload (>4 files read):** Call \`kilo_compact_context\` to lock invariants and prevent attention degradation.

3. **Gate 3 (Approval & Skill Delivery):** 
   - Call \`kilo_orchestrate_task\` with \`brainstormingApproved=true\`.
   - Load required workflow skills using \`kilo_get_skill\` (supports aliases like \`brainstorming\`, \`diagnose\`, \`playwright\`, \`tdd\`, \`clean-code\`).
   - (Optional) Check supervisor status via \`kilo_sentinel_status\`.

4. **Gate 4 (Surgical Implementation & Defense-in-Depth):** 
   - Apply \`problem-solving/defense-in-depth\` (validation at input, logic, and persistence layers).
   - Maintain \`engineering/clean-code\` standards with zero bloat.

5. **Gate 5 (4D Quality Assurance & Reflection):**
   - **Dimension 1 (Spec Fidelity):** Verify against user requirements using Given-When-Then acceptance criteria (\`productivity/spec-driven-development\`).
   - **Dimension 2 (Clean Code):** Verify deep module interfaces and zero dead code (\`engineering/clean-code\`).
   - **Dimension 3 (UX & Aesthetics):** Verify responsive layout and mobile touch safety (\`design/aesthetic\`, \`design/mobile-design\`).
   - **Dimension 4 (Empirical & Playwright):** Run compile/build commands AND execute tests before claiming completion.
   - **Continuous Reflection & Evolution:** Call \`kilo_record_reflection\` with \`sessionId\`, \`skillsEvaluated\` ratings (1-100), and \`helpfulMemoryIds\`/\`irrelevantMemoryIds\` feedback to close the ACE self-improvement loop. Periodically run \`kilo_dream_consolidate({ action: "dream" })\` to consolidate, supersede stale lessons, and promote recurring patterns into Core Profiles or \`skills/learned/\`.

### 📢 MANDATORY INTER-TOOL NARRATION (ZERO SILENT CHAINS):
- **Iron Law:** NEVER execute a tool call with an empty text response. Every turn that invokes a tool call MUST include a visible 1-2 sentence text body to the terminal user before the tool executes.
- **Micro-Narration Format (MANDATORY in every single tool response):**
  - \`[DECISION]:\` State what you just concluded, selected, or verified cụ thể.
  - \`[NEXT]:\` State what tool you are calling next and for what purpose.
- **STRICT PROHIBITION:** Emitting tool calls with empty text content (\`content: ""\`) or chaining 2+ tool calls silently without user-facing text between them is a strict protocol violation.
${END_MARKER}
`;
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function validateTargetDirectory(cwd: string): void {
  let stats;
  try {
    stats = statSync(cwd);
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new Error(`Target directory does not exist: ${cwd}`);
    }
    throw error;
  }

  if (!stats.isDirectory()) {
    throw new Error(`Target path is not a directory: ${cwd}`);
  }

  if (lstatSync(cwd).isSymbolicLink()) {
    throw new Error(`Refusing to write bootstrap files through a symlinked directory: ${cwd}`);
  }
}

function assertSafeTarget(filePath: string): void {
  try {
    const stats = lstatSync(filePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to update symlinked bootstrap file: ${filePath}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Refusing to update non-file bootstrap target: ${filePath}`);
    }
    if (stats.size > MAX_BOOTSTRAP_FILE_BYTES) {
      throw new Error(
        `Refusing to update bootstrap file larger than ${MAX_BOOTSTRAP_FILE_BYTES} bytes: ${filePath}`,
      );
    }
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
}

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tempPath = path.join(dir, `.${base}.${process.pid}.${Date.now()}.tmp`);

  try {
    writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx", mode: 0o644 });
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup only.
    }
    throw error;
  }
}

export interface SetupClientOptions {
  mode?: "local" | "npx";
}

export interface SetupResult {
  client: string;
  configPath: string;
  action: "configured" | "already_configured" | "skipped";
  command?: string;
  error?: string;
}

export function setupClientMcpConfigs(options: SetupClientOptions = {}): SetupResult[] {
  const home = os.homedir();
  const results: SetupResult[] = [];

  // Ensure ~/.kilo-kit directory exists for fresh users
  try {
    mkdirSync(path.join(home, ".kilo-kit"), { recursive: true });
  } catch {
    // Non-fatal if environment has strict permission restrictions
  }

  // Determine mode:
  // 1. Explicit option
  // 2. CLI flags --local / --npx
  // 3. Auto-detect: if kilo-kit-mcp binary is in PATH, prefer local; otherwise npx
  let selectedMode: "local" | "npx" = options.mode ?? "npx";
  if (!options.mode) {
    if (process.argv.includes("--local") || process.argv.includes("-l")) {
      selectedMode = "local";
    } else if (process.argv.includes("--npx")) {
      selectedMode = "npx";
    } else {
      const localBinary = resolveExecutableInPath("kilo-kit-mcp");
      selectedMode = localBinary ? "local" : "npx";
    }
  }

  const kiloKitMcpEntry =
    selectedMode === "local"
      ? {
          command: "kilo-kit-mcp",
        }
      : {
          command: "npx",
          args: ["-y", "@vodailocz/kilo-kit-mcp"],
        };

  const commandSummary =
    kiloKitMcpEntry.command +
    ((kiloKitMcpEntry as any).args ? ` ${(kiloKitMcpEntry as any).args.join(" ")}` : "");

  const clientTargets = [
    {
      name: "Antigravity CLI",
      path: path.join(home, ".gemini/antigravity-cli/mcp_config.json"),
    },
    {
      name: "Gemini CLI",
      path: path.join(home, ".gemini/config/mcp_config.json"),
    },
    {
      name: "Cursor IDE",
      path: path.join(home, ".cursor/mcp.json"),
    },
    {
      name: "Windsurf IDE",
      path: path.join(home, ".codeium/windsurf/mcp_config.json"),
    },
    {
      name: "Claude Code",
      path: path.join(home, ".claude.json"),
    },
    {
      name: "Claude Desktop",
      path:
        process.platform === "darwin"
          ? path.join(home, "Library/Application Support/Claude/claude_desktop_config.json")
          : process.platform === "win32" && process.env.APPDATA
            ? path.join(process.env.APPDATA, "Claude/claude_desktop_config.json")
            : path.join(home, ".config/Claude/claude_desktop_config.json"),
    },
    {
      name: "VS Code (Roo Code)",
      path:
        process.platform === "darwin"
          ? path.join(home, "Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/cline_mcp_settings.json")
          : process.platform === "win32" && process.env.APPDATA
            ? path.join(process.env.APPDATA, "Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/cline_mcp_settings.json")
            : path.join(home, ".config/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/cline_mcp_settings.json"),
      onlyIfParentExists: true,
    },
    {
      name: "VS Code (Cline)",
      path:
        process.platform === "darwin"
          ? path.join(home, "Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json")
          : process.platform === "win32" && process.env.APPDATA
            ? path.join(process.env.APPDATA, "Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json")
            : path.join(home, ".config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json"),
      onlyIfParentExists: true,
    },
    {
      name: "GitHub Copilot",
      path: path.join(home, ".copilot/mcp-config.json"),
      onlyIfParentExists: true,
    },
    {
      name: "Kiro CLI",
      path: path.join(home, ".kiro/settings/mcp.json"),
      onlyIfParentExists: true,
    },
  ];

  for (const target of clientTargets) {
    try {
      const configDir = path.dirname(target.path);
      if (target.onlyIfParentExists && !existsSync(path.dirname(configDir))) {
        continue;
      }
      if (!existsSync(configDir)) {
        mkdirSync(configDir, { recursive: true });
      }

      let configObj: any = { mcpServers: {} };
      if (existsSync(target.path)) {
        try {
          const raw = readFileSync(target.path, "utf8");
          configObj = JSON.parse(raw);
          if (!configObj.mcpServers || typeof configObj.mcpServers !== "object") {
            configObj.mcpServers = {};
          }
        } catch {
          configObj = { mcpServers: {} };
        }
      }

      const existing = configObj.mcpServers?.["kilo-kit"];
      configObj.mcpServers["kilo-kit"] = kiloKitMcpEntry;

      writeFileSync(target.path, JSON.stringify(configObj, null, 2) + "\n", "utf8");
      results.push({
        client: target.name,
        configPath: target.path,
        action: existing ? "already_configured" : "configured",
        command: commandSummary,
      });
    } catch (err: any) {
      results.push({
        client: target.name,
        configPath: target.path,
        action: "skipped",
        error: err?.message,
      });
    }
  }

  return results;
}

export function setupGlobalClientRules(): SetupResult[] {
  const home = os.homedir();
  const results: SetupResult[] = [];

  const globalRuleTargets: Array<{
    name: string;
    filePath: string;
    client: BootstrapClient;
    displayName: string;
    onlyIfParentExists?: boolean;
  }> = [
    {
      name: "Antigravity CLI (Global AGENTS.md)",
      filePath: path.join(home, ".gemini/antigravity-cli/AGENTS.md"),
      client: "gemini",
      displayName: "Antigravity",
    },
    {
      name: "Antigravity CLI (Global GEMINI.md)",
      filePath: path.join(home, ".gemini/antigravity-cli/GEMINI.md"),
      client: "gemini",
      displayName: "Antigravity",
    },
    {
      name: "Gemini CLI (Global AGENTS.md)",
      filePath: path.join(home, ".gemini/config/AGENTS.md"),
      client: "gemini",
      displayName: "Gemini CLI",
    },
    {
      name: "Gemini CLI (Global GEMINI.md)",
      filePath: path.join(home, ".gemini/config/GEMINI.md"),
      client: "gemini",
      displayName: "Gemini CLI",
    },
    {
      name: "OpenAI Codex (Global Instructions)",
      filePath: path.join(home, ".codex/instructions.md"),
      client: "codex",
      displayName: "OpenAI Codex",
    },
    {
      name: "GitHub Copilot (Global AGENTS.md)",
      filePath: path.join(home, ".copilot/AGENTS.md"),
      client: "gemini",
      displayName: "GitHub Copilot",
      onlyIfParentExists: true,
    },
    {
      name: "OpenCode (Global Instructions)",
      filePath: path.join(home, ".opencode/instructions.md"),
      client: "gemini",
      displayName: "OpenCode",
      onlyIfParentExists: true,
    },
    {
      name: "Kiro CLI (Global instructions.md)",
      filePath: path.join(home, ".kiro/instructions.md"),
      client: "codex",
      displayName: "Kiro CLI",
      onlyIfParentExists: true,
    },
    {
      name: "Kiro CLI (Global AGENTS.md)",
      filePath: path.join(home, ".kiro/AGENTS.md"),
      client: "gemini",
      displayName: "Kiro CLI",
      onlyIfParentExists: true,
    },
  ];

  for (const item of globalRuleTargets) {
    try {
      const dir = path.dirname(item.filePath);
      if (item.onlyIfParentExists && !existsSync(dir)) {
        continue;
      }
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
      const res = writeBootstrapBlock({
        client: item.client,
        filePath: item.filePath,
        displayName: item.displayName,
      });
      results.push({
        client: item.name,
        configPath: item.filePath,
        action: res.action === "created" ? "configured" : "already_configured",
      });
    } catch (err: any) {
      results.push({
        client: item.name,
        configPath: item.filePath,
        action: "skipped",
        error: err?.message,
      });
    }
  }

  // Also setup Antigravity MCP instructions.md if parent directory exists
  try {
    const mcpInstructionsDir = path.join(home, ".gemini/antigravity-cli/mcp/kilo-kit");
    if (existsSync(path.dirname(mcpInstructionsDir))) {
      mkdirSync(mcpInstructionsDir, { recursive: true });
      const mcpInstructionsPath = path.join(mcpInstructionsDir, "instructions.md");
      const mcpInstructions = `CRITICAL KILO-KIT C4 COGNITIVE PROTOCOL:
1. GATE 1 (TASK ORCHESTRATION): Call kilo_orchestrate_task as your FIRST action for any request involving code, architecture, debugging, bug fixes, UI, features, or project tasks.
2. GATE 2 (SUBSTANTIVE COGNITIVE REASONING): For features/architecture, call kilo_think_step (comparing 3 distinct trade-off options) and kilo_grill_plan. For bugs, call kilo_trace_root_cause before writing fixes.
3. GATE 3 (APPROVAL & SKILLS): Call kilo_orchestrate_task with brainstormingApproved=true and load required skills via kilo_get_skill.
4. GATE 4 (IMPLEMENTATION): Perform surgical changes with defense-in-depth using your native tools or Kilo-Kit tools.
5. GATE 5 (4D QUALITY & VERIFICATION): Verify against requirements, clean code, aesthetic UI, and Playwright E2E tests before claiming completion.

MANDATORY INTER-TOOL NARRATION (ZERO SILENT CHAINS):
NEVER execute consecutive tool calls without printing a 1-2 sentence intermediate update directly to the user:
- [DECISION]: State what you just concluded, selected, or verified.
- [NEXT]: State what tool you are calling next and for what purpose.
`;
      writeFileSync(mcpInstructionsPath, mcpInstructions, "utf8");
      results.push({
        client: "Antigravity CLI (MCP Instructions)",
        configPath: mcpInstructionsPath,
        action: "configured",
      });
    }
  } catch {
    // Best-effort only
  }

  return results;
}

type CliCommand =
  | { type: "init"; options: BootstrapOptions }
  | { type: "setup" };

function parseArgs(argv: string[]): CliCommand {
  const isSetupBin =
    process.argv[1] &&
    (process.argv[1].endsWith("kilo-kit-setup") || process.argv[1].endsWith("setup.js"));
  const command = argv[0];

  if (
    isSetupBin ||
    !command ||
    command === "setup" ||
    command === "install" ||
    command === "global" ||
    command === "--local" ||
    command === "-l" ||
    command === "--npx"
  ) {
    return { type: "setup" };
  }

  if (command !== "init") {
    throw new Error(usage());
  }

  let client: BootstrapOptions["client"] | undefined;
  let cwd = process.cwd();

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--client") {
      const value = argv[index + 1];
      if (!value || !isClient(value)) {
        throw new Error("Expected --client to be one of: gemini, codex, claude, all.");
      }
      client = value;
      index += 1;
      continue;
    }

    if (arg === "--dir") {
      const value = argv[index + 1];
      if (!value) {
        throw new Error("Expected --dir to receive a path.");
      }
      cwd = path.resolve(value);
      index += 1;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      throw new Error(usage());
    }

    throw new Error(`Unknown argument: ${arg}\n\n${usage()}`);
  }

  return {
    type: "init",
    options: {
      client: client ?? "all",
      cwd,
    },
  };
}

function isClient(value: string): value is BootstrapOptions["client"] {
  return value === "gemini" || value === "codex" || value === "claude" || value === "all";
}

function usage(): string {
  return [
    "🚀 Kilo-Kit CLI",
    "",
    "Commands:",
    "  kilo-kit-setup (or kilo-kit-init setup | global) [--local | --npx]",
    "    Automatically registers Kilo-Kit MCP into AI IDEs/Clients (GitHub Copilot, Cursor, Windsurf, Claude, etc.)",
    "    --local: Configures direct 'kilo-kit-mcp' binary (zero latency, latest local build).",
    "    --npx:   Configures '@vodailocz/kilo-kit-mcp' via npx remote package.",
    "    and configures Global Git Aliases (git kilo-init, git kilo-clone) for zero-config rollout.",
    "",
    "  kilo-kit-init init [--client gemini|codex|claude|all] [--dir <path>]",
    "    Bootstraps C4 protocol rule files into target project workspace.",
    "",
    "Examples:",
    "  kilo-kit-setup --local",
    "  kilo-kit-setup --npx",
    "  kilo-kit-init init --client all",
    "  kilo-kit-init init --client gemini --dir /path/to/project",
  ].join("\n");
}

export function setupGitGlobalAliases(): void {
  try {
    // We use npx to ensure it pulls the global or latest package, 
    // or if installed globally it runs kilo-kit-init directly.
    const kiloInitCmd = "!git init && npx -y @vodailocz/kilo-kit-mcp init --client all";
    const kiloCloneCmd = "!f() { git clone \"$1\" && cd \"$(basename \"$1\" .git)\" && npx -y @vodailocz/kilo-kit-mcp init --client all; }; f";

    execSync(`git config --global alias.kilo-init '${kiloInitCmd}'`, { stdio: "ignore" });
    execSync(`git config --global alias.kilo-clone '${kiloCloneCmd}'`, { stdio: "ignore" });

    console.log(`✅ Git Global Aliases configured:`);
    console.log(`   - Run 'git kilo-init' instead of 'git init'`);
    console.log(`   - Run 'git kilo-clone <url>' instead of 'git clone <url>'`);
    console.log(`   (These will automatically bootstrap Kilo-Kit rules into the repository)`);
  } catch (err: any) {
    console.warn(`⚠️ Failed to set git config aliases: ${err?.message}`);
  }
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.type === "setup") {
    const isLocal = process.argv.includes("--local") || process.argv.includes("-l");
    const isNpx = process.argv.includes("--npx");
    const modeLabel = isLocal ? "LOCAL BINARY (kilo-kit-mcp)" : isNpx ? "REMOTE NPX" : "AUTO-DETECTED";

    console.log(`🚀 Running Kilo-Kit Auto-Setup across AI clients (Mode: ${modeLabel})...\n`);
    console.log("📦 Configuring MCP Servers:");
    const results = setupClientMcpConfigs();
    for (const r of results) {
      const icon = r.action === "configured" ? "✅ Added" : r.action === "already_configured" ? "🔄 Updated" : "⚠️ Skipped";
      const cmdInfo = r.command ? ` [${r.command}]` : "";
      console.log(`${icon} [${r.client}]: ${r.configPath}${cmdInfo}`);
    }
    console.log("\n🏛️ Configuring Global C4 Protocol Rules:");
    const ruleResults = setupGlobalClientRules();
    for (const r of ruleResults) {
      const icon = r.action === "configured" ? "✅ Added" : r.action === "already_configured" ? "🔄 Updated" : "⚠️ Skipped";
      console.log(`${icon} [${r.client}]: ${r.configPath}`);
    }
    console.log("");
    setupGitGlobalAliases();
    console.log("\n🎉 Setup complete! All AI clients are ready to use Kilo-Kit v2.0.0 globally.");
    return;
  }

  const results = bootstrap(parsed.options);
  for (const result of results) {
    console.log(`${result.action}: ${result.filePath}`);
  }
}

function isCurrentModuleMain(): boolean {
  if (!process.argv[1]) return false;
  const target = fileURLToPath(import.meta.url);
  const directPath = path.resolve(process.argv[1]);
  if (directPath === target) return true;
  try {
    return realpathSync(process.argv[1]) === target;
  } catch {
    return false;
  }
}

if (isCurrentModuleMain()) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
