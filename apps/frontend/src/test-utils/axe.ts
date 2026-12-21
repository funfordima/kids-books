import axe from "axe-core";

// jsdom has no canvas; axe probes it for icon-font checks and only logs noise.
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = () => null;
}

/**
 * Runs axe on a rendered container and returns only serious and critical
 * violations, as "<rule>: <first failing node>" strings for readable failures.
 */
export const seriousViolations = async (
  container: Element
): Promise<string[]> => {
  const results = await axe.run(container, {
    // jsdom has no layout engine, so colour contrast cannot be computed.
    rules: { "color-contrast": { enabled: false } }
  });

  return results.violations
    .filter(
      (violation) =>
        violation.impact === "serious" || violation.impact === "critical"
    )
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes[0]?.html ?? "(no node)"}`
    );
};
