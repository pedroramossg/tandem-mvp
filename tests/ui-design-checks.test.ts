import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  projectMomentum,
  resolveNextDetentFromGesture,
  rubberbandOffset,
} from "../src/components/ui/sheet-physics";

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

describe("Apple HIG Physics & Design Hygiene", () => {
  it("computes Apple exponential momentum projection and rubber-band damping", () => {
    expect(projectMomentum(1000)).toBeGreaterThan(400);
    expect(projectMomentum(-1000)).toBeLessThan(-400);
    expect(projectMomentum(0)).toBe(0);

    const damped = rubberbandOffset(100, 400);
    expect(damped).toBeGreaterThan(0);
    expect(damped).toBeLessThan(100);

    const negativeDamped = rubberbandOffset(-100, 400);
    expect(negativeDamped).toBeLessThan(0);
    expect(negativeDamped).toBeGreaterThan(-100);

    expect(rubberbandOffset(100, 0)).toBe(0);
  });

  it("projects sheet gesture release to dismiss, medium, or large detents cleanly", () => {
    const dismissDecision = resolveNextDetentFromGesture({
      currentY: 320,
      velocityY: 1100,
      mediumTop: 320,
      largeTop: 60,
      dismissTop: 800,
    });
    expect(dismissDecision).toEqual({ action: "dismiss" });

    const snapLargeDecision = resolveNextDetentFromGesture({
      currentY: 280,
      velocityY: -900,
      mediumTop: 320,
      largeTop: 60,
      dismissTop: 800,
    });
    expect(snapLargeDecision).toEqual({
      action: "snap",
      detent: "large",
      targetY: 60,
    });

    const snapMediumDecision = resolveNextDetentFromGesture({
      currentY: 300,
      velocityY: 20,
      mediumTop: 320,
      largeTop: 60,
      dismissTop: 800,
    });
    expect(snapMediumDecision).toEqual({
      action: "snap",
      detent: "medium",
      targetY: 320,
    });
  });

  it("forbids alert(), dangerouslySetInnerHTML, hardcoded hex colors, and emoji UI chrome across UI primitives, auth, app pages, and feature components", () => {
    const targetDirs = [
      path.join(process.cwd(), "src/components/ui"),
      path.join(process.cwd(), "src/components/home"),
      path.join(process.cwd(), "src/components/workout"),
      path.join(process.cwd(), "src/components/social"),
      path.join(process.cwd(), "src/components/pwa"),
      path.join(process.cwd(), "src/app/(auth)"),
      path.join(process.cwd(), "src/app/(app)"),
    ];
    const files = targetDirs.flatMap((dir) => collectSourceFiles(dir));

    expect(files.length).toBeGreaterThanOrEqual(18);

    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content, `${filePath} must not call alert()`).not.toMatch(
        /\b(window\.)?alert\(/
      );
      expect(
        content,
        `${filePath} must not use dangerouslySetInnerHTML`
      ).not.toContain("dangerouslySetInnerHTML");
      expect(
        content,
        `${filePath} must not hardcode #fff/#000`
      ).not.toMatch(/#(?:fff|000|ffffff|000000)\b/i);
      expect(
        content,
        `${filePath} must not hardcode hex color literals`
      ).not.toMatch(/#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b/i);
      expect(
        content,
        `${filePath} must not use emoji UI icons`
      ).not.toMatch(emojiRe);
      expect(
        content,
        `${filePath} must not import external icon packs`
      ).not.toMatch(/lucide-react|react-icons|@mui\/icons/);
    }
  });

  it("enforces list virtualization, lazy feed images, 250ms debounced search, and >= 44px touch targets in Task 10 components", () => {
    const feedListSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/social/FeedList.tsx"),
      "utf8"
    );
    const activeWorkoutSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/workout/ActiveWorkoutSheet.tsx"),
      "utf8"
    );
    const tandemPageSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/(app)/tandem/page.tsx"),
      "utf8"
    );
    const appLayoutSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/(app)/layout.tsx"),
      "utf8"
    );

    expect(feedListSource).toContain("@tanstack/react-virtual");
    expect(feedListSource).toContain('loading="lazy"');
    expect(feedListSource).toContain('decoding="async"');
    expect(feedListSource).toContain("min-h-[44px]");

    expect(activeWorkoutSource).toContain("@tanstack/react-virtual");
    expect(activeWorkoutSource).toContain("250");
    expect(activeWorkoutSource).toContain("LcdRestTimer");
    expect(activeWorkoutSource).toContain("min-h-[44px]");

    expect(tandemPageSource).toContain("250");
    expect(appLayoutSource).toContain("pb-28");
    expect(appLayoutSource).toContain("app-shell-root");
    expect(appLayoutSource).toContain("LiquidGlassTabBar");
    expect(appLayoutSource).toContain("flex-1");
  });

  it("imports adaptive Light/Dark tokens with reduced-motion, reduced-transparency, and high-contrast support", () => {
    const globalsPath = path.join(process.cwd(), "src/app/globals.css");
    const tokensPath = path.join(process.cwd(), "src/styles/tokens.css");
    const globalsCss = fs.readFileSync(globalsPath, "utf8");
    const tokensCss = fs.readFileSync(tokensPath, "utf8");

    expect(globalsCss).toContain("../styles/tokens.css");
    expect(globalsCss).toContain("min-height: 100lvh");
    expect(tokensCss).toContain("prefers-color-scheme: dark");
    expect(tokensCss).toContain("prefers-color-scheme: light");
    expect(tokensCss).toContain("prefers-reduced-motion: reduce");
    expect(tokensCss).toContain("prefers-reduced-transparency: reduce");
    expect(tokensCss).toContain(
      "@media (prefers-reduced-transparency: reduce) and (prefers-color-scheme: dark)"
    );
    expect(tokensCss).toContain("prefers-contrast: more");
  });

  it("keeps LiquidGlassTabBar to the 4 core tabs without an embedded + button, scopes SpringSheet scroll/focus, and avoids unstable input keys", () => {
    const tabBarSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/ui/LiquidGlassTabBar.tsx"),
      "utf8"
    );
    const appIconSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/ui/AppIcon.tsx"),
      "utf8"
    );
    const springSheetSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/ui/SpringSheet.tsx"),
      "utf8"
    );
    const onboardingSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/(auth)/onboarding/page.tsx"),
      "utf8"
    );

    expect(tabBarSource).toContain("Hoje");
    expect(tabBarSource).toContain("Dieta");
    expect(tabBarSource).toContain("Treino");
    expect(tabBarSource).toContain("Tandem");
    expect(tabBarSource).toContain("SCROLL_DEADZONE_PX = 8");
    expect(tabBarSource).not.toContain('name="plus"');
    expect(appIconSource).not.toContain("sparkles");
    expect(springSheetSource).toContain("touch-pan-y");
    expect(springSheetSource).toContain("overscroll-y-contain");
    expect(springSheetSource).toContain("maxScrollableHeight");
    expect(springSheetSource).toContain("wasOpenRef");
    expect(springSheetSource).toContain("onCloseRef");
    expect(onboardingSource).toContain("key={`slot-${slotIdx}`}");
    expect(onboardingSource).toContain("key={`day-${dayIdx}`}");
    expect(onboardingSource).toContain("BufferedNumericInput");
  });
});
