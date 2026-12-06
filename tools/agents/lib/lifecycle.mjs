import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { READ_ONLY_ROLES, REPO_ROOT } from "./catalog.mjs";
import {
  collectWorkspaceChanges,
  getJobDir,
  readJob,
  saveJob,
  sha256File,
} from "./workspace.mjs";

const FORBIDDEN_IOS_ENTITLEMENTS = [
  "aps-environment",
  "com.apple.developer.icloud-services",
  "com.apple.developer.icloud-container-identifiers",
  "com.apple.developer.ubiquity-container-identifiers",
  "com.apple.developer.associated-domains",
  "com.apple.security.application-groups",
];

export function preflightJob(jobId) {
  const job = readJob(jobId);
  const reasons = [];

  if (job.status !== "completed") {
    reasons.push(`Estado del job no apto para integrar: ${job.status}`);
  }
  if (!job.winningAttempt) {
    reasons.push("El job no tiene un intento ganador (winningAttempt)");
  }

  const attempt = job.attempts.find((a) => a.attempt === job.winningAttempt);
  if (!attempt) {
    reasons.push("No se encuentra el registro del intento ganador.");
  } else {
    if ((attempt.reportedCost ?? 0) > 0) {
      reasons.push(`Coste positivo detectado en intento ganador: $${attempt.reportedCost}`);
    }
    if ((attempt.scopeViolations ?? []).length > 0) {
      reasons.push(`Violaciones de alcance: ${attempt.scopeViolations.join(", ")}`);
    }
  }

  if (READ_ONLY_ROLES.has(job.role)) {
    reasons.push(`El rol ${job.role} es de solo lectura y no se integra sobre archivos.`);
  }

  const jobDir = getJobDir(jobId);
  const baselineDir = path.join(jobDir, "baseline");
  const workspaceDir = job.winningAttempt
    ? path.join(jobDir, "attempts", job.winningAttempt, "workspace")
    : null;

  const changes =
    workspaceDir && fs.existsSync(workspaceDir)
      ? collectWorkspaceChanges(baselineDir, workspaceDir, job.files, job.role)
      : { added: [], modified: [], deleted: [], touched: [], scopeViolations: [] };

  const conflicts = [];
  for (const rel of job.files ?? []) {
    const baselineInfo = job.assignedBaseline?.[rel];
    const livePath = path.join(REPO_ROOT, rel);
    const liveExists = fs.existsSync(livePath) && fs.statSync(livePath).isFile();

    if (!baselineInfo) {
      conflicts.push(`${rel}: falta registro de hash baseline`);
      continue;
    }
    if (baselineInfo.exists !== liveExists) {
      conflicts.push(`${rel}: existencia modificada en el repo vivo desde la creación del job`);
      continue;
    }
    if (liveExists) {
      const liveHash = sha256File(livePath);
      if (liveHash !== baselineInfo.sha256) {
        conflicts.push(`${rel}: modificado concurrentemente en el repo vivo`);
      }
    }
  }

  if (conflicts.length > 0) {
    reasons.push(...conflicts);
  }

  return {
    passed: reasons.length === 0,
    jobId: job.id,
    winningAttempt: job.winningAttempt,
    touched: changes.touched,
    added: changes.added,
    modified: changes.modified,
    deleted: changes.deleted,
    reasons,
  };
}

function collectFilesByPredicate(rootDir, predicate) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;
  function walk(dir, relPrefix) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.name === ".git" ||
        entry.name === "node_modules" ||
        entry.name === ".local" ||
        entry.name === "dist" ||
        entry.name === "build"
      ) {
        continue;
      }
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile() && predicate(rel, abs)) {
        results.push({ rel, abs });
      }
    }
  }
  walk(rootDir, "");
  return results;
}

function runCommandCheck(cmd, args, cwd) {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      shell: process.platform === "win32" && cmd.endsWith(".cmd") ? true : false,
    });
    return { ok: true, output: out.trim() };
  } catch (err) {
    return {
      ok: false,
      output: `${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.message}`.trim(),
    };
  }
}

export function verifyWorkspace({ jobId = null, suite = "quick" } = {}) {
  let targetDir = REPO_ROOT;
  let job = null;
  if (jobId) {
    job = readJob(jobId);
    if (!job.winningAttempt) {
      throw new Error(`El job ${jobId} no tiene intento ganador para verificar.`);
    }
    targetDir = path.join(getJobDir(jobId), "attempts", job.winningAttempt, "workspace");
  }

  const liveNodeModules = path.join(REPO_ROOT, "node_modules");
  const targetNodeModules = path.join(targetDir, "node_modules");
  const createdJunctions = [];

  if (jobId && fs.existsSync(liveNodeModules) && !fs.existsSync(targetNodeModules)) {
    fs.symlinkSync(liveNodeModules, targetNodeModules, "junction");
    createdJunctions.push(targetNodeModules);
  }
  if (jobId) {
    for (const parentFolder of ["packages", "apps"]) {
      const liveParent = path.join(REPO_ROOT, parentFolder);
      if (!fs.existsSync(liveParent)) continue;
      for (const entry of fs.readdirSync(liveParent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const livePkgNm = path.join(liveParent, entry.name, "node_modules");
        const targetPkgDir = path.join(targetDir, parentFolder, entry.name);
        const targetPkgNm = path.join(targetPkgDir, "node_modules");
        if (fs.existsSync(livePkgNm) && fs.existsSync(targetPkgDir) && !fs.existsSync(targetPkgNm)) {
          fs.symlinkSync(livePkgNm, targetPkgNm, "junction");
          createdJunctions.push(targetPkgNm);
        }
      }
    }
  }

  const checks = [];
  try {
    // 1. JSON syntax validation
    const jsonFiles = collectFilesByPredicate(targetDir, (rel) => {
      const base = path.posix.basename(rel);
      return base === "package.json" || /^tsconfig(\..+)?\.json$/.test(base);
    });
    const jsonErrors = [];
    for (const file of jsonFiles) {
      try {
        JSON.parse(fs.readFileSync(file.abs, "utf8"));
      } catch (err) {
        jsonErrors.push(`${file.rel}: ${err.message}`);
      }
    }
    checks.push({
      name: "json-syntax",
      passed: jsonErrors.length === 0,
      details: jsonErrors.length === 0 ? `${jsonFiles.length} JSON válidos` : jsonErrors.join("; "),
    });

    // 2. Node.js syntax check on tools/**/*.mjs
    const mjsFiles = collectFilesByPredicate(targetDir, (rel) => rel.startsWith("tools/") && rel.endsWith(".mjs"));
    const mjsErrors = [];
    for (const file of mjsFiles) {
      const res = runCommandCheck(process.execPath, ["--check", file.abs], targetDir);
      if (!res.ok) mjsErrors.push(`${file.rel}: ${res.output}`);
    }
    checks.push({
      name: "tools-mjs-syntax",
      passed: mjsErrors.length === 0,
      details: mjsErrors.length === 0 ? `${mjsFiles.length} scripts .mjs válidos` : mjsErrors.join("; "),
    });

    // 3. Free Apple ID iOS guard
    const iosFiles = collectFilesByPredicate(
      targetDir,
      (rel) => rel.startsWith("apps/ios/") && (rel.endsWith(".entitlements") || rel.endsWith("project.yml"))
    );
    const iosViolations = [];
    for (const file of iosFiles) {
      const content = fs.readFileSync(file.abs, "utf8");
      for (const forbidden of FORBIDDEN_IOS_ENTITLEMENTS) {
        if (content.includes(forbidden)) {
          iosViolations.push(`${file.rel} contiene entitlement de pago prohibido: ${forbidden}`);
        }
      }
    }
    checks.push({
      name: "ios-free-signing-guard",
      passed: iosViolations.length === 0,
      details:
        iosFiles.length === 0
          ? "Sin manifiestos iOS todavía"
          : iosViolations.length === 0
            ? `${iosFiles.length} manifiestos iOS conformes con Apple ID gratuito`
            : iosViolations.join("; "),
    });

    // 4. Workspace TypeScript/build checks when node_modules + workspace manifests exist
    const pkgTsconfigs = collectFilesByPredicate(targetDir, (rel) =>
      (rel.startsWith("packages/") || rel.startsWith("apps/")) && rel.endsWith("/tsconfig.json")
    ).filter((cfg) => {
      const pkgDir = path.dirname(cfg.abs);
      return collectFilesByPredicate(pkgDir, (r) => r.endsWith(".ts") || r.endsWith(".tsx")).length > 0;
    });

    if (pkgTsconfigs.length > 0 && fs.existsSync(targetNodeModules)) {
      if (jobId) {
        const tscBin = path.join(liveNodeModules, "typescript", "bin", "tsc");
        const tcErrors = [];
        for (const cfg of pkgTsconfigs) {
          const res = runCommandCheck(process.execPath, [tscBin, "-p", cfg.abs, "--noEmit"], targetDir);
          if (!res.ok) tcErrors.push(`${cfg.rel}: ${res.output.slice(-600)}`);
        }
        checks.push({
          name: "tsc-typecheck",
          passed: tcErrors.length === 0,
          details: tcErrors.length === 0 ? `${pkgTsconfigs.length} proyectos sin errores de tipos` : tcErrors.join(" | "),
        });
      } else {
        const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
        const tc = runCommandCheck(pnpmCmd, ["-r", "--if-present", "typecheck"], targetDir);
        checks.push({
          name: "pnpm-typecheck",
          passed: tc.ok,
          details: tc.ok ? "typecheck OK" : tc.output.slice(-1200),
        });

        if (suite === "full") {
          const tst = runCommandCheck(pnpmCmd, ["-r", "--if-present", "test"], targetDir);
          checks.push({
            name: "pnpm-test",
            passed: tst.ok,
            details: tst.ok ? "test OK" : tst.output.slice(-1200),
          });
          const bld = runCommandCheck(pnpmCmd, ["-r", "--if-present", "build"], targetDir);
          checks.push({
            name: "pnpm-build",
            passed: bld.ok,
            details: bld.ok ? "build OK" : bld.output.slice(-1200),
          });
        }
      }
    }
  } finally {
    for (const jPath of createdJunctions) {
      if (fs.existsSync(jPath)) {
        fs.rmSync(jPath, { recursive: true, force: true });
      }
    }
  }

  const report = {
    passed: checks.every((c) => c.passed),
    suite,
    targetDir,
    jobId: jobId ?? null,
    checkedAt: new Date().toISOString(),
    checks,
  };

  if (job) {
    const jobDir = getJobDir(job.id);
    fs.writeFileSync(
      path.join(jobDir, "verification.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8"
    );
    job.verification = { passed: report.passed, suite, checkedAt: report.checkedAt };
    saveJob(job);
  }

  return report;
}

export function integrateJob(jobId) {
  const preflight = preflightJob(jobId);
  if (!preflight.passed) {
    throw new Error(`Preflight falló para ${jobId}: ${preflight.reasons.join(" | ")}`);
  }

  const job = readJob(jobId);
  const workspaceDir = path.join(
    getJobDir(jobId),
    "attempts",
    job.winningAttempt,
    "workspace"
  );

  for (const rel of [...preflight.added, ...preflight.modified]) {
    const src = path.join(workspaceDir, rel);
    const dst = path.join(REPO_ROOT, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    if (sha256File(src) !== sha256File(dst)) {
      throw new Error(`Error de verificación SHA-256 tras integrar ${rel}`);
    }
  }

  for (const rel of preflight.deleted) {
    const dst = path.join(REPO_ROOT, rel);
    if (fs.existsSync(dst)) {
      fs.rmSync(dst);
    }
  }

  job.status = "integrated";
  job.integratedAt = new Date().toISOString();
  saveJob(job);

  return {
    integrated: true,
    jobId: job.id,
    winningAttempt: job.winningAttempt,
    added: preflight.added,
    modified: preflight.modified,
    deleted: preflight.deleted,
  };
}
