// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { seriousViolations } from "./axe";

describe("axe helper", () => {
  it("reports a serious violation (image without text alternative)", async () => {
    document.body.innerHTML = '<main><img src="/x.png"></main>';

    const violations = await seriousViolations(document.body);

    expect(violations.some((entry) => entry.startsWith("image-alt"))).toBe(true);
  });

  it("reports nothing for accessible markup", async () => {
    document.body.innerHTML =
      '<main><h1>Title</h1><img src="/x.png" alt="Illustration for page 1"></main>';

    expect(await seriousViolations(document.body)).toEqual([]);
  });
});
