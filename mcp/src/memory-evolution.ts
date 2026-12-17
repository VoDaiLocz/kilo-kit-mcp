import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
  LearningReflectionInput,
  LearningReflectionRecord,
  MemoryProfileRecord,
} from "./orchestration-types.js";

export const MAX_PROFILE_ENTRIES_PER_SCOPE = 15;

export const EVOLUTION_STOPWORDS = new Set([
  // Vietnamese function words & generic conversational words that caused false positives
  "và", "là", "có", "được", "cho", "với", "của", "từ", "trong", "khi", "để", "này", "đó", "các",
  "một", "những", "không", "như", "thế", "nào", "xem", "qua", "tôi", "bạn", "mình", "nó", "đây",
  "đã", "đang", "sẽ", "về", "theo", "lại", "hơn", "nhất", "rất", "cũng", "nhiều", "ít", "rồi",
  "vì", "nên", "nhưng", "hoặc", "hay", "thì", "mà", "tại", "bị", "do", "ra", "vào", "lên", "xuống",
  "làm", "dùng", "cần", "phải", "nếu", "trên", "dưới", "sau", "trước", "giữa", "cùng", "dự", "án",
  "bài", "phần", "cách", "thêm", "mới", "cũ", "toàn", "bộ", "sơ", "thời", "gian", "dần", "thực",
  "tế", "phiên", "tìm", "hướng", "gì", "còn", "chỉ", "hết", "đều", "vẫn", "chưa", "rõ", "hãy",
  "biết", "sao", "học", "giải", "hoạt", "động", "thiết", "kế", "thành", "hệ", "thống", "tự", "đi",
  "toán", "vấn", "đề", "cải", "tiến", "phát", "triển", "chat", "mẫu", "hình", "bước", "cái", "người",
  "ngta", "quyết", "những", "kiểu", "nữa", "thêm", "bỏ", "xóa", "sửa", "tạo", "chạy", "kiểm", "tra",
  "đánh", "giá", "hoàn", "thiện", "nghiên", "cứu", "kỹ", "kĩ", "hiệu", "quả", "dữ", "liệu", "tập",
  "chính", "đúng", "sai", "tốt", "xấu", "nhanh", "chậm", "lớn", "nhỏ", "lần", "đầu", "cuối", "xong",
  "cài", "đặt", "máy", "toàn", "bộ", "khác", "nhau", "giống", "trung", "hiện", "tại", "trước", "nay",
  // English function words & generic dev filler
  "the", "and", "for", "with", "this", "that", "from", "into", "are", "was", "were", "have", "has",
  "had", "not", "but", "you", "your", "can", "will", "just", "now", "all", "any", "how", "what",
  "when", "where", "which", "who", "why", "our", "out", "use", "using", "used", "make", "need",
  "should", "would", "could", "also", "then", "than", "more", "most", "very", "some", "such",
  "only", "over", "after", "before", "about", "there", "their", "them", "they", "been", "being",
  "current", "workspace", "task", "analyze", "orchestrate", "project", "file", "files", "code",
  "check", "review", "update", "fix", "error", "issue", "please", "help", "work", "working",
  "system", "design", "plan", "build", "create", "change", "changes", "new", "old", "data",
  "test", "tests", "run", "running", "feature", "mode", "session", "step", "steps", "repo", "repos",
]);

export interface DomainSignals {
  /** High-signal ASCII technical identifiers, library names, symbols (e.g. sqlite, nestjs, fts5, prisma, docker) */
  techTokens: Set<string>;
  /** All meaningful Unicode tokens (tech + domain words after stopword removal) */
  allTokens: Set<string>;
  /** Meaningful 2-word Vietnamese/domain bigrams (e.g. "bộ nhớ", "truy xuất", "tự học", "khóa ngoại") */
  bigrams: Set<string>;
}

const GENERIC_BIGRAMS = new Set([
  "thời gian", "vấn đề", "hướng đi", "giải quyết", "thực tế", "phiên chat", "hoạt động",
  "thiết kế", "hệ thống", "cải tiến", "phát triển", "kiểm tra", "đánh giá", "hoàn thiện",
  "nghiên cứu", "toàn bộ", "cài đặt", "cập nhật", "như nào", "thế nào", "bài toán",
]);

export function extractDomainSignals(text: string): DomainSignals {
  const normalized = (text || "").toLowerCase().normalize("NFC");
  const rawWords = normalized.match(/[\p{L}\p{N}][\p{L}\p{N}_\-]{1,}/gu) || [];

  const techTokens = new Set<string>();
  const allTokens = new Set<string>();
  const bigrams = new Set<string>();

  for (let i = 0; i < rawWords.length; i++) {
    const word = rawWords[i]!;
    if (word.length < 2 || /^\d{1,3}$/.test(word)) continue;

    // Build meaningful adjacent bigrams for Vietnamese/technical phrases (preserve specific compounds like "bộ nhớ", "tự học")
    if (i + 1 < rawWords.length) {
      const next = rawWords[i + 1]!;
      if (next.length >= 2 && !/^\d{1,3}$/.test(next)) {
        const bg = `${word} ${next}`;
        const hasDiacritic = /[^\x00-\x7F]/.test(bg);
        if (
          hasDiacritic &&
          !GENERIC_BIGRAMS.has(bg) &&
          !(EVOLUTION_STOPWORDS.has(word) && EVOLUTION_STOPWORDS.has(next))
        ) {
          bigrams.add(bg);
        }
      }
    }

    if (EVOLUTION_STOPWORDS.has(word)) continue;

    allTokens.add(word);
    // Pure ASCII identifiers/tech terms (length >= 3, or known short tech terms like ui/db/ci/pr/ts/js/go/sql)
    const isAscii = /^[a-z0-9_\-]+$/.test(word);
    if (isAscii && (word.length >= 3 || /^(sql|ui|ux|db|ci|cd|pr|ts|js|go|ai|ml|io|os|id)$/.test(word))) {
      techTokens.add(word);
    }
  }

  return { techTokens, allTokens, bigrams };
}

export function computeSurpriseScore(
  reflection: Pick<LearningReflectionInput, "wrongPathsEncountered" | "lessonsLearned" | "correctApproach" | "taskSummary">,
): number {
  let score = 0.35;
  const realWrongPaths = (reflection.wrongPathsEncountered ?? []).filter(
    (wp) =>
      wp.trim().length > 10 &&
      !/^(none|n\/a|không có lỗi|không phát sinh lỗi|no error)/i.test(wp.trim()),
  );
  if (realWrongPaths.length >= 1) score += 0.25;
  if (realWrongPaths.length >= 2) score += 0.12;

  const combined = `${reflection.taskSummary} ${reflection.lessonsLearned} ${reflection.correctApproach}`;
  if (/(invariant|root cause|bug|crash|deadlock|race condition|regression|security|vulnerability|pitfall|fallback|không bao giờ|luôn phải|bắt buộc|tránh)/i.test(combined)) {
    score += 0.15;
  }
  const signals = extractDomainSignals(combined);
  if (signals.techTokens.size >= 4) {
    score += 0.10;
  }
  return Math.max(0.2, Math.min(1.0, Math.round(score * 100) / 100));
}

const PROJECT_MARKERS = [".git", "package.json", "pom.xml", "pyproject.toml", "Cargo.toml", "go.mod", "pubspec.yaml"];

export function resolveProjectFingerprint(options: {
  explicit?: string | undefined;
  workspaceRoot?: string | undefined;
  files?: string[] | undefined;
}): string | undefined {
  const homeDir = path.resolve(os.homedir());
  const homeBase = path.basename(homeDir).toLowerCase();

  if (options.explicit && options.explicit.trim()) {
    const clean = options.explicit.trim();
    if (clean.toLowerCase() !== homeBase && clean !== "/" && clean !== ".") {
      return clean;
    }
  }

  // Try walking upward from concrete files first, then workspaceRoot
  const candidates: string[] = [];
  for (const f of options.files ?? []) {
    if (!f) continue;
    const abs = path.isAbsolute(f)
      ? f
      : options.workspaceRoot
        ? path.resolve(options.workspaceRoot, f)
        : undefined;
    if (abs) {
      candidates.push(path.dirname(abs));
    }
  }
  if (options.workspaceRoot) {
    candidates.push(path.resolve(options.workspaceRoot));
  }

  for (const startDir of candidates) {
    let dir = startDir;
    for (let depth = 0; depth < 8; depth++) {
      if (!dir || dir === path.dirname(dir) || dir === homeDir) {
        break;
      }
      if (PROJECT_MARKERS.some((marker) => existsSync(path.join(dir, marker)))) {
        const base = path.basename(dir);
        if (base && base.toLowerCase() !== homeBase && base !== "tmp" && base !== "temp") {
          return base;
        }
      }
      dir = path.dirname(dir);
    }
  }

  return undefined;
}

const ONE_OFF_NOISE_PATTERNS: RegExp[] = [
  /\b(lab\s*\d+|bai[_\s]?thuc[_\s]?hanh|th\d+|bài tập \d+|bài thực hành \d+)\b/i,
  /\b(dell\s+latitude|e7470|sạc pin|adapter|gnome\s*50|dock giật)\b/i,
  /\b(sinhvien\.csv|order-?details|hình\s*2\.\d+|canva|slide thuyết trình)\b/i,
  /\b(fix bug login,\s*viết test trước|analyze and orchestrate current workspace task)\b/i,
];

export function isOneOffNoiseReflection(r: LearningReflectionRecord): { isNoise: boolean; reason?: string } {
  const text = `${r.taskSummary} ${r.lessonsLearned}`;
  for (const pattern of ONE_OFF_NOISE_PATTERNS) {
    const m = text.match(pattern);
    if (m) {
      return { isNoise: true, reason: `One-off homework/hardware/ephemeral pattern ('${m[0]}')` };
    }
  }
  const signals = extractDomainSignals(text);
  if (signals.techTokens.size === 0 && signals.bigrams.size < 2 && (r.wrongPathsEncountered?.length ?? 0) === 0) {
    return { isNoise: true, reason: "Zero technical tokens and zero recorded pitfalls" };
  }
  return { isNoise: false };
}

export interface DreamClusterCandidate {
  clusterKey: string;
  reflectionIds: string[];
  sampleCount: number;
  dominantTokens: string[];
  representativeSummary: string;
  distilledLesson: string;
  recurringPitfalls: string[];
  recommendedAction: "promote_profile" | "promote_skill" | "monitor";
}

export interface DreamSupersedePair {
  newerId: string;
  olderId: string;
  similarity: number;
  reason: string;
}

export interface DreamArchiveCandidate {
  reflectionId: string;
  taskSummary: string;
  reason: string;
}

export interface DreamConsolidationPlan {
  reflectionsScanned: number;
  activeBefore: number;
  supersedePairs: DreamSupersedePair[];
  archiveCandidates: DreamArchiveCandidate[];
  clusters: DreamClusterCandidate[];
  profileLimitWarnings: Array<{ scopeKey: string; activeCount: number; maxAllowed: number }>;
}

export function analyzeDreamConsolidation(
  reflections: LearningReflectionRecord[],
  existingProfiles: MemoryProfileRecord[] = [],
  options: { archiveNoise?: boolean | undefined } = {},
): DreamConsolidationPlan {
  const active = reflections
    .filter((r) => !r.invalidAt && !r.archivedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const tokenCache = new Map<string, DomainSignals>();
  for (const r of active) {
    tokenCache.set(r.id, extractDomainSignals(`${r.taskSummary} ${r.lessonsLearned} ${r.correctApproach}`));
  }

  const supersedePairs: DreamSupersedePair[] = [];
  const supersededOlderIds = new Set<string>();

  // 1. Detect near-duplicate reflections (same taskMode & Jaccard similarity >= 0.62)
  // Newer reflection supersedes older reflection non-destructively (bi-temporal invalid_at)
  for (let i = 0; i < active.length; i++) {
    const newer = active[i]!;
    if (supersededOlderIds.has(newer.id)) continue;
    const sigA = tokenCache.get(newer.id)!;
    if (sigA.allTokens.size < 3) continue;

    for (let j = i + 1; j < active.length; j++) {
      const older = active[j]!;
      if (supersededOlderIds.has(older.id)) continue;
      if (older.taskMode !== newer.taskMode) continue;

      const sigB = tokenCache.get(older.id)!;
      if (sigB.allTokens.size < 3) continue;

      const sim = jaccardSimilarity(sigA.allTokens, sigB.allTokens);
      if (sim >= 0.62) {
        supersededOlderIds.add(older.id);
        supersedePairs.push({
          newerId: newer.id,
          olderId: older.id,
          similarity: Math.round(sim * 100) / 100,
          reason: `Near-duplicate lesson (${Math.round(sim * 100)}% overlap) superseded by newer reflection ${newer.id.slice(0, 8)}`,
        });
      }
    }
  }

  // 2. Identify decay / noise archive candidates
  const archiveCandidates: DreamArchiveCandidate[] = [];
  const archivedIds = new Set<string>();
  for (const r of active) {
    if (supersededOlderIds.has(r.id)) continue;
    const shown = r.shownCount ?? 0;
    const helpful = r.helpfulCount ?? 0;
    const harmful = r.harmfulCount ?? 0;

    if (harmful >= 2) {
      archivedIds.add(r.id);
      archiveCandidates.push({
        reflectionId: r.id,
        taskSummary: r.taskSummary.slice(0, 80),
        reason: `Marked harmful/irrelevant ${harmful}x`,
      });
      continue;
    }

    if (shown >= 6 && helpful === 0) {
      archivedIds.add(r.id);
      archiveCandidates.push({
        reflectionId: r.id,
        taskSummary: r.taskSummary.slice(0, 80),
        reason: `Over-exposed (${shown}x shown, 0 helpful feedback)`,
      });
      continue;
    }

    if (options.archiveNoise !== false) {
      const noise = isOneOffNoiseReflection(r);
      if (noise.isNoise && helpful === 0) {
        archivedIds.add(r.id);
        archiveCandidates.push({
          reflectionId: r.id,
          taskSummary: r.taskSummary.slice(0, 80),
          reason: noise.reason ?? "Ephemeral one-off noise",
        });
      }
    }
  }

  // 3. Cluster surviving high-signal reflections by dominant technical token to propose promotions
  const surviving = active.filter((r) => !supersededOlderIds.has(r.id) && !archivedIds.has(r.id));
  const techBuckets = new Map<string, LearningReflectionRecord[]>();

  for (const r of surviving) {
    const sig = tokenCache.get(r.id)!;
    // Choose top 2 most specific tech tokens (length >= 4)
    const specificTech = [...sig.techTokens]
      .filter((t) => t.length >= 4 && !/^(http|https|json|html|true|false|null|void|const|async|await|localhost|home|vodailoc)$/.test(t))
      .sort((a, b) => b.length - a.length);
    const primaryKey = specificTech[0];
    if (!primaryKey) continue;
    const bucket = techBuckets.get(primaryKey) ?? [];
    bucket.push(r);
    techBuckets.set(primaryKey, bucket);
  }

  const clusters: DreamClusterCandidate[] = [];
  for (const [key, items] of techBuckets.entries()) {
    if (items.length < 3) continue;
    const withPitfalls = items.filter((r) => (r.wrongPathsEncountered?.length ?? 0) > 0);
    const allPitfalls = withPitfalls.flatMap((r) => r.wrongPathsEncountered).slice(0, 4);
    const tokenFreq = new Map<string, number>();
    for (const r of items) {
      for (const t of tokenCache.get(r.id)!.techTokens) {
        tokenFreq.set(t, (tokenFreq.get(t) ?? 0) + 1);
      }
    }
    const dominantTokens = [...tokenFreq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([t]) => t);

    const best = items[0]!;
    clusters.push({
      clusterKey: key,
      reflectionIds: items.map((r) => r.id),
      sampleCount: items.length,
      dominantTokens,
      representativeSummary: best.taskSummary.slice(0, 100),
      distilledLesson: best.lessonsLearned.slice(0, 220),
      recurringPitfalls: allPitfalls,
      recommendedAction:
        items.length >= 5 && withPitfalls.length >= 3
          ? "promote_skill"
          : items.length >= 3
            ? "promote_profile"
            : "monitor",
    });
  }

  clusters.sort((a, b) => b.sampleCount - a.sampleCount);

  // 4. Check Core Profile budget limits (hard cap 15 active bullets per scope)
  const scopeCounts = new Map<string, number>();
  for (const p of existingProfiles) {
    if (p.status === "active") {
      const k = `${p.scope}:${p.scopeKey}`;
      scopeCounts.set(k, (scopeCounts.get(k) ?? 0) + 1);
    }
  }
  const profileLimitWarnings = [...scopeCounts.entries()]
    .filter(([, count]) => count > MAX_PROFILE_ENTRIES_PER_SCOPE)
    .map(([scopeKey, activeCount]) => ({
      scopeKey,
      activeCount,
      maxAllowed: MAX_PROFILE_ENTRIES_PER_SCOPE,
    }));

  return {
    reflectionsScanned: reflections.length,
    activeBefore: active.length,
    supersedePairs,
    archiveCandidates,
    clusters: clusters.slice(0, 12),
    profileLimitWarnings,
  };
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}
