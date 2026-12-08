import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const STATE_DIR = path.join(REPO_ROOT, ".local", "agent-state");
export const CATALOG_PATH = path.join(STATE_DIR, "catalog.json");
export const HEALTH_PATH = path.join(STATE_DIR, "health.json");

export const ROUTED_PROVIDERS = ["opencode", "nvidia"];
export const ROLES = ["backend", "web3d", "ios", "qa", "research", "review"];
export const READ_ONLY_ROLES = new Set(["research", "review"]);

const CATALOG_TTL_MS = 300_000;
const CATALOG_VERSION = 1;

export const PREFERENCES = {
  backend: [
    "opencode/iceman-free",
    "nvidia/poolside/laguna-xs-2.1",
    "opencode/deepseek-v4.1-flash-free",
    "opencode/nemotron-3.5-lightning-free",
    "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
    "opencode/seaglass-alpha-free",
  ],
  web3d: [
    "opencode/iceman-free",
    "opencode/nemotron-3.5-super-vl-free",
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "opencode/deepseek-v4.1-flash-free",
    "opencode/mimo-v2.6-flash-free",
    "opencode/tinsel-alpha-free",
  ],
  ios: [
    "opencode/iceman-free",
    "nvidia/poolside/laguna-xs-2.1",
    "opencode/deepseek-v4.1-flash-free",
    "nvidia/mistralai/mistral-large-4-1t-a52b",
    "opencode/flint-40b-free",
  ],
  qa: [
    "opencode/nemotron-3.5-lightning-free",
    "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
    "opencode/iceman-free",
    "opencode/deepseek-v4.1-flash-free",
    "opencode/flint-40b-free",
  ],
  research: [
    "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
    "opencode/iceman-free",
    "opencode/seaglass-alpha-free",
    "opencode/hy4-flash-free",
  ],
  review: [
    "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
    "opencode/iceman-free",
    "nvidia/mistralai/mistral-large-4-1t-a52b",
    "opencode/seaglass-alpha-free",
  ],
};

export function resolveOpenCodeBin() {
  const candidates = [
    process.env.OPENCODE_BIN,
    process.env.APPDATA
      ? path.join(process.env.APPDATA, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe")
      : null,
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe")
      : null,
    "D:\\npm-global\\node_modules\\@opencode\\cli\\bin\\opencode.exe",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "opencode";
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function isZeroCostTier(tier) {
  if (!tier || typeof tier !== "object") return false;
  if (tier.input !== 0 || tier.output !== 0) return false;
  if (!tier.cache || typeof tier.cache !== "object") return false;
  return tier.cache.read === 0 && tier.cache.write === 0;
}

export function filterZeroCostModels(rawList) {
  if (!Array.isArray(rawList)) {
    throw new Error("Respuesta del catálogo V2 sin lista 'data' válida");
  }
  const models = [];
  for (const m of rawList) {
    if (!m || typeof m !== "object") continue;
    const provider = m.providerID;
    const modelId = m.id;
    if (!ROUTED_PROVIDERS.includes(provider)) continue;
    if (typeof modelId !== "string" || !modelId || /[\s#]/.test(modelId)) continue;
    if (m.enabled !== true || m.status !== "active") continue;
    if ((m.type ?? "chat") !== "chat") continue;
    if (!Array.isArray(m.cost) || m.cost.length === 0 || !m.cost.every(isZeroCostTier)) {
      continue;
    }
    const caps = m.capabilities;
    if (!caps || typeof caps !== "object" || caps.tools !== true) continue;
    if (!Array.isArray(caps.input) || !caps.input.includes("text")) continue;
    if (!Array.isArray(caps.output) || !caps.output.includes("text")) continue;
    const context = m.limit?.context ?? 0;
    if (typeof context !== "number" || !Number.isFinite(context) || context <= 0) {
      continue;
    }

    models.push({
      id: `${provider}/${modelId}`,
      name: typeof m.name === "string" ? m.name : modelId,
      provider,
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      context,
      image: caps.input.includes("image"),
      reasoning: caps.reasoning?.supported === true,
    });
  }

  if (models.length === 0) {
    throw new Error(
      "El catálogo de OpenCode no contiene modelos $0.00 activos con herramientas en opencode/nvidia"
    );
  }
  return models;
}

export function loadCatalog({ refresh = false } = {}) {
  const cached = readJsonSafe(CATALOG_PATH, null);
  if (
    !refresh &&
    cached &&
    cached.version === CATALOG_VERSION &&
    Array.isArray(cached.models) &&
    Date.now() - (cached.updatedAt ?? 0) < CATALOG_TTL_MS
  ) {
    return cached.models;
  }

  const bin = resolveOpenCodeBin();
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const stdout = execFileSync(bin, ["api", "get", "/api/model"], {
        encoding: "utf8",
        maxBuffer: 25 * 1024 * 1024,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout);
      const models = filterZeroCostModels(parsed?.data);
      writeJsonAtomic(CATALOG_PATH, {
        version: CATALOG_VERSION,
        providers: ROUTED_PROVIDERS,
        updatedAt: Date.now(),
        models,
      });
      return models;
    } catch (err) {
      lastError = err;
    }
  }

  if (cached && cached.version === CATALOG_VERSION && Array.isArray(cached.models) && cached.models.length > 0) {
    return cached.models;
  }
  throw lastError;
}

export function loadHealth() {
  return readJsonSafe(HEALTH_PATH, { models: {} });
}

export function recordModelOutcome(modelId, ok, elapsedSec, errorKind = null, cooldownSec = 0) {
  const health = loadHealth();
  const prev = health.models[modelId] ?? {
    successes: 0,
    failures: 0,
    lastError: null,
    retryAt: 0,
    avgElapsedSec: null,
  };

  const next = { ...prev };
  if (ok) {
    next.successes += 1;
    next.lastError = null;
    next.retryAt = 0;
    next.avgElapsedSec =
      prev.avgElapsedSec == null
        ? Number(elapsedSec.toFixed(2))
        : Number(((prev.avgElapsedSec * 0.7) + elapsedSec * 0.3).toFixed(2));
  } else {
    next.failures += 1;
    next.lastError = errorKind ?? "error";
    next.retryAt = cooldownSec > 0 ? Date.now() + cooldownSec * 1000 : 0;
  }

  health.models[modelId] = next;
  health.updatedAt = Date.now();
  writeJsonAtomic(HEALTH_PATH, health);
}

export function classifyError(errorText) {
  const text = (errorText || "").toLowerCase();
  if (text.includes("pricing") || text.includes("cost")) {
    return { kind: "pricing_violation", cooldownSec: 86_400 };
  }
  if (text.includes("rate") || text.includes("429") || text.includes("quota") || text.includes("limit")) {
    return { kind: "rate_limit", cooldownSec: 300 };
  }
  if (text.includes("timeout")) {
    return { kind: "timeout", cooldownSec: 120 };
  }
  if (text.includes("unauthorized") || text.includes("401") || text.includes("403") || text.includes("auth")) {
    return { kind: "auth_error", cooldownSec: 900 };
  }
  return { kind: "execution_error", cooldownSec: 90 };
}

function interleaveByProvider(sortedModels) {
  const queues = new Map();
  for (const m of sortedModels) {
    if (!queues.has(m.provider)) queues.set(m.provider, []);
    queues.get(m.provider).push(m);
  }
  const result = [];
  let added = true;
  while (added) {
    added = false;
    for (const q of queues.values()) {
      if (q.length > 0) {
        result.push(q.shift());
        added = true;
      }
    }
  }
  return result;
}

export function selectCandidates(role, { image = false, requested = null, refresh = false } = {}) {
  if (!ROLES.includes(role)) {
    throw new Error(`Rol desconocido: ${role}. Válidos: ${ROLES.join(", ")}`);
  }

  const all = loadCatalog({ refresh });
  const health = loadHealth().models ?? {};
  const now = Date.now();

  let pool = all.filter((m) => !image || m.image);
  if (requested) {
    const exact = pool.filter((m) => m.id === requested);
    if (exact.length === 0) {
      throw new Error(
        `El modelo solicitado "${requested}" no está activo o no cumple coste $0.00 en opencode/nvidia.`
      );
    }
    return exact;
  }

  pool = pool.filter((m) => (health[m.id]?.retryAt ?? 0) <= now);
  if (pool.length === 0) {
    throw new Error(
      "Todos los modelos gratuitos en opencode/nvidia están temporalmente en cooldown."
    );
  }

  const prefs = PREFERENCES[role] ?? [];
  const rankOf = (id) => {
    const idx = prefs.indexOf(id);
    return idx === -1 ? prefs.length : idx;
  };

  const healthy = [];
  const errored = [];
  for (const m of pool) {
    if (health[m.id]?.lastError) errored.push(m);
    else healthy.push(m);
  }

  const comparator = (a, b) => {
    const ra = rankOf(a.id);
    const rb = rankOf(b.id);
    if (ra !== rb) return ra - rb;
    const fa = health[a.id]?.failures ?? 0;
    const fb = health[b.id]?.failures ?? 0;
    if (fa !== fb) return fa - fb;
    if (b.context !== a.context) return b.context - a.context;
    return a.id.localeCompare(b.id);
  };

  healthy.sort(comparator);
  errored.sort(comparator);

  return [...interleaveByProvider(healthy), ...interleaveByProvider(errored)];
}
