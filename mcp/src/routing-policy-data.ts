import type { RouteWorkflowStep } from "./types.js";

export interface SignalPattern {
  signal: string;
  patterns: RegExp[];
}

export interface WorkflowDefinition {
  id: string;
  role: RouteWorkflowStep["role"];
  reason: string;
}

export const RULE_HIERARCHY = [
  "user-instructions",
  "platform-safety",
  "kilo-global",
  "task-mode",
  "selected-skill",
  "on-demand-reference",
  "verification",
];

const vn = (pattern: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, "iu");

export const SIGNAL_PATTERNS: SignalPattern[] = [
  {
    signal: "workflow-optimization",
    patterns: [
      /\boptimi[sz]e\b/i,
      vn("toi uu|tối ưu|tối ưu hóa"),
      /\bworkflow\b/i,
      /\bwordflow\b/i,
      /\brules?\b/i,
      /\bskill(?:s)?\b/i,
      vn("chong cheo|chồng chéo|quy trình|cải tiến quy trình|hoàn thiện quy trình"),
      vn("chạy chậm|chay cham|chậm quá|cham qua|hiệu năng|hieu nang"),
      /\bperformance\b/i,
    ],
  },
  {
    signal: "architecture",
    patterns: [
      /\barchitecture\b/i,
      /\brefactor\b/i,
      /\bstructure\b/i,
      /\brouting\b/i,
      /\bkernel\b/i,
      vn("tái cấu trúc|tai cau truc|kiến trúc|kien truc|cấu trúc lại"),
      vn("tách nhỏ|tach nho|tách file|tách module|viết lại cho sạch|code rối|làm sạch|dễ bảo trì"),
      /\bclean code\b/i,
    ],
  },
  {
    signal: "context-engineering",
    patterns: [/\bcontext\b/i, /\btoken\b/i, /\bagent\b/i, /\badaptive\b/i, /\bpredictive\b/i, vn("ngữ cảnh")],
  },
  {
    signal: "skill-authoring",
    patterns: [/\bSKILL\.md\b/i, /\bskill(?:s)?\b/i, /\brules?\b/i, /\bworkflow\b/i],
  },
  {
    signal: "bug-fix",
    patterns: [
      /\bbugs?\b/i,
      /\bfix\b/i,
      /\bfailing\b/i,
      /\berrors?\b/i,
      /\bbroken\b/i,
      /\bcrash(?:es|ing)?\b/i,
      vn("sửa\\s*(?:lỗi|bug)?|sua\\s*(?:loi|bug)?|lỗi|loi|bị\\s*lỗi|bi\\s*loi|hỏng|hong"),
      vn("không\\s*chạy|k\\s*chạy|bị\\s*kéo|bi\\s*keo|không\\s*nhìn\\s*thấy|k\\s*nhìn\\s*thấy"),
      vn("bị\\s*mất|bi\\s*mat|vỡ\\s*layout|tràn\\s*màn\\s*hình|bị\\s*che|bi\\s*che|lỗi\\s*hiển\\s*thị"),
    ],
  },
  {
    signal: "test-first",
    patterns: [
      /\btdd\b/i,
      /\btest[- ]first\b/i,
      vn("test trước|viết test trước|viet test truoc|kiểm tra tự động|kiem tra tu dong|bài kiểm tra|viết test"),
      /\bunit test\b/i,
      /\btest suite\b/i,
    ],
  },
  {
    signal: "ui-work",
    patterns: [
      /\bui\b/i,
      /\bdashboard\b/i,
      /\breact\b/i,
      /\bfrontend\b/i,
      /\binterface\b/i,
      vn("giao diện|giao dien|màn hình|man hinh|trang|song ngữ|song ngu|phụ đề|hiển thị"),
      /\bcomponent\b/i,
      /\btailwind\b/i,
      /\bcss\b/i,
      /\bvideo\b/i,
      /\blayout\b/i,
      /\boverflow\b/i,
      /\bplayer\b/i,
    ],
  },
  {
    signal: "review",
    patterns: [
      /\breview\b/i,
      /\bPR\b/,
      /\bpull request\b/i,
      /\bmerge\b/i,
      /\bcode review\b/i,
      vn("đánh giá|danh gia|xem lại|xem lai|kiểm tra code|kiem tra code|kiểm toán"),
    ],
  },
  {
    signal: "mcp",
    patterns: [/\bmcp\b/i, /\bmodel context protocol\b/i],
  },
  {
    signal: "verification",
    patterns: [/\bverify\b/i, /\bverification\b/i, /\bvalidate\b/i, /\blint\b/i, /\bcomplete\b/i, /\bdone\b/i],
  },
  {
    signal: "feature-build",
    patterns: [
      /\bbuild feature\b/i,
      /\bimplement feature\b/i,
      /\bnew feature\b/i,
      /\badd feature\b/i,
      /\bcreate feature\b/i,
      vn("xây dựng tính năng|tính năng mới|tinh nang moi|thêm chức năng|them chuc nang|chức năng mới|chuc nang moi"),
      vn("tạo trang|tao trang|thêm tính năng|phát triển tính năng|viết logic|viet logic|viết hàm|viet ham|tính tổng tiền|tạo mới|tao moi|tạo thêm"),
    ],
  },
  {
    signal: "spec-planning",
    patterns: [
      /\bspec\b/i,
      /\bprd\b/i,
      /\bspec-driven\b/i,
      /\buser stor(?:y|ies)\b/i,
      /\bacceptance criteria\b/i,
      vn("đặc tả|dac ta|yêu cầu kỹ thuật"),
    ],
  },
  {
    signal: "agent-system",
    patterns: [
      /\bmulti-agent\b/i,
      /\bsub-?agents?\b/i,
      /\bcavecrew\b/i,
      /\bparallel agents?\b/i,
      /\borchestrat(?:e|ion)\b/i,
      /\bstate machine\b/i,
      /\bagent memory\b/i,
      /\beval(?:s|uation)\b/i,
      /\bguardrail\b/i,
    ],
  },
  {
    signal: "security",
    patterns: [
      /\bsecurity\b/i,
      /\bvulnerabilit(?:y|ies)\b/i,
      /\bowasp\b/i,
      /\bpenetration\b/i,
      /\bguardrails?\b/i,
      vn("bảo mật|bao mat|an toàn|lỗ hổng|rò rỉ|ro ri"),
    ],
  },
  {
    signal: "domain-design",
    patterns: [/\bdomain model\b/i, /\bddd\b/i, /\bentit(?:y|ies)\b/i, /\baggregate\b/i, /\bcodebase design\b/i],
  },
  {
    signal: "backend-api",
    patterns: [
      /\bbackend api\b/i,
      /\brest api\b/i,
      /\bdatabase schema\b/i,
      /\bsqlite\b/i,
      /\bmigration\b/i,
      /\bendpoint\b/i,
      /\bjwt\b/i,
      /\brefresh tokens?\b/i,
      /\bauth\b/i,
      /\bauthentication\b/i,
      vn("xác thực|xac thuc|đăng nhập|dang nhap|cơ sở dữ liệu|csdl"),
    ],
  },
  {
    signal: "research",
    patterns: [
      /\bresearch\b/i,
      /\binvestigat(?:e|ion)\b/i,
      /\bfind out\b/i,
      vn("tìm hiểu|tim hieu|nghiên cứu|nghien cuu|phân tích chuyên sâu"),
    ],
  },
];

export const SKILL_SIGNAL_WEIGHTS: Record<string, Record<string, number>> = {
  "engineering/improve-codebase-architecture": {
    "workflow-optimization": 58,
    architecture: 35,
    "context-engineering": 8,
    "skill-authoring": 12,
  },
  "engineering/context-engineering": {
    "workflow-optimization": 46,
    "context-engineering": 42,
    architecture: 12,
    mcp: 6,
  },
  "productivity/writing-skills": {
    "workflow-optimization": 44,
    "skill-authoring": 42,
    "context-engineering": 6,
  },
  "engineering/diagnose": {
    "bug-fix": 44,
    "test-first": 8,
    verification: 6,
  },
  "engineering/tdd": {
    "test-first": 58,
    "bug-fix": 22,
    verification: 5,
  },
  "engineering/lint-and-validate": {
    verification: 28,
    "bug-fix": 10,
    "test-first": 10,
    review: 5,
  },
  "productivity/verification-before-completion": {
    verification: 34,
    "bug-fix": 12,
    "test-first": 10,
    "workflow-optimization": 10,
    review: 18,
    "ui-work": 8,
  },
  "productivity/brainstorming": {
    "ui-work": 34,
    "workflow-optimization": 8,
    architecture: 5,
    "feature-build": 20,
    "spec-planning": 25,
  },
  "design/frontend-design": {
    "ui-work": 58,
  },
  "design/ui-styling": {
    "ui-work": 46,
  },
  "engineering/code-review": {
    review: 68,
    verification: 10,
  },
  "operations/mcp-builder": {
    mcp: 42,
    architecture: 6,
  },
  "operations/mcp-management": {
    mcp: 32,
    "context-engineering": 8,
  },
  "productivity/subagent-driven-development": {
    "feature-build": 48,
    architecture: 10,
  },
  "productivity/spec-driven-development": {
    "spec-planning": 58,
    "feature-build": 16,
  },
  "agent-frameworks/multi-agent-orchestration": {
    "agent-system": 56,
    architecture: 14,
  },
  "agent-frameworks/workflow-state-machines": {
    "agent-system": 50,
    architecture: 18,
  },
  "security/ai-guardrails": {
    security: 54,
    "agent-system": 24,
  },
  "kilo-kit/development/security": {
    security: 48,
  },
  "engineering/domain-modeling": {
    "domain-design": 56,
    architecture: 20,
  },
  "engineering/backend-development": {
    "backend-api": 54,
    architecture: 12,
  },
  "engineering/research": {
    research: 54,
  },
};

export const WORKFLOWS: Record<string, WorkflowDefinition[]> = {
  "workflow-optimization": [
    {
      id: "engineering/improve-codebase-architecture",
      role: "primary",
      reason: "Find the modules where workflow and rule responsibilities are shallow or duplicated.",
    },
    {
      id: "engineering/context-engineering",
      role: "support",
      reason: "Tune context loading, routing metadata, and token-aware skill selection.",
    },
    {
      id: "productivity/writing-skills",
      role: "support",
      reason: "Improve rule wording, trigger metadata, and skill authoring discipline.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Require evidence before claiming workflow improvements are complete.",
    },
  ],
  "bug-test-first": [
    {
      id: "engineering/diagnose",
      role: "prepare",
      reason: "Reproduce and rank hypotheses before changing behavior.",
    },
    {
      id: "engineering/tdd",
      role: "primary",
      reason: "Write the failing regression test before implementation.",
    },
    {
      id: "engineering/lint-and-validate",
      role: "quality",
      reason: "Run static checks after implementation changes.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Verify tests and requirements before making completion claims.",
    },
  ],
  review: [
    {
      id: "engineering/code-review",
      role: "primary",
      reason: "Prioritize defects, regressions, and missing tests before summary.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Require fresh evidence before accepting review or merge readiness.",
    },
  ],
  ui: [
    {
      id: "productivity/brainstorming",
      role: "prepare",
      reason: "Resolve design intent before creating or modifying UI behavior.",
    },
    {
      id: "design/frontend-design",
      role: "primary",
      reason: "Design the production-grade frontend experience.",
    },
    {
      id: "design/ui-styling",
      role: "support",
      reason: "Apply accessible styling, component, and responsive layout patterns.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Verify UI implementation evidence before completion claims.",
    },
  ],
  bug: [
    {
      id: "engineering/diagnose",
      role: "primary",
      reason: "Reproduce, minimize, hypothesize, instrument, fix, and regression-test.",
    },
    {
      id: "engineering/lint-and-validate",
      role: "quality",
      reason: "Run static checks after implementation changes.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Verify the fix before claiming success.",
    },
  ],
  mcp: [
    {
      id: "operations/mcp-builder",
      role: "primary",
      reason: "Design or update MCP tools/resources/prompts with clear interfaces.",
    },
    {
      id: "operations/mcp-management",
      role: "support",
      reason: "Inspect and manage MCP server capabilities efficiently.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Run MCP build/test/smoke evidence before completion claims.",
    },
  ],
  "feature-build": [
    {
      id: "productivity/brainstorming",
      role: "prepare",
      reason: "Clarify user intent, requirements, and design boundaries before writing code.",
    },
    {
      id: "productivity/writing-plans",
      role: "prepare",
      reason: "Create structured implementation plan with task dependencies and checkpoints.",
    },
    {
      id: "productivity/subagent-driven-development",
      role: "primary",
      reason: "Execute implementation tasks with independent review loops.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Verify tests and requirements before making completion claims.",
    },
  ],
  spec: [
    {
      id: "productivity/brainstorming",
      role: "prepare",
      reason: "Align on feature scope and user journeys.",
    },
    {
      id: "productivity/spec-driven-development",
      role: "primary",
      reason: "Structure executable specifications with Given/When/Then acceptance criteria.",
    },
    {
      id: "engineering/to-tickets",
      role: "support",
      reason: "Decompose specification into independently testable vertical slices.",
    },
    {
      id: "productivity/writing-plans",
      role: "support",
      reason: "Generate concrete implementation plan from the approved specification.",
    },
  ],
  "agent-system": [
    {
      id: "agent-frameworks/multi-agent-orchestration",
      role: "primary",
      reason: "Define multi-agent topology, supervisor routing, and handoff protocols.",
    },
    {
      id: "agent-frameworks/workflow-state-machines",
      role: "support",
      reason: "Model agent transitions, checkpointing, and durable execution state machines.",
    },
    {
      id: "agent-frameworks/agent-memory",
      role: "support",
      reason: "Configure hierarchical memory and fact supersession loops.",
    },
    {
      id: "operations/agent-observability",
      role: "quality",
      reason: "Trace tool calls, token budgets, and loop detection metrics.",
    },
  ],
  security: [
    {
      id: "security/ai-guardrails",
      role: "prepare",
      reason: "Evaluate threat models, prompt injection risks, and sandbox boundaries.",
    },
    {
      id: "kilo-kit/development/security",
      role: "primary",
      reason: "Apply secure coding principles and OWASP mitigations.",
    },
    {
      id: "engineering/vulnerability-scanner",
      role: "support",
      reason: "Scan attack surface and prioritize security remediation.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Run automated security checks and verification gates.",
    },
  ],
  "domain-modeling": [
    {
      id: "engineering/wayfinder",
      role: "prepare",
      reason: "Navigate codebase orientation and discover domain boundaries.",
    },
    {
      id: "engineering/domain-modeling",
      role: "primary",
      reason: "Extract ubiquitous language, entity relationships, and aggregate boundaries.",
    },
    {
      id: "engineering/codebase-design",
      role: "support",
      reason: "Design deep module interfaces and decoupled seam boundaries.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Verify model consistency against codebase implementation.",
    },
  ],
  "backend-api": [
    {
      id: "productivity/brainstorming",
      role: "prepare",
      reason: "Clarify API contracts, request/response schemas, and data boundaries.",
    },
    {
      id: "engineering/backend-development",
      role: "primary",
      reason: "Implement robust API endpoints, middleware, and business logic.",
    },
    {
      id: "engineering/database-design",
      role: "support",
      reason: "Optimize schema design, indexing strategy, and database access patterns.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Run integration tests and static analysis before completion.",
    },
  ],
  research: [
    {
      id: "engineering/wayfinder",
      role: "prepare",
      reason: "Locate primary entry points and relevant architectural components.",
    },
    {
      id: "engineering/research",
      role: "primary",
      reason: "Investigate against high-trust primary sources and record findings.",
    },
    {
      id: "engineering/domain-modeling",
      role: "support",
      reason: "Refine domain definitions and update project documentation.",
    },
  ],
  general: [
    {
      id: "productivity/brainstorming",
      role: "prepare",
      reason: "Clarify user intent, requirements, and design boundaries before writing code.",
    },
    {
      id: "productivity/writing-plans",
      role: "prepare",
      reason: "Create structured implementation plan with task dependencies and checkpoints.",
    },
    {
      id: "productivity/verification-before-completion",
      role: "quality",
      reason: "Verify tests and requirements before making completion claims.",
    },
  ],
};
