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
  "apps/ios/LidarMapper/Services/OfflineScanStore.swift",
  "apps/ios/LidarMapper/Views/ScannerView.swift",
  "apps/ios/LidarMapper/Views/ScanLibraryView.swift",
  "apps/ios/LidarMapper/Views/ServerSettingsView.swift",
];

function stripLineComments(source: string): string {
  return source
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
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
    expect(content).toContain("NSAllowsLocalNetworking");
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
});
