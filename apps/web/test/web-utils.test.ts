import { describe, it, expect } from "vitest";
import {
  resolveApiBaseUrl,
  resolveAuthenticatedMediaUrl,
} from "../src/lib/api";

describe("resolveApiBaseUrl", () => {
  it("returns empty string for undefined", () => {
    expect(resolveApiBaseUrl(undefined)).toBe("");
  });

  it("returns empty string for empty string", () => {
    expect(resolveApiBaseUrl("")).toBe("");
  });

  it("returns empty string for whitespace-only string", () => {
    expect(resolveApiBaseUrl("   ")).toBe("");
  });

  it("http://localhost:3000/ with locationObj localhost returns http://localhost:3000", () => {
    const locationObj = { protocol: "http:", hostname: "localhost" };
    expect(resolveApiBaseUrl("http://localhost:3000/", locationObj)).toBe(
      "http://localhost:3000"
    );
  });

  it("http://localhost:3000 from IP LAN 192.168.1.40 returns http://192.168.1.40:3000", () => {
    const locationObj = { protocol: "http:", hostname: "192.168.1.40" };
    expect(
      resolveApiBaseUrl("http://localhost:3000", locationObj)
    ).toBe("http://192.168.1.40:3000");
  });

  it("http://127.0.0.1:3000 from Tailscale 100.88.1.12 returns http://100.88.1.12:3000", () => {
    const locationObj = { protocol: "http:", hostname: "100.88.1.12" };
    expect(
      resolveApiBaseUrl("http://127.0.0.1:3000", locationObj)
    ).toBe("http://100.88.1.12:3000");
  });

  it("https://lidar.mi-dominio.ts.net/ from 192.168.1.40 preserves the URL", () => {
    const locationObj = { protocol: "http:", hostname: "192.168.1.40" };
    expect(
      resolveApiBaseUrl("https://lidar.mi-dominio.ts.net/", locationObj)
    ).toBe("https://lidar.mi-dominio.ts.net");
  });
});

describe("resolveAuthenticatedMediaUrl", () => {
  it("does not add ?token= when token is null", () => {
    expect(resolveAuthenticatedMediaUrl("/api/assets/1/file", null)).toBe(
      "/api/assets/1/file"
    );
  });

  it("adds ?token=abc.123 when token is abc.123", () => {
    expect(resolveAuthenticatedMediaUrl("/api/assets/1/file", "abc.123")).toBe(
      "/api/assets/1/file?token=abc.123"
    );
  });

  it("uses &token= when URL already has query string", () => {
    expect(
      resolveAuthenticatedMediaUrl("/api/assets/1/file?v=2", "special@token")
    ).toBe("/api/assets/1/file?v=2&token=special%40token");
  });
});
