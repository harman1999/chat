import { describe, expect, it } from "vitest";
import { APPEARANCE_HEAD_SCRIPT, contrast, HEX_COLOR, parseHex, sidebarTokens, topbarTokens } from "@/lib/appearance-colors";

const rgb = (hex: string) => parseHex(hex)!;

/** A spread of colours across hue and lightness, including the awkward mid-tones. */
function sample(): string[] {
  const out: string[] = ["#000000", "#ffffff", "#808080", "#020031", "#1e3a8a", "#fde047", "#f97316"];
  for (let h = 0; h < 360; h += 30) {
    for (const l of [0.12, 0.3, 0.5, 0.7, 0.9]) {
      // HSL to hex, saturation 0.7
      const s = 0.7, a = s * Math.min(l, 1 - l);
      const f = (n: number) => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
      };
      out.push("#" + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, "0")).join(""));
    }
  }
  return out;
}

describe("custom bar colours", () => {
  it("accepts only #rrggbb", () => {
    for (const ok of ["#000000", "#FFFFFF", "#1e3a8a"]) expect(HEX_COLOR.test(ok)).toBe(true);
    for (const bad of ["red", "#fff", "#12345", "#1234567", "1e3a8a", "rgb(0,0,0)", "url(javascript:alert(1))", "#12345g", "#abcdef; background:url(x)", " #abcdef", "#abcdef\n"]) {
      expect(HEX_COLOR.test(bad)).toBe(false);
      expect(sidebarTokens(bad)).toBeNull();
      expect(topbarTokens(bad)).toBeNull();
    }
  });

  it("keeps text readable on every colour (WCAG: 4.5 for body text, 3 for the faintest)", () => {
    for (const hex of sample()) {
      const side = sidebarTokens(hex)!;
      const top = topbarTokens(hex)!;
      expect(contrast(rgb(side["--sidebar-fg"]), rgb(side["--sidebar"])), `sidebar fg on ${hex}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(side["--sidebar-muted"]), rgb(side["--sidebar"])), `sidebar muted on ${hex}`).toBeGreaterThanOrEqual(4.3);
      expect(contrast(rgb(side["--sidebar-subtle"]), rgb(side["--sidebar"])), `sidebar subtle on ${hex}`).toBeGreaterThanOrEqual(3);
      expect(contrast(rgb(side["--sidebar-active-fg"]), rgb(side["--sidebar-active"])), `selected row on ${hex}`).toBeGreaterThanOrEqual(4.4);
      expect(contrast(rgb(top["--topbar-fg"]), rgb(top["--topbar-surface"])), `topbar fg on ${hex}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(top["--topbar-fg-muted"]), rgb(top["--topbar-surface"])), `topbar muted on ${hex}`).toBeGreaterThanOrEqual(4.3);
    }
  });

  it("gives dark text on a white bar and light text on a navy one", () => {
    expect(luminanceOf(sidebarTokens("#ffffff")!["--sidebar-fg"])).toBeLessThan(0.1);
    expect(luminanceOf(sidebarTokens("#020031")!["--sidebar-fg"])).toBeGreaterThan(0.9);
  });

  it("emits only hex values for the tokens it owns", () => {
    for (const tokens of [sidebarTokens("#336699")!, topbarTokens("#336699")!]) {
      for (const [name, value] of Object.entries(tokens)) {
        expect(name).toMatch(/^--(sidebar|topbar)-?/);
        expect(value).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it("restores colours before first paint with a script that cannot be steered by stored text", () => {
    // It only sets properties named --sidebar… / --topbar…, and only to #rrggbb values.
    expect(APPEARANCE_HEAD_SCRIPT).toContain("(sidebar|topbar)");
    expect(APPEARANCE_HEAD_SCRIPT).toContain("[0-9a-f]{6}");
    expect(APPEARANCE_HEAD_SCRIPT).not.toMatch(/innerHTML|eval\(|document\.write|\.cssText/);
  });
});

function luminanceOf(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
