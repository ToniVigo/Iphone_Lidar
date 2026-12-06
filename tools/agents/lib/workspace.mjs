import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { READ_ONLY_ROLES, REPO_ROOT, ROLES } from "./catalog.mjs";

export const JOBS_DIR = path.join(REPO_ROOT, ".local", "agent-jobs");

const EXCLUDED_DIRS = new Set([
  ".git",
  ".local",
  "node_modules",
  "dist",
  "build",
  ".vite",
  ".turbo",
  "docker-data",
  "storage",
  "uploads",
  "tmp",
  "DerivedData",
]);

const EXCLUDED_FILES = new Set([".DS_Store", "Thumbs.db"]);

function isExcludedEntry(relPosix, isDir) {
  const base = path.posix.basename(relPosix);
  if (isDir) {
    return EXCLUDED_DIRS.has(base);
  }
  if (EXCLUDED_FILES.has(base)) return true;
  if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) {
    return true;
  }
  return false;
}

export function normalizeRelPath(filePath) {
  return String(filePath).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

export function validateAssignedFiles(files, role) {
  if (!ROLES.includes(role)) {
    throw new Error(`Rol inválido: ${role}`);
  }
  if (!Array.isArray(files)) {
    throw new Error("files debe ser un array de rutas relativas");
  }
  if (READ_ONLY_ROLES.has(role)) {
    if (files.length > 0) {
      throw new Error(`El rol ${role} es de solo lectura y no acepta --files`);
    }
    return [];
  }
  if (files.length === 0) {
    throw new Error(`El rol constructor ${role} requiere --files con al menos una ruta exacta`);
  }

  const normalized = [];
  const seen = new Set();
  for (const raw of files) {
    const rel = normalizeRelPath(raw);
    if (!rel) throw new Error("Ruta vacía en --files");
    if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) {
      throw new Error(`Ruta absoluta no permitida en --files: ${raw}`);
    }
    if (/[*?[\]~]/.test(rel)) {
      throw new Error(`No se permiten comodines en --files (usa rutas exactas): ${raw}`);
    }
    const parts = rel.split("/");
    if (parts.some((p) => !p || p === "." || p === ".." || p.endsWith(" ") || p.endsWith("."))) {
      throw new Error(`Segmento de ruta inválido en --files: ${raw}`);
    }
    if (parts[0] === ".git" || parts[0] === ".local" || parts[0] === "node_modules") {
      throw new Error(`Ruta protegida no editable en --files: ${raw}`);
    }
    const base = parts[parts.length - 1];
    if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) {
      throw new Error(`No se permite asignar ficheros secretos .env: ${raw}`);
    }
    const key = rel.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(rel);
    }
  }
  return normalized;
}

export function assertDisjointFiles(orders) {
  const claimed = [];
  for (const order of orders) {
    const norm = validateAssignedFiles(order.files ?? [], order.role);
    for (const rel of norm) {
      const lower = rel.toLowerCase();
      for (const prev of claimed) {
        if (
          prev === lower ||
          lower.startsWith(prev + "/") ||
          prev.startsWith(lower + "/")
        ) {
          throw new Error(`Los encargos paralelos se solapan en la ruta: ${rel}`);
        }
      }
      claimed.push(lower);
    }
  }
}

export function sha256File(absPath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(absPath));
  return hash.digest("hex");
}

export function walkTreeHashes(rootDir) {
  const map = new Map();
  if (!fs.existsSync(rootDir)) return map;

  function visit(currentAbs, relPrefix) {
    const entries = fs.readdirSync(currentAbs, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (isExcludedEntry(rel, entry.isDirectory())) continue;
      const abs = path.join(currentAbs, entry.name);
      if (entry.isDirectory()) {
        visit(abs, rel);
      } else if (entry.isFile()) {
        map.set(rel, sha256File(abs));
      }
    }
  }

  visit(rootDir, "");
  return map;
}

export function copyCleanTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  function copyDir(curSrc, curDst, relPrefix) {
    const entries = fs.readdirSync(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (isExcludedEntry(rel, entry.isDirectory())) continue;
      const srcPath = path.join(curSrc, entry.name);
      const dstPath = path.join(curDst, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true });
        copyDir(srcPath, dstPath, rel);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  }
  copyDir(srcDir, dstDir, "");
}

function initBaselineGit(baselineDir) {
  execFileSync("git", ["-C", baselineDir, "init", "-q", "-b", "baseline"], {
    windowsHide: true,
  });
  execFileSync("git", ["-C", baselineDir, "add", "-A"], { windowsHide: true });
  execFileSync(
    "git",
    [
      "-C",
      baselineDir,
      "-c",
      "user.name=LidarAgents",
      "-c",
      "user.email=agents@local",
      "-c",
      "core.autocrlf=false",
      "commit",
      "-qm",
      "baseline",
      "--allow-empty",
    ],
    { windowsHide: true }
  );
}

function formatJobTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export function getJobDir(jobId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`JobId inválido: ${jobId}`);
  }
  return path.join(JOBS_DIR, jobId);
}

export function readJob(jobId) {
  const jobFile = path.join(getJobDir(jobId), "job.json");
  if (!fs.existsSync(jobFile)) {
    throw new Error(`No existe el job: ${jobId}`);
  }
  return JSON.parse(fs.readFileSync(jobFile, "utf8"));
}

export function saveJob(job) {
  const jobFile = path.join(getJobDir(job.id), "job.json");
  fs.mkdirSync(path.dirname(jobFile), { recursive: true });
  const tmp = `${jobFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(job, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, jobFile);
}

export function listJobs() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  const entries = fs.readdirSync(JOBS_DIR, { withFileTypes: true });
  const jobs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const jobFile = path.join(JOBS_DIR, entry.name, "job.json");
    if (!fs.existsSync(jobFile)) continue;
    try {
      jobs.push(JSON.parse(fs.readFileSync(jobFile, "utf8")));
    } catch {
      // ignore corrupted entry
    }
  }
  jobs.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return jobs;
}

export function createIsolatedJob({ role, task, files }) {
  const cleanFiles = validateAssignedFiles(files ?? [], role);
  const rand = crypto.randomBytes(3).toString("hex");
  const jobId = `${formatJobTimestamp()}-${role}-${rand}`;
  const jobDir = getJobDir(jobId);
  const baselineDir = path.join(jobDir, "baseline");

  fs.mkdirSync(jobDir, { recursive: true });
  copyCleanTree(REPO_ROOT, baselineDir);
  initBaselineGit(baselineDir);

  const hashes = walkTreeHashes(baselineDir);
  const assignedBaseline = {};
  for (const rel of cleanFiles) {
    const liveFile = path.join(REPO_ROOT, rel);
    if (fs.existsSync(liveFile) && fs.statSync(liveFile).isFile()) {
      assignedBaseline[rel] = { exists: true, sha256: sha256File(liveFile) };
    } else {
      assignedBaseline[rel] = { exists: false, sha256: null };
    }
  }

  const job = {
    id: jobId,
    role,
    task,
    files: cleanFiles,
    status: "queued",
    createdAt: new Date().toISOString(),
    baselineFileCount: hashes.size,
    assignedBaseline,
    attempts: [],
    winningAttempt: null,
    integratedAt: null,
  };
  saveJob(job);
  return { jobDir, baselineDir, job };
}

export function cloneBaselineToWorkspace(baselineDir, workspaceDir) {
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.cpSync(baselineDir, workspaceDir, { recursive: true });
}

export function collectWorkspaceChanges(baselineDir, workspaceDir, assignedFiles, role) {
  const baseHashes = walkTreeHashes(baselineDir);
  const workHashes = walkTreeHashes(workspaceDir);

  const added = [];
  const modified = [];
  const deleted = [];

  for (const [rel, hash] of workHashes.entries()) {
    if (!baseHashes.has(rel)) {
      added.push(rel);
    } else if (baseHashes.get(rel) !== hash) {
      modified.push(rel);
    }
  }
  for (const rel of baseHashes.keys()) {
    if (!workHashes.has(rel)) {
      deleted.push(rel);
    }
  }

  added.sort();
  modified.sort();
  deleted.sort();

  const touched = [...added, ...modified, ...deleted].sort();
  const allowedLower = new Set((assignedFiles ?? []).map((f) => f.toLowerCase()));
  const scopeViolations = READ_ONLY_ROLES.has(role)
    ? [...touched]
    : touched.filter((rel) => !allowedLower.has(rel.toLowerCase()));

  let diffText = "";
  try {
    execFileSync("git", ["-C", workspaceDir, "add", "-N", "--", "."], {
      windowsHide: true,
    });
    diffText = execFileSync(
      "git",
      ["-C", workspaceDir, "diff", "--no-ext-diff", "HEAD", "--", "."],
      { encoding: "utf8", maxBuffer: 15 * 1024 * 1024, windowsHide: true }
    );
  } catch (err) {
    diffText = `No se pudo generar changes.diff: ${err.message}`;
  }

  return { added, modified, deleted, touched, scopeViolations, diffText };
}
