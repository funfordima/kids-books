import { describe, expect, it } from "vitest";
import { utcMonthWindow } from "./monthly-limit";

describe("utcMonthWindow", () => {
  it.each([
    ["2026-12-01T00:00:00.000Z", "2026-12-01", "2027-01-01"],
    ["2026-12-31T23:59:59.999Z", "2026-12-01", "2027-01-01"],
    ["2027-01-01T00:30:00+02:00", "2026-12-01", "2027-01-01"],
    ["2028-02-29T12:00:00.000Z", "2028-02-01", "2028-03-01"]
  ])("covers the UTC month of %s", (now, start, end) => {
    expect(utcMonthWindow(new Date(now))).toEqual({
      start: new Date(`${start}T00:00:00.000Z`),
      end: new Date(`${end}T00:00:00.000Z`)
    });
  });
});
