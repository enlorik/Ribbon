import path from "node:path";
import { isReachable } from "../project/importGraph.js";
import type { ProjectIndex } from "../project/projectIndex.js";
import { normalizeSlashes } from "../utils/paths.js";
import type {
  CauseCluster,
  CauseRelationship,
  DiagnosticCategory,
  NormalizedDiagnostic,
} from "./types.js";

const CATEGORY_DIRECTION = new Map<DiagnosticCategory, ReadonlySet<DiagnosticCategory>>([
  ["syntax", new Set(["missing-module", "missing-symbol", "type", "runtime", "test"])],
  ["config", new Set(["missing-module", "missing-symbol", "type", "runtime", "test"])],
  ["missing-module", new Set(["missing-symbol", "type", "runtime", "test"])],
  ["missing-symbol", new Set(["type", "runtime", "test"])],
]);

export function inferCauseRelationships(
  clusters: readonly CauseCluster[],
  projectIndex: ProjectIndex,
): CauseRelationship[] {
  const candidates: CauseRelationship[] = [];

  for (const upstream of clusters) {
    for (const downstream of clusters) {
      if (upstream.id === downstream.id) continue;

      const relationship = scoreRelationship(upstream, downstream, projectIndex);
      if (relationship) candidates.push(relationship);
    }
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.upstreamClusterId.localeCompare(b.upstreamClusterId) ||
      a.downstreamClusterId.localeCompare(b.downstreamClusterId),
  );

  const accepted: CauseRelationship[] = [];
  for (const candidate of candidates) {
    if (!wouldCreateCycle(accepted, candidate)) accepted.push(candidate);
  }

  return accepted.sort(
    (a, b) =>
      a.upstreamClusterId.localeCompare(b.upstreamClusterId) ||
      a.downstreamClusterId.localeCompare(b.downstreamClusterId),
  );
}

export function orderClustersByCausality(
  clusters: readonly CauseCluster[],
  relationships: readonly CauseRelationship[],
): CauseCluster[] {
  if (relationships.length === 0) return [...clusters];

  const originalIndex = new Map(clusters.map((cluster, index) => [cluster.id, index]));
  const byId = new Map(clusters.map((cluster) => [cluster.id, cluster]));
  const indegree = new Map(clusters.map((cluster) => [cluster.id, 0]));
  const outgoing = new Map<string, string[]>();

  for (const relationship of relationships) {
    if (!byId.has(relationship.upstreamClusterId) || !byId.has(relationship.downstreamClusterId)) continue;
    const items = outgoing.get(relationship.upstreamClusterId) ?? [];
    items.push(relationship.downstreamClusterId);
    outgoing.set(relationship.upstreamClusterId, items);
    indegree.set(
      relationship.downstreamClusterId,
      (indegree.get(relationship.downstreamClusterId) ?? 0) + 1,
    );
  }

  const queue = clusters
    .filter((cluster) => (indegree.get(cluster.id) ?? 0) === 0)
    .map((cluster) => cluster.id)
    .sort((a, b) => (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0));

  const ordered: CauseCluster[] = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id) break;
    const cluster = byId.get(id);
    if (cluster) ordered.push(cluster);

    const neighbors = [...(outgoing.get(id) ?? [])].sort(
      (a, b) => (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0),
    );
    for (const neighbor of neighbors) {
      const next = (indegree.get(neighbor) ?? 0) - 1;
      indegree.set(neighbor, next);
      if (next === 0) {
        queue.push(neighbor);
        queue.sort((a, b) => (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0));
      }
    }
  }

  if (ordered.length !== clusters.length) {
    const seen = new Set(ordered.map((cluster) => cluster.id));
    ordered.push(...clusters.filter((cluster) => !seen.has(cluster.id)));
  }

  return ordered;
}

function scoreRelationship(
  upstream: CauseCluster,
  downstream: CauseCluster,
  projectIndex: ProjectIndex,
): CauseRelationship | undefined {
  if (!canBeUpstreamCategory(upstream.category, downstream.category)) return undefined;

  const upstreamOrigin = upstream.originCandidates[0]?.file ?? upstream.anchor?.file;
  if (!upstreamOrigin) return undefined;

  const normalizedUpstreamOrigin = normalizeProjectPath(projectIndex.root, upstreamOrigin);
  const downstreamFiles = diagnosticFiles(downstream.diagnostics, projectIndex.root);

  const sameFile = downstreamFiles.has(normalizedUpstreamOrigin);
  const reachable = [...downstreamFiles].some((file) =>
    file === normalizedUpstreamOrigin ||
    isReachable(projectIndex.importGraph, file, normalizedUpstreamOrigin),
  );

  const overlappingCandidate = downstream.originCandidates
    .slice(0, 3)
    .find(
      (candidate) =>
        normalizeProjectPath(projectIndex.root, candidate.file) === normalizedUpstreamOrigin,
    );
  const candidateOverlap = overlappingCandidate !== undefined;
  const substantiveCandidateOverlap =
    overlappingCandidate?.reasons.some(isSubstantiveOriginReason) ?? false;
  const sharedSymbol = sharedIdentity(upstream, downstream, "symbol");
  const sharedType = sharedIdentity(upstream, downstream, "typeName");

  if (!reachable && !sameFile && !candidateOverlap) return undefined;

  if (
    (upstream.category === "missing-symbol" || upstream.category === "missing-module") &&
    !substantiveCandidateOverlap &&
    !sharedSymbol &&
    !sharedType
  ) {
    return undefined;
  }

  let score = 20;
  const reasons = [upstream.category + " can precede " + downstream.category];

  if (reachable) {
    score += 50;
    reasons.push("upstream origin reachable from downstream diagnostic");
  }
  if (sameFile) {
    score += 25;
    reasons.push("downstream diagnostic occurs in upstream origin file");
  }
  if (candidateOverlap) {
    score += 15;
    reasons.push("upstream origin is a downstream origin candidate");
  }
  if (sharedSymbol) {
    score += 20;
    reasons.push("shared symbol '" + sharedSymbol + "'");
  }
  if (sharedType) {
    score += 15;
    reasons.push("shared type '" + sharedType + "'");
  }

  if (score < 60) return undefined;

  return {
    upstreamClusterId: upstream.id,
    downstreamClusterId: downstream.id,
    score,
    confidence: Math.min(0.95, score / 100),
    reasons,
  };
}


function isSubstantiveOriginReason(reason: string): boolean {
  return (
    reason !== "direct diagnostic location" &&
    reason !== "anchor file" &&
    reason !== "git changed file"
  );
}

function canBeUpstreamCategory(
  upstream: DiagnosticCategory,
  downstream: DiagnosticCategory,
): boolean {
  return CATEGORY_DIRECTION.get(upstream)?.has(downstream) ?? false;
}

function diagnosticFiles(
  diagnostics: readonly NormalizedDiagnostic[],
  projectRoot: string,
): Set<string> {
  return new Set(
    diagnostics
      .map((diagnostic) => diagnostic.file)
      .filter((file): file is string => Boolean(file))
      .map((file) => normalizeProjectPath(projectRoot, file)),
  );
}

function sharedIdentity(
  upstream: CauseCluster,
  downstream: CauseCluster,
  field: "symbol" | "typeName",
): string | undefined {
  const upstreamValues = new Set(
    upstream.diagnostics
      .map((diagnostic) => diagnostic[field])
      .filter((value): value is string => Boolean(value)),
  );
  return downstream.diagnostics
    .map((diagnostic) => diagnostic[field])
    .find(
      (value): value is string =>
        typeof value === "string" && value.length > 0 && upstreamValues.has(value),
    );
}

function normalizeProjectPath(projectRoot: string, file: string): string {
  const absolute = path.isAbsolute(file) ? file : path.resolve(projectRoot, file);
  const relative = path.relative(projectRoot, absolute);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    return normalizeSlashes(relative);
  }
  return normalizeSlashes(file);
}

function wouldCreateCycle(
  accepted: readonly CauseRelationship[],
  candidate: CauseRelationship,
): boolean {
  const outgoing = new Map<string, string[]>();
  for (const relationship of accepted) {
    const items = outgoing.get(relationship.upstreamClusterId) ?? [];
    items.push(relationship.downstreamClusterId);
    outgoing.set(relationship.upstreamClusterId, items);
  }

  const target = candidate.upstreamClusterId;
  const queue = [candidate.downstreamClusterId];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    if (current === target) return true;
    visited.add(current);
    queue.push(...(outgoing.get(current) ?? []));
  }

  return false;
}
