function isProbability(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function elbowCandidate(values) {
  if (values.length < 3) return null;
  const totalDrop = values[0] - values[values.length - 1];
  if (!Number.isFinite(totalDrop) || totalDrop <= Number.EPSILON) return null;
  const bends = values.map(
    (value, index) => (values[0] - value) / totalDrop - index / (values.length - 1)
  );
  let bestIndex = 1;
  for (let index = 2; index < bends.length - 1; index += 1) {
    if (bends[index] > bends[bestIndex]) bestIndex = index;
  }
  return bends[bestIndex] > Number.EPSILON
    ? { k: bestIndex + 1, strength: bends[bestIndex] }
    : null;
}

export function finiteElbowEvidence(hierarchyDiagnostic, elbowValidation) {
  const kValues = hierarchyDiagnostic?.k_values;
  const logWk = hierarchyDiagnostic?.log_wk;
  const diagnostic = hierarchyDiagnostic?.elbow_diagnostic;
  if (!Array.isArray(kValues) || !Array.isArray(logWk) || !diagnostic) return null;
  if (kValues.length < 3 || kValues.length !== logWk.length) return null;
  if (
    !kValues.every((k, index) => Number.isInteger(k) && k === index + 1) ||
    !logWk.every(Number.isFinite)
  ) {
    return null;
  }

  const totalDrop = logWk[0] - logWk[logWk.length - 1];
  if (!Number.isFinite(totalDrop) || totalDrop <= Number.EPSILON) return null;
  const curve = kValues.map((k, index) => ({
    k,
    bend: (logWk[0] - logWk[index]) / totalDrop - index / (logWk.length - 1),
  }));
  const strongest = elbowCandidate(logWk);
  const candidateK = diagnostic.candidate_k;
  const strength = diagnostic.strength;
  const candidateIsAbsent = candidateK == null && strength === 0 && strongest == null;
  const candidateIsConsistent =
    Number.isInteger(candidateK) &&
    candidateK === strongest?.k &&
    Number.isFinite(strength) &&
    Math.abs(strength - strongest.strength) <= 1e-6;
  if (!candidateIsAbsent && !candidateIsConsistent) return null;
  if (
    typeof diagnostic.cap_stable !== "boolean" ||
    typeof diagnostic.eligible_for_bootstrap !== "boolean"
  ) {
    return null;
  }

  const capAudit = Array.isArray(diagnostic.cap_audit) ? diagnostic.cap_audit : [];
  const expectedCaps = Number.isInteger(candidateK)
    ? [
        ...new Set(
          [0.5, 0.75, 1].map((fraction) => Math.max(3, Math.ceil(logWk.length * fraction)))
        ),
      ]
        .filter((cap) => cap <= logWk.length && cap >= candidateK + 2)
        .sort((a, b) => a - b)
    : [];
  if (
    capAudit.length !== expectedCaps.length ||
    !capAudit.every((entry, index) => {
      const derived = elbowCandidate(logWk.slice(0, entry?.max_k));
      const derivedLocationAgrees =
        derived != null && Number.isInteger(candidateK) && Math.abs(derived.k - candidateK) <= 1;
      return (
        Number.isInteger(entry?.max_k) &&
        entry.max_k === expectedCaps[index] &&
        entry.candidate_k === (derived?.k ?? null) &&
        Number.isFinite(entry.strength) &&
        Math.abs(entry.strength - (derived?.strength ?? 0)) <= 1e-6 &&
        entry.location_agrees === derivedLocationAgrees
      );
    })
  ) {
    return null;
  }
  const derivedCapStable = capAudit.length >= 2 && capAudit.every((entry) => entry.location_agrees);
  if (
    diagnostic.cap_stable !== derivedCapStable ||
    diagnostic.eligible_for_bootstrap !== Boolean(candidateIsConsistent && diagnostic.cap_stable)
  ) {
    return null;
  }

  let candidates = [];
  if (elbowValidation != null) {
    const counts = elbowValidation.candidate_counts;
    if (
      typeof elbowValidation.status !== "string" ||
      !Number.isInteger(elbowValidation.bootstrap_samples) ||
      elbowValidation.bootstrap_samples < 0 ||
      !Number.isInteger(elbowValidation.support_count) ||
      elbowValidation.support_count < 0 ||
      elbowValidation.support_count > elbowValidation.bootstrap_samples ||
      !isProbability(elbowValidation.support_rate) ||
      !isProbability(elbowValidation.support_confidence_lower) ||
      !isProbability(elbowValidation.required_support_probability) ||
      !isProbability(elbowValidation.support_confidence) ||
      !Number.isInteger(elbowValidation.location_tolerance) ||
      elbowValidation.location_tolerance < 0 ||
      !Number.isFinite(elbowValidation.monte_carlo_standard_error) ||
      elbowValidation.monte_carlo_standard_error < 0 ||
      !counts ||
      typeof counts !== "object" ||
      Array.isArray(counts)
    ) {
      return null;
    }
    candidates = Object.entries(counts)
      .map(([candidate, count]) => ({ candidate, count }))
      .filter(
        ({ candidate, count }) =>
          (candidate === "none" ||
            (/^\d+$/.test(candidate) &&
              Number(candidate) >= 1 &&
              Number(candidate) <= logWk.length)) &&
          Number.isInteger(count) &&
          count >= 0
      )
      .sort((a, b) => {
        if (a.candidate === "none") return 1;
        if (b.candidate === "none") return -1;
        return Number(a.candidate) - Number(b.candidate);
      });
    if (
      candidates.length !== Object.keys(counts).length ||
      candidates.reduce((sum, entry) => sum + entry.count, 0) !== elbowValidation.bootstrap_samples
    ) {
      return null;
    }
    const derivedSupportCount = candidates.reduce((sum, entry) => {
      if (entry.candidate === "none" || !Number.isInteger(candidateK)) return sum;
      return Math.abs(Number(entry.candidate) - candidateK) <= elbowValidation.location_tolerance
        ? sum + entry.count
        : sum;
    }, 0);
    const derivedSupportRate = elbowValidation.bootstrap_samples
      ? derivedSupportCount / elbowValidation.bootstrap_samples
      : 0;
    const derivedMonteCarloError = elbowValidation.bootstrap_samples
      ? Math.sqrt(
          (derivedSupportRate * (1 - derivedSupportRate)) / elbowValidation.bootstrap_samples
        )
      : 0;
    const allowedStatuses = new Set([
      "selected",
      "no_observed_elbow",
      "cap_unstable",
      "bootstrap_unavailable",
      "bootstrap_unstable",
    ]);
    const expectedStatus =
      candidateK == null
        ? "no_observed_elbow"
        : !diagnostic.cap_stable
          ? "cap_unstable"
          : elbowValidation.bootstrap_samples === 0
            ? "bootstrap_unavailable"
            : elbowValidation.support_confidence_lower <=
                elbowValidation.required_support_probability
              ? "bootstrap_unstable"
              : "selected";
    const selectedEvidenceIsConsistent =
      elbowValidation.status === "selected"
        ? elbowValidation.selected_k === candidateK &&
          elbowValidation.support_confidence_lower > elbowValidation.required_support_probability
        : elbowValidation.selected_k == null;
    if (
      derivedSupportCount !== elbowValidation.support_count ||
      Math.abs(derivedSupportRate - elbowValidation.support_rate) > 1e-12 ||
      Math.abs(derivedMonteCarloError - elbowValidation.monte_carlo_standard_error) > 1e-12 ||
      elbowValidation.support_confidence_lower > elbowValidation.support_rate ||
      elbowValidation.support_confidence !== 0.95 ||
      elbowValidation.required_support_probability !== 0.5 ||
      elbowValidation.location_tolerance !== 1 ||
      !allowedStatuses.has(elbowValidation.status) ||
      elbowValidation.status !== expectedStatus ||
      !selectedEvidenceIsConsistent
    ) {
      return null;
    }
  }

  return { curve, diagnostic, capAudit, validation: elbowValidation, candidates };
}
