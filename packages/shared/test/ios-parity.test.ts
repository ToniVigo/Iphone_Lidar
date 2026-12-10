import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

const REQUIRED_IOS_FILES = [
  "apps/ios/project.yml",
  "apps/ios/LidarMapper/Info.plist",
  ".github/workflows/ios-build.yml",
  ".github/workflows/ci-typescript.yml",
  "apps/ios/LidarMapper/LidarMapperApp.swift",
  "apps/ios/LidarMapper/Models/ScanModels.swift",
  "apps/ios/LidarMapper/Services/GlbExporter.swift",
  "apps/ios/LidarMapper/Services/KeychainAndSettings.swift",
  "apps/ios/LidarMapper/Services/LocationHeadingManager.swift",
  "apps/ios/LidarMapper/Services/LidarScannerManager.swift",
  "apps/ios/LidarMapper/Services/ApiClient.swift",
  "apps/ios/LidarMapper/Services/LowLightVisionCaptureManager.swift",
  "apps/ios/LidarMapper/Services/OfflineScanStore.swift",
  "apps/ios/LidarMapper/Views/ScannerView.swift",
  "apps/ios/LidarMapper/Views/ScanLibraryView.swift",
  "apps/ios/LidarMapper/Views/ServerSettingsView.swift",
];

function stripLineComments(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      let result = "";
      let inString = false;
      let escapeNext = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (escapeNext) {
          result += ch;
          escapeNext = false;
          continue;
        }
        if (ch === "\\") {
          result += ch;
          escapeNext = true;
          continue;
        }
        if (ch === '"') {
          inString = !inString;
          result += ch;
          continue;
        }
        if (!inString && ch === "/" && i + 1 < line.length && line[i + 1] === "/") {
          break;
        }
        result += ch;
      }
      return result;
    })
    .join("\n");
}

function hasBalancedBraces(source: string): boolean {
  const cleaned = stripLineComments(source);
  let depth = 0;
  for (const ch of cleaned) {
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

describe("iOS parity and free-signing conformance", () => {
  it("contains all required iOS and CI files", () => {
    for (const relPath of REQUIRED_IOS_FILES) {
      const fullPath = path.resolve(REPO_ROOT, relPath);
      expect(fs.existsSync(fullPath), `Missing file: ${relPath}`).toBe(true);
      expect(fs.statSync(fullPath).size, `Empty file: ${relPath}`).toBeGreaterThan(0);
    }
  });

  it("all Swift files have balanced curly braces", () => {
    const swiftFiles = REQUIRED_IOS_FILES.filter((p) => p.endsWith(".swift"));
    for (const relPath of swiftFiles) {
      const content = fs.readFileSync(path.resolve(REPO_ROOT, relPath), "utf-8");
      expect(hasBalancedBraces(content), `Unbalanced braces in ${relPath}`).toBe(true);
    }
  });

  it("GlbExporter.swift writes valid glTF 2.0 binary magic constants and attributes", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Services/GlbExporter.swift"),
      "utf-8"
    );
    expect(content).toContain("0x46546C67");
    expect(content).toContain("0x4E4F534A");
    expect(content).toContain("0x004E4942");
    expect(content).toContain('"POSITION"');
    expect(content).toContain('"NORMAL"');
    expect(content).toContain('"COLOR_0"');
  });

  it("LidarScannerManager.swift uses Y-up gravityAndHeading and LiDAR scene reconstruction", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Services/LidarScannerManager.swift"),
      "utf-8"
    );
    expect(content).toContain(".gravityAndHeading");
    expect(content).toContain(".meshWithClassification");
  });

  it("ApiClient.swift matches backend HTTP endpoints and multipart fields", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Services/ApiClient.swift"),
      "utf-8"
    );
    expect(content).toContain("/api/health");
    expect(content).toContain("/api/auth/login");
    expect(content).toContain("/api/auth/me");
    expect(content).toContain("/api/zones");
    expect(content).toContain('name=\\"metadata\\"');
    expect(content).toContain('name=\\"model\\"');
    expect(content).toContain("headingDeg");
    expect(content).toContain("horizontalAccuracyM");
  });

  it("ScanModels.swift defines expected DTO structs and mutable sync fields", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Models/ScanModels.swift"),
      "utf-8"
    );
    expect(content).toContain("struct CreateZoneMetadataPayload");
    expect(content).toContain("struct LocalScanRecord");
    expect(content).toContain("struct ConsolidatedMeshData");
    expect(content).toContain("headingDeg");
    expect(content).toContain("horizontalAccuracyM");
    expect(content).toContain("var remoteZoneId: String?");
    expect(content).toContain("var lastSyncError: String?");
  });

  it("project.yml disables signing and avoids paid entitlements", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/project.yml"),
      "utf-8"
    );
    expect(content).toContain('CODE_SIGNING_ALLOWED: "NO"');
    expect(content).toContain('CODE_SIGNING_REQUIRED: "NO"');
    for (const banned of [
      "aps-environment",
      "ICLOUD_SERVICES",
      "associated-domains",
      "application-groups",
    ]) {
      expect(content).not.toContain(banned);
    }
  });

  it("Info.plist declares camera, location, local network, AST exceptions and no paid entitlements", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Info.plist"),
      "utf-8"
    );
    expect(content).toContain("NSCameraUsageDescription");
    expect(content).toContain("NSLocationWhenInUseUsageDescription");
    expect(content).toContain("NSLocalNetworkUsageDescription");
    expect(content).toContain("NSAllowsArbitraryLoads");
    expect(content).not.toContain("NSAllowsLocalNetworking"); // iOS 10+: NSAllowsLocalNetworking disables NSAllowsArbitraryLoads, blocks Tailscale HTTP (100.64.0.0/10)
    for (const banned of [
      "aps-environment",
      "ICLOUD_SERVICES",
      "associated-domains",
      "application-groups",
    ]) {
      expect(content).not.toContain(banned);
    }
  });

  it(".github/workflows/ios-build.yml builds unsigned IPA on macos-15 with xcodegen", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, ".github/workflows/ios-build.yml"),
      "utf-8"
    );
    expect(content).toContain("macos-15");
    expect(content).toContain("xcodegen");
    expect(content).toContain("CODE_SIGNING_ALLOWED=NO");
    expect(content).toContain("LidarMapper-unsigned.ipa");
  });

  it("no Swift stored property uses = Self. in apps/ios/LidarMapper", () => {
    const repoRoot = path.resolve(REPO_ROOT, "apps/ios/LidarMapper");
    const swiftFiles: string[] = [];

    function collectFiles(dir: string) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          collectFiles(fullPath);
        } else if (entry.name.endsWith(".swift")) {
          swiftFiles.push(fullPath);
        }
      }
    }

    collectFiles(repoRoot);

    const propertyUseSelfRegex = /^\s*(?:@\w+\s+)*(?:private\s+|fileprivate\s+|internal\s+|public\s+)?(?:var|let)\s+[^=\n]*=\s*Self\./m;

    for (const filePath of swiftFiles) {
      const content = fs.readFileSync(filePath, "utf-8");
      const lines = content.split("\n");
      for (const line of lines) {
        expect(propertyUseSelfRegex.test(line), `Found = Self. in stored property in ${filePath}`).toBe(false);
      }
    }
  });

  it("LidarScannerManager.swift avoids assumingMemoryBound(to: SIMD3<Float>.self)", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Services/LidarScannerManager.swift"),
      "utf-8"
    );
    expect(content).not.toContain("assumingMemoryBound(to: SIMD3<Float>.self)");
  });

  it("project.yml excludes Info.plist from sources and sets GENERATE_INFOPLIST_FILE: NO", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/project.yml"),
      "utf-8"
    );
    expect(content).toContain("excludes: [Info.plist]");
    expect(content).toContain('GENERATE_INFOPLIST_FILE: "NO"');
  });

  it("ci-typescript.yml runs db:generate before typecheck", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, ".github/workflows/ci-typescript.yml"),
      "utf-8"
    );
    const dbGenerateIdx = content.indexOf("pnpm --filter @lidar-mapper/api db:generate");
    const typecheckIdx = content.indexOf("pnpm -r typecheck");
    expect(dbGenerateIdx, "db:generate should appear before typecheck").toBeGreaterThan(-1);
    expect(typecheckIdx, "typecheck should appear in the file").toBeGreaterThan(-1);
    expect(dbGenerateIdx < typecheckIdx, "db:generate should come before typecheck").toBe(true);
  });

  it("LowLightVisionCaptureManager.swift contains required Swift symbols", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Services/LowLightVisionCaptureManager.swift"),
      "utf-8"
    );
    expect(content).toContain(".gravityAndHeading");
    expect(content).toContain("setExposureModeCustom");
    expect(content).toContain("torchMode");
    expect(content).toContain("thermalState");
  });

  it("ApiClient.swift contains /api/zones/reconstruct and /reconstruction endpoints and preserves previous endpoints", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Services/ApiClient.swift"),
      "utf-8"
    );
    expect(content).toContain("/api/zones/reconstruct");
    expect(content).toContain("/reconstruction");
    expect(content).toContain("/api/health");
    expect(content).toContain("/api/auth/login");
    expect(content).toContain("/api/auth/me");
    expect(content).toContain("/api/zones");
  });

  it("ScanModels.swift defines CaptureMode RGB_VIO_IOS and VisionCaptureManifestPayload", () => {
    const content = fs.readFileSync(
      path.resolve(REPO_ROOT, "apps/ios/LidarMapper/Models/ScanModels.swift"),
      "utf-8"
    );
    expect(content).toContain("CaptureMode");
    expect(content).toContain("RGB_VIO_IOS");
    expect(content).toContain("VisionCaptureManifestPayload");
  });

  it("no Swift stored property uses = Self. in apps/ios/LidarMapper", () => {
    const repoRoot = path.resolve(REPO_ROOT, "apps/ios/LidarMapper");
    const swiftFiles: string[] = [];

    function collectFiles(dir: string) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          collectFiles(fullPath);
        } else if (entry.name.endsWith(".swift")) {
          swiftFiles.push(fullPath);
        }
      }
    }

    collectFiles(repoRoot);

    const propertyUseSelfRegex = /^\s*(?:@\w+\s+)*(?:private\s+|fileprivate\s+|internal\s+|public\s+)?(?:var|let)\s+[^=\n]*=\s*Self\./m;

    for (const filePath of swiftFiles) {
      const content = fs.readFileSync(filePath, "utf-8");
      const lines = content.split("\n");
      for (const line of lines) {
        expect(propertyUseSelfRegex.test(line), `Found = Self. in stored property in ${filePath}`).toBe(false);
      }
    }
  });

});
