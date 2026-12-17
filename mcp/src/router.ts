import type {
  RouteDecisionEntry,
  RouteIntentInput,
  RouteIntentResult,
  RouteRecommendation,
  RouteWorkflowStep,
  SkillRecord,
} from "./types.js";
import type { SkillRegistry } from "./registry.js";
import type { RouteAnalyticsStore } from "./route-analytics.js";
import {
  analyzeIntent,
  explainRoute,
  RULE_HIERARCHY,
  scoreSkillForRoute,
  workflowForMode,
  type RouteCandidate,
} from "./routing-policy.js";

export interface SkillEffectivenessScore {
  skillId: string;
  avgScore: number;
  samples: number;
}

export interface RouteIntentOptions {
  analytics?: RouteAnalyticsStore;
  skillEffectiveness?: Map<string, SkillEffectivenessScore>;
}

export function routeIntent(
  registry: SkillRegistry,
  input: RouteIntentInput,
  options: RouteIntentOptions = {},
): RouteIntentResult {
  const profile = analyzeIntent(input);
  const limit = Math.max(1, Math.min(input.limit ?? 5, 10));
  const ranked = registry
    .listSkills()
    .map((skill) =>
      applyEffectivenessAdjustment(
        applyAnalyticsAdjustment(scoreSkillForRoute(skill, input, profile), profile.mode, options.analytics),
        profile.mode,
        options.skillEffectiveness,
      ),
    )
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.skill.id.localeCompare(right.skill.id));

  const topScore = ranked[0]?.score || 0;
  const runnerUpScore = ranked[1]?.score || 0;

  const recommended: RouteRecommendation[] = ranked.slice(0, limit).map((candidate, index) => {
    const saturation = candidate.score / (candidate.score + 25);
    const margin = topScore > 0 ? Math.max(0, (topScore - (index === 0 ? runnerUpScore : 0)) / topScore) : 0;
    const rankPenalty = index * 0.08;
    const conf = 0.5 * saturation + 0.3 * (candidate.score / Math.max(topScore, 50)) + 0.2 * margin - rankPenalty;
    const confidence = Math.max(0.1, Math.min(0.98, Math.round(conf * 100) / 100));

    return {
      skill: candidate.skill,
      confidence,
      reason: candidate.reason,
      score: candidate.score,
    };
  });

  const workflow = buildWorkflow(registry, profile.mode, ranked);
  const decisionTrail = ranked.slice(0, 10).map<RouteDecisionEntry>((candidate) => ({
    skillId: candidate.skill.id,
    score: candidate.score,
    matchedSignals: candidate.matchedSignals,
    scoreBreakdown: candidate.scoreBreakdown,
    reason: candidate.reason,
  }));

  const result = {
    recommended,
    taskMode: profile.mode,
    workflow,
    ruleHierarchy: RULE_HIERARCHY,
    decisionTrail,
    nextAction: buildNextAction(recommended, workflow),
  };

  options.analytics?.record({
    timestamp: new Date().toISOString(),
    message: input.message,
    taskMode: result.taskMode,
    recommendedSkillIds: recommended.map((item) => item.skill.id),
    workflowSkillIds: workflow.map((step) => step.skill.id),
    decisionTrail,
  });

  return result;
}

function applyAnalyticsAdjustment(
  candidate: RouteCandidate,
  taskMode: string,
  analytics: RouteAnalyticsStore | undefined,
): RouteCandidate {
  const adjustment = analytics?.scoreAdjustment(candidate.skill.id, taskMode) ?? 0;
  if (adjustment === 0) {
    return candidate;
  }

  const scoreBreakdown = { ...candidate.scoreBreakdown, analytics: adjustment };
  return {
    ...candidate,
    score: Math.max(1, candidate.score + adjustment),
    scoreBreakdown,
    reason: explainRoute(candidate.skill, taskMode, candidate.matchedSignals, scoreBreakdown),
  };
}

function applyEffectivenessAdjustment(
  candidate: RouteCandidate,
  taskMode: string,
  skillEffectiveness: Map<string, SkillEffectivenessScore> | undefined,
): RouteCandidate {
  if (!skillEffectiveness || candidate.score <= 0) {
    return candidate;
  }
  const metric =
    skillEffectiveness.get(candidate.skill.id) ??
    skillEffectiveness.get(candidate.skill.id.split("/").pop() ?? "");
  if (!metric || metric.samples < 2) {
    return candidate;
  }
  // Map empirical avgScore (0..100) around 70 baseline into bounded [-5, +8] adjustment
  const rawDelta = Math.round(((metric.avgScore - 70) / 30) * 6);
  const adjustment = Math.max(-5, Math.min(8, rawDelta));
  if (adjustment === 0) {
    return candidate;
  }
  const scoreBreakdown = { ...candidate.scoreBreakdown, learnedEffectiveness: adjustment };
  return {
    ...candidate,
    score: Math.max(1, candidate.score + adjustment),
    scoreBreakdown,
    reason: explainRoute(candidate.skill, taskMode, candidate.matchedSignals, scoreBreakdown),
  };
}

function buildWorkflow(registry: SkillRegistry, mode: string, ranked: RouteCandidate[]): RouteWorkflowStep[] {
  const workflowDefinition = workflowForMode(mode);

  if (workflowDefinition.length === 0) {
    return ranked.slice(0, 1).map((candidate) => ({
      skill: candidate.skill,
      role: "primary",
      reason: "Best available skill from metadata and signal scoring.",
    }));
  }

  return workflowDefinition
    .map((step) => {
      const skill = findSkillById(registry, step.id);
      return skill ? { skill, role: step.role, reason: step.reason } : null;
    })
    .filter((step): step is RouteWorkflowStep => step !== null);
}

function findSkillById(registry: SkillRegistry, id: string): SkillRecord | undefined {
  if (!id) {
    return undefined;
  }

  try {
    return registry.getSkill(id);
  } catch {
    return undefined;
  }
}

function buildNextAction(recommended: RouteRecommendation[], workflow: RouteWorkflowStep[]): string {
  if (workflow.length > 0) {
    const workflowOrder = workflow.map((step) => step.skill.id).join(" -> ");
    return `Load skills in workflow order: ${workflowOrder}. Start with ${workflow[0]?.skill.id} using kilo_get_skill.`;
  }

  return recommended[0]
    ? `Load ${recommended[0].skill.id} with kilo_get_skill before executing the workflow.`
    : "No strong skill match found. Search with more specific task keywords or inspect skills/SKILLS_INDEX.md.";
}
