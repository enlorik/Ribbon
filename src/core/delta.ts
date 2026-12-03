import type { CauseCluster, CheckResult } from "./types.js";

export interface PersistingRibbonDelta {
  previous: CauseCluster;
  current: CauseCluster;
  diagnosticDelta: number;
}

export interface RibbonDelta {
  resolved: CauseCluster[];
  appeared: CauseCluster[];
  persisting: PersistingRibbonDelta[];
}

export function compareCheckResults(
  previous: CheckResult,
  current: CheckResult,
): RibbonDelta {
  const previousById = new Map(previous.clusters.map((cluster) => [cluster.id, cluster]));
  const currentById = new Map(current.clusters.map((cluster) => [cluster.id, cluster]));
  const matchedPrevious = new Set<string>();
  const matchedCurrent = new Set<string>();
  const persisting: PersistingRibbonDelta[] = [];

  for (const currentCluster of current.clusters) {
    const previousCluster = previousById.get(currentCluster.id);
    if (!previousCluster) continue;
    matchedPrevious.add(previousCluster.id);
    matchedCurrent.add(currentCluster.id);
    persisting.push(makePersisting(previousCluster, currentCluster));
  }

  const unmatchedPrevious = previous.clusters.filter(
    (cluster) => !matchedPrevious.has(cluster.id),
  );
  const fallbackPrevious = new Map<string, CauseCluster[]>();
  for (const cluster of unmatchedPrevious) {
    const key = fallbackKey(cluster);
    const items = fallbackPrevious.get(key) ?? [];
    items.push(cluster);
    fallbackPrevious.set(key, items);
  }

  for (const currentCluster of current.clusters) {
    if (matchedCurrent.has(currentCluster.id)) continue;
    const key = fallbackKey(currentCluster);
    const candidates = fallbackPrevious.get(key) ?? [];
    const previousCluster = candidates.shift();
    if (!previousCluster) continue;

    matchedPrevious.add(previousCluster.id);
    matchedCurrent.add(currentCluster.id);
    persisting.push(makePersisting(previousCluster, currentCluster));
  }

  return {
    resolved: sortClusters(
      previous.clusters.filter((cluster) => !matchedPrevious.has(cluster.id)),
    ),
    appeared: sortClusters(
      current.clusters.filter((cluster) => !matchedCurrent.has(cluster.id)),
    ),
    persisting: persisting.sort(comparePersisting),
  };
}

export function formatRibbonDelta(delta: RibbonDelta): string {
  const lines: string[] = [];

  for (const cluster of delta.resolved) {
    lines.push(
      "Resolved: " + cluster.title +
      " (" + cluster.diagnostics.length + " diagnostics removed)",
    );
  }

  for (const cluster of delta.appeared) {
    lines.push(
      "New: " + cluster.title +
      " (" + cluster.diagnostics.length + " diagnostics)",
    );
  }

  for (const item of delta.persisting) {
    if (item.diagnosticDelta === 0) continue;
    const before = item.previous.diagnostics.length;
    const after = item.current.diagnostics.length;
    lines.push(
      "Changed: " + item.current.title +
      " (" + before + " -> " + after + " diagnostics)",
    );
  }

  return lines.join("\n");
}

function makePersisting(
  previous: CauseCluster,
  current: CauseCluster,
): PersistingRibbonDelta {
  return {
    previous,
    current,
    diagnosticDelta: current.diagnostics.length - previous.diagnostics.length,
  };
}

function fallbackKey(cluster: CauseCluster): string {
  const origin =
    cluster.originCandidates[0]?.file ??
    cluster.anchor?.file ??
    "unknown";
  return [cluster.category, cluster.title, origin].join("|");
}

function sortClusters(clusters: readonly CauseCluster[]): CauseCluster[] {
  return [...clusters].sort(
    (a, b) =>
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}

function comparePersisting(
  a: PersistingRibbonDelta,
  b: PersistingRibbonDelta,
): number {
  return (
    a.current.title.localeCompare(b.current.title) ||
    a.current.id.localeCompare(b.current.id)
  );
}
