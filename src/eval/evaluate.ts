import type { CauseCluster, CauseRelationship } from "../core/types.js";

export interface ExpectedCause {
  id: string;
  diagnosticIds: string[];
  rootFile: string;
  expectedTitle?: string;
}

export interface ExpectedRelationship {
  upstreamCauseId: string;
  downstreamCauseId: string;
}

export interface CauseEvaluation {
  causeId: string;
  clusterIds: string[];
  matchedClusterId: string | null;
  matched: boolean;
  split: boolean;
  top1Hit: boolean;
  top3Hit: boolean;
  titleMatches: boolean | null;
}

export interface EvaluationMetrics {
  expectedCauseCount: number;
  matchedCauseCount: number;
  top1Hits: number;
  top3Hits: number;
  top1RootAccuracy: number;
  top3RootAccuracy: number;
  diagnosticCount: number;
  ribbonCount: number;
  compressionRatio: number;
  falseGroupedClusters: number;
  falseGroupingRate: number;
  splitCauses: number;
  expectedRelationshipCount: number;
  relationshipHits: number;
  upstreamRelationshipAccuracy: number;
  unexpectedRelationships: number;
  deterministic: boolean;
}

export interface EvaluationResult {
  causes: CauseEvaluation[];
  metrics: EvaluationMetrics;
}

export function stableClusterSignature(clusters: readonly CauseCluster[]): string {
  return JSON.stringify(
    clusters.map((cluster) => ({
      id: cluster.id,
      title: cluster.title,
      category: cluster.category,
      severity: cluster.severity,
      diagnostics: cluster.diagnostics.map((diagnostic) => ({
        id: diagnostic.id,
        source: diagnostic.source,
        severity: diagnostic.severity,
        category: diagnostic.category,
        file: diagnostic.file ?? null,
        line: diagnostic.line ?? null,
        column: diagnostic.column ?? null,
        code: diagnostic.code ?? null,
        ruleId: diagnostic.ruleId ?? null,
        symbol: diagnostic.symbol ?? null,
        typeName: diagnostic.typeName ?? null,
        message: diagnostic.message,
      })),
      originCandidates: cluster.originCandidates.map((candidate) => ({
        file: candidate.file,
        score: candidate.score,
        reasons: [...candidate.reasons],
      })),
      confidence: cluster.confidence,
      evidence: [...cluster.evidence],
      suggestedFirstAction: cluster.suggestedFirstAction,
    })),
  );
}


export function stableAnalysisSignature(
  clusters: readonly CauseCluster[],
  relationships: readonly CauseRelationship[],
): string {
  return JSON.stringify({
    clusters: JSON.parse(stableClusterSignature(clusters)),
    relationships: [...relationships]
      .sort(
        (a, b) =>
          a.upstreamClusterId.localeCompare(b.upstreamClusterId) ||
          a.downstreamClusterId.localeCompare(b.downstreamClusterId),
      )
      .map((relationship) => ({
        upstreamClusterId: relationship.upstreamClusterId,
        downstreamClusterId: relationship.downstreamClusterId,
        score: relationship.score,
        confidence: relationship.confidence,
        reasons: [...relationship.reasons],
      })),
  });
}

export function evaluateClusters(
  clusters: readonly CauseCluster[],
  expectedCauses: readonly ExpectedCause[],
  deterministic = true,
  relationships: readonly CauseRelationship[] = [],
  expectedRelationships: readonly ExpectedRelationship[] = [],
): EvaluationResult {
  const diagnosticToCause = new Map<string, string>();
  for (const cause of expectedCauses) {
    for (const diagnosticId of cause.diagnosticIds) {
      diagnosticToCause.set(diagnosticId, cause.id);
    }
  }

  let falseGroupedClusters = 0;
  for (const cluster of clusters) {
    const labels = new Set(
      cluster.diagnostics
        .map((diagnostic) => diagnosticToCause.get(diagnostic.id))
        .filter((value): value is string => value !== undefined),
    );
    if (labels.size > 1) {
      falseGroupedClusters += 1;
    }
  }

  const causeResults = expectedCauses.map((expected): CauseEvaluation => {
    const expectedIds = new Set(expected.diagnosticIds);
    const matchingClusters = clusters.filter((cluster) =>
      cluster.diagnostics.some((diagnostic) => expectedIds.has(diagnostic.id)),
    );

    const matchedCluster =
      matchingClusters.length === 1 &&
      expected.diagnosticIds.every((id) =>
        matchingClusters[0]?.diagnostics.some((diagnostic) => diagnostic.id === id),
      )
        ? matchingClusters[0] ?? null
        : null;

    const topFiles = matchedCluster?.originCandidates.map((candidate) => candidate.file) ?? [];
    const result: CauseEvaluation = {
      causeId: expected.id,
      clusterIds: matchingClusters.map((cluster) => cluster.id),
      matchedClusterId: matchedCluster?.id ?? null,
      matched: matchedCluster !== null,
      split: matchingClusters.length > 1,
      top1Hit: matchedCluster !== null && topFiles[0] === expected.rootFile,
      top3Hit: matchedCluster !== null && topFiles.slice(0, 3).includes(expected.rootFile),
      titleMatches: expected.expectedTitle === undefined
        ? null
        : matchedCluster?.title === expected.expectedTitle,
    };
    return result;
  });

  const diagnosticCount = clusters.reduce((sum, cluster) => sum + cluster.diagnostics.length, 0);
  const ribbonCount = clusters.length;
  const expectedCauseCount = expectedCauses.length;
  const matchedCauseCount = causeResults.filter((result) => result.matched).length;
  const top1Hits = causeResults.filter((result) => result.top1Hit).length;
  const top3Hits = causeResults.filter((result) => result.top3Hit).length;
  const splitCauses = causeResults.filter((result) => result.split).length;

  const clusterLabels = new Map<string, Set<string>>();
  for (const cluster of clusters) {
    clusterLabels.set(
      cluster.id,
      new Set(
        cluster.diagnostics
          .map((diagnostic) => diagnosticToCause.get(diagnostic.id))
          .filter((value): value is string => value !== undefined),
      ),
    );
  }

  const actualCauseRelationshipKeys = new Set<string>();
  for (const relationship of relationships) {
    const upstreamLabels = clusterLabels.get(relationship.upstreamClusterId) ?? new Set<string>();
    const downstreamLabels = clusterLabels.get(relationship.downstreamClusterId) ?? new Set<string>();
    for (const upstreamCauseId of upstreamLabels) {
      for (const downstreamCauseId of downstreamLabels) {
        actualCauseRelationshipKeys.add(upstreamCauseId + "->" + downstreamCauseId);
      }
    }
  }

  const expectedRelationshipKeys = new Set(
    expectedRelationships.map(
      (relationship) =>
        relationship.upstreamCauseId + "->" + relationship.downstreamCauseId,
    ),
  );
  const relationshipHits = [...expectedRelationshipKeys].filter((key) =>
    actualCauseRelationshipKeys.has(key),
  ).length;

  const unexpectedRelationships = relationships.filter((relationship) => {
    const upstreamLabels = clusterLabels.get(relationship.upstreamClusterId) ?? new Set<string>();
    const downstreamLabels = clusterLabels.get(relationship.downstreamClusterId) ?? new Set<string>();

    for (const upstreamCauseId of upstreamLabels) {
      for (const downstreamCauseId of downstreamLabels) {
        if (!expectedRelationshipKeys.has(upstreamCauseId + "->" + downstreamCauseId)) {
          return true;
        }
      }
    }
    return false;
  }).length;

  return {
    causes: causeResults,
    metrics: {
      expectedCauseCount,
      matchedCauseCount,
      top1Hits,
      top3Hits,
      top1RootAccuracy: ratio(top1Hits, expectedCauseCount),
      top3RootAccuracy: ratio(top3Hits, expectedCauseCount),
      diagnosticCount,
      ribbonCount,
      compressionRatio: ratio(diagnosticCount, ribbonCount),
      falseGroupedClusters,
      falseGroupingRate: ratio(falseGroupedClusters, ribbonCount),
      splitCauses,
      expectedRelationshipCount: expectedRelationships.length,
      relationshipHits,
      upstreamRelationshipAccuracy: ratio(relationshipHits, expectedRelationships.length),
      unexpectedRelationships,
      deterministic,
    },
  };
}

export function summarizeEvaluations(results: readonly EvaluationResult[]): EvaluationMetrics {
  const expectedCauseCount = sum(results, (result) => result.metrics.expectedCauseCount);
  const matchedCauseCount = sum(results, (result) => result.metrics.matchedCauseCount);
  const top1Hits = sum(results, (result) => result.metrics.top1Hits);
  const top3Hits = sum(results, (result) => result.metrics.top3Hits);
  const diagnosticCount = sum(results, (result) => result.metrics.diagnosticCount);
  const ribbonCount = sum(results, (result) => result.metrics.ribbonCount);
  const falseGroupedClusters = sum(results, (result) => result.metrics.falseGroupedClusters);
  const splitCauses = sum(results, (result) => result.metrics.splitCauses);
  const expectedRelationshipCount = sum(
    results,
    (result) => result.metrics.expectedRelationshipCount,
  );
  const relationshipHits = sum(results, (result) => result.metrics.relationshipHits);
  const unexpectedRelationships = sum(
    results,
    (result) => result.metrics.unexpectedRelationships,
  );

  return {
    expectedCauseCount,
    matchedCauseCount,
    top1Hits,
    top3Hits,
    top1RootAccuracy: ratio(top1Hits, expectedCauseCount),
    top3RootAccuracy: ratio(top3Hits, expectedCauseCount),
    diagnosticCount,
    ribbonCount,
    compressionRatio: ratio(diagnosticCount, ribbonCount),
    falseGroupedClusters,
    falseGroupingRate: ratio(falseGroupedClusters, ribbonCount),
    splitCauses,
    expectedRelationshipCount,
    relationshipHits,
    upstreamRelationshipAccuracy: ratio(relationshipHits, expectedRelationshipCount),
    unexpectedRelationships,
    deterministic: results.every((result) => result.metrics.deterministic),
  };
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function sum(
  results: readonly EvaluationResult[],
  pick: (result: EvaluationResult) => number,
): number {
  return results.reduce((total, result) => total + pick(result), 0);
}
