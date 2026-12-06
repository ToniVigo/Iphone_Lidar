import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { buildApp } from "../src/app.js";
import { getConfig } from "../src/config.js";
import { prisma, seedAdminUser } from "../src/lib/prisma.js";
import { ensureBuckets } from "../src/lib/storage.js";
import { createSyntheticRoomGlb } from "./helpers/synthetic-glb.js";

let app: Awaited<ReturnType<typeof buildApp>>;
let baseUrl: string;
let token: string;
let adminEmail: string;
let zoneId: string;
let assetId: string;
let annotationId: string;
let attachmentId: string;
const pngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const pngBytes = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));

beforeAll(async () => {
  await ensureBuckets();
  const config = getConfig();
  adminEmail = config.ADMIN_EMAIL;
  await seedAdminUser(prisma, config);

  app = await buildApp();
  baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });

  // Login admin y obtener token
  const loginResp = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: config.ADMIN_EMAIL,
      password: config.ADMIN_PASSWORD,
    }),
  });
  const loginData = await loginResp.json();
  expect(loginResp.status).toBe(200);
  token = loginData.token;

  // Verificar me
  const meResp = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const meData = await meResp.json();
  expect(meResp.status).toBe(200);
  expect(meData.email).toBe(config.ADMIN_EMAIL.toLowerCase());
});

afterAll(async () => {
  // Limpiar zona de prueba por seguridad si fue creada
  if (zoneId) {
    try {
      await fetch(`${baseUrl}/api/zones/${zoneId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // Ignorar errores de limpieza
    }
  }
  await app.close();
  await prisma.$disconnect();
});

function apiUrl(path: string): string {
  return `${baseUrl}${path}`;
}

function authHeaders(t?: string | null) {
  if (t) return { Authorization: `Bearer ${t}` };
  return {};
}

describe("API E2E Integration", () => {
  describe("1. Health check", () => {
    it("GET /api/health should return 200 with status ok", async () => {
      const resp = await fetch(apiUrl("/api/health"));
      expect(resp.status).toBe(200);
      const body = await resp.json();
      expect(body.status).toBe("ok");
    });
  });

  describe("2. Auth login and me", () => {
    it("POST /api/auth/login with wrong password should return 401", async () => {
      const resp = await fetch(apiUrl("/api/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@test.com",
          password: "wrongpassword",
        }),
      });
      expect(resp.status).toBe(401);
    });

    it("GET /api/auth/me with Bearer token should return 200 and correct email", async () => {
      const resp = await fetch(apiUrl("/api/auth/me"), {
        headers: authHeaders(token),
      });
      expect(resp.status).toBe(200);
      const body = await resp.json();
      expect(body.email).toBe(adminEmail.toLowerCase());
    });
  });

  describe("3. Create zone with synthetic GLB", () => {
    it("POST /api/zones multipart should return 201 with GLB format, vertexCount 8, triangleCount 12, bounding box {x:4, y:2.5, z:3}", async () => {
      const glbBuffer = await createSyntheticRoomGlb({ width: 4, height: 2.5, depth: 3 });

      const fd = new FormData();
      fd.set("metadata", JSON.stringify({
        name: "Sala Principal",
        description: "Prueba E2E",
        latitude: 39.5696,
        longitude: 2.6502,
        headingDeg: 45,
      }));
      fd.set("model", new Blob([new Uint8Array(glbBuffer)], { type: "model/gltf-binary" }), "room.glb");

      const resp = await fetch(apiUrl("/api/zones"), {
        method: "POST",
        headers: authHeaders(token),
        body: fd,
      });

      expect(resp.status).toBe(201);
      const zone = await resp.json();

      expect(zone.primaryAsset.format).toBe("GLB");
      expect(zone.primaryAsset.vertexCount).toBe(8);
      expect(zone.primaryAsset.triangleCount).toBe(12);
      expect(zone.primaryAsset.boundingBox.size.x).toBeCloseTo(4);
      expect(zone.primaryAsset.boundingBox.size.y).toBeCloseTo(2.5);
      expect(zone.primaryAsset.boundingBox.size.z).toBeCloseTo(3);

      zoneId = zone.id;
      assetId = zone.primaryAsset.id;
    });
  });

  describe("4. Get asset file", () => {
    it("GET /api/assets/${assetId}/file with Authorization should return 200 and glTF header", async () => {
      const resp = await fetch(apiUrl(`/api/assets/${assetId}/file`), {
        headers: authHeaders(token),
      });
      expect(resp.status).toBe(200);
      const buffer = await resp.arrayBuffer();
      const firstFour = new Uint8Array(buffer, 0, 4);
      const header = String.fromCharCode(...firstFour);
      expect(header).toBe("glTF");
    });

    it("GET /api/assets/${assetId}/file?token=${token} without Authorization should also return 200 with glTF header", async () => {
      const resp = await fetch(`${apiUrl(`/api/assets/${assetId}/file`)}?token=${encodeURIComponent(token)}`, {
        headers: {},
      });
      expect(resp.status).toBe(200);
      const buffer = await resp.arrayBuffer();
      const firstFour = new Uint8Array(buffer, 0, 4);
      const header = String.fromCharCode(...firstFour);
      expect(header).toBe("glTF");
    });
  });

  describe("5. Measurements", () => {
    it("POST /api/zones/${zoneId}/measurements DISTANCE should return 201 with unit m and value close to 5", async () => {
      const resp = await fetch(apiUrl(`/api/zones/${zoneId}/measurements`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          type: "DISTANCE",
          label: "Diagonal",
          points: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 4 }],
        }),
      });
      expect(resp.status).toBe(201);
      const measurement = await resp.json();
      expect(measurement.unit).toBe("m");
      expect(measurement.value).toBeCloseTo(5);
    });

    it("POST /api/zones/${zoneId}/measurements AREA should return 201 with unit m2 and value close to 12", async () => {
      const resp = await fetch(apiUrl(`/api/zones/${zoneId}/measurements`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          type: "AREA",
          label: "Suelo",
          points: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }],
        }),
      });
      expect(resp.status).toBe(201);
      const measurement = await resp.json();
      expect(measurement.unit).toBe("m2");
      expect(measurement.value).toBeCloseTo(12);
    });
  });

  describe("6. Annotations and attachments", () => {
    it("POST /api/zones/${zoneId}/annotations should create annotation", async () => {
      const annotResp = await fetch(apiUrl(`/api/zones/${zoneId}/annotations`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: "Fisura pilar",
          category: "ISSUE",
          description: "Revisar",
          posX: 1.5,
          posY: 1.2,
          posZ: 2.0,
        }),
      });
      expect(annotResp.status).toBe(201);
      const annotData = await annotResp.json();
      annotationId = annotData.id;
    });

    it("POST /api/zones/${zoneId}/annotations/${annotationId}/attachments with PNG should return 201 with mimeType image/png", async () => {
      const fd = new FormData();
      fd.set("file", new Blob([pngBytes], { type: "image/png" }), "foto.png");

      const resp = await fetch(apiUrl(`/api/zones/${zoneId}/annotations/${annotationId}/attachments`), {
        method: "POST",
        headers: authHeaders(token),
        body: fd,
      });
      expect(resp.status).toBe(201);
      const attachment = await resp.json();
      expect(attachment.mimeType).toBe("image/png");
      attachmentId = attachment.id;
    });

    it("GET /api/attachments/${attachmentId}/file with Bearer token should return 200 with image/png content-type and identical bytes", async () => {
      const resp = await fetch(apiUrl(`/api/attachments/${attachmentId}/file`), {
        headers: authHeaders(token),
      });
      expect(resp.status).toBe(200);
      const contentType = resp.headers.get("content-type") || "";
      expect(contentType).toContain("image/png");

      const buffer = await resp.arrayBuffer();
      const firstBytes = new Uint8Array(buffer, 0, pngBytes.length);
      expect(Array.from(firstBytes)).toEqual(Array.from(pngBytes));
    });
  });

  describe("7. Zone delete", () => {
    it("DELETE /api/zones/${zoneId} should return 204", async () => {
      const resp = await fetch(apiUrl(`/api/zones/${zoneId}`), {
        method: "DELETE",
        headers: authHeaders(token),
      });
      expect(resp.status).toBe(204);
    });

    it("GET /api/zones/${zoneId} after delete should return 404", async () => {
      const resp = await fetch(apiUrl(`/api/zones/${zoneId}`), {
        headers: authHeaders(token),
      });
      expect(resp.status).toBe(404);
      zoneId = "";
    });
  });
});
