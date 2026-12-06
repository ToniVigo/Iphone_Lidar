import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyError,
  READ_ONLY_ROLES,
  recordModelOutcome,
  REPO_ROOT,
  resolveOpenCodeBin,
  selectCandidates,
} from "./catalog.mjs";
import {
  assertDisjointFiles,
  cloneBaselineToWorkspace,
  collectWorkspaceChanges,
  createIsolatedJob,
  getJobDir,
  readJob,
  saveJob,
} from "./workspace.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = path.resolve(__dirname, "../lidar-agents.mjs");

export function assertNotInsideWorker() {
  if (process.env.LIDAR_WORKER === "1") {
    throw new Error("Un subagente aislado no puede invocar ni delegar otros subagentes.");
  }
}

export function pathFormsForPermission(workspaceDir, relFile) {
  const relPosix = relFile.replace(/\\/g, "/");
  const relWin = relPosix.replace(/\//g, "\\");
  const absPosix = workspaceDir.replace(/\\/g, "/").replace(/\/+$/, "") + "/" + relPosix;
  const absWin = absPosix.replace(/\//g, "\\");
  return [...new Set([relPosix, relWin, absPosix, absWin])];
}

export function buildWorkerEnv({ modelId, workspaceDir, attemptDir, workOrderPath, role, files }) {
  const workspacePosix = workspaceDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const attemptPosix = attemptDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const orderPosix = workOrderPath.replace(/\\/g, "/");

  const permissions = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    ...(role === "research" ? [{ action: "webfetch", resource: "*", effect: "allow" }] : []),
    { action: "shell", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
    { action: "question", resource: "*", effect: "deny" },
    { action: "browser", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "external_directory", resource: `${workspacePosix}/*`, effect: "allow" },
    { action: "external_directory", resource: `${attemptPosix}/*`, effect: "allow" },
    { action: "read", resource: `${attemptPosix}/*`, effect: "deny" },
    { action: "read", resource: `${workspacePosix}/*`, effect: "allow" },
    { action: "read", resource: orderPosix, effect: "allow" },
    { action: "read", resource: workOrderPath, effect: "allow" },
    { action: "read", resource: "*.env", effect: "deny" },
    { action: "read", resource: "*.env.*", effect: "deny" },
    { action: "read", resource: "*.env.example", effect: "allow" },
    { action: "edit", resource: "*", effect: "deny" },
  ];

  if (!READ_ONLY_ROLES.has(role)) {
    for (const rel of files) {
      for (const form of pathFormsForPermission(workspaceDir, rel)) {
        permissions.push({ action: "edit", resource: form, effect: "allow" });
      }
    }
  }

  const config = {
    $schema: "https://opencode.ai/config.json",
    model: modelId,
    agents: {
      title: { model: modelId },
      summary: { model: modelId },
      compaction: { model: modelId },
      [`lidar-${role}`]: {
        model: modelId,
        mode: "all",
        steps: READ_ONLY_ROLES.has(role) ? 24 : 48,
        permissions,
      },
    },
  };

  return {
    ...process.env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    LIDAR_WORKER: "1",
    NO_COLOR: "1",
  };
}

export function parseOpenCodeJsonl(stdout) {
  const answers = [];
  const errors = [];
  const toolErrors = [];
  let cost = 0;
  let steps = 0;
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };

  for (const line of (stdout || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== "object") continue;
    const part = ev.part ?? {};
    if (ev.type === "text" && typeof part.text === "string") {
      answers.push(part.text);
    }
    if (ev.type === "error" || part.type === "error") {
      errors.push(JSON.stringify(ev.error ?? part));
    }
    if (ev.type === "tool_use" && part.state?.status === "error") {
      toolErrors.push(String(part.state.error ?? ""));
    }
    if (ev.type === "step_finish") {
      steps += 1;
      cost += Number(part.cost ?? 0) || 0;
      const t = part.tokens;
      if (t && typeof t === "object") {
        tokens.input += Number(t.input ?? 0) || 0;
        tokens.output += Number(t.output ?? 0) || 0;
        tokens.reasoning += Number(t.reasoning ?? 0) || 0;
        tokens.cacheRead += Number(t.cache?.read ?? 0) || 0;
        tokens.cacheWrite += Number(t.cache?.write ?? 0) || 0;
      }
    }
  }

  return {
    answer: answers.join("\n").trim(),
    finalAnswer: (answers[answers.length - 1] ?? "").trim(),
    errors,
    toolErrors,
    cost,
    steps,
    tokens,
  };
}

function buildWorkOrderPrompt({ role, task, files, workspaceDir }) {
  const modeLine = READ_ONLY_ROLES.has(role)
    ? "Rol de SOLO LECTURA: no modifiques ningún archivo."
    : `Archivos permitidos para editar/crear: ${JSON.stringify(files)}`;

  return [
    `# Work Order — Especialista lidar-${role}`,
    "",
    "Eres un subagente gratuito subordinado del proyecto LidarMapper.",
    `Trabajas exclusivamente dentro de esta copia aislada: ${workspaceDir}`,
    modeLine,
    "",
    "## Reglas obligatorias",
    "- El shell está desactivado; el Modelo Asignado ejecutará compilaciones y pruebas después.",
    "- Usa únicamente las herramientas de lectura/búsqueda y edición sobre tus archivos asignados.",
    "- Mantén las convenciones del proyecto: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading == glTF == Three.js), y en iOS cero entitlements de pago.",
    "- Si un permiso bloquea una edición o falta una decisión de diseño, responde empezando con `BLOQUEADO:` y explica la duda exacta sin improvisar.",
    "- Al terminar, entrega un informe breve con: resumen, archivos tocados, supuestos y pruebas pendientes.",
    "",
    "## Encargo",
    task,
    "",
  ].join("\n");
}

function runProcessWithTimeout({ bin, args, cwd, env, timeoutSec }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        try {
          execFileSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
            windowsHide: true,
            stdio: "ignore",
          });
        } catch {
          child.kill("SIGKILL");
        }
      } else {
        child.kill("SIGKILL");
      }
    }, timeoutSec * 1000);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
  });
}

export async function runJob({
  jobId,
  attempts = 3,
  timeoutSec = 240,
  requestedModel = null,
}) {
  assertNotInsideWorker();
  const job = readJob(jobId);
  const jobDir = getJobDir(jobId);
  const baselineDir = path.join(jobDir, "baseline");
  const bin = resolveOpenCodeBin();

  job.status = "running";
  job.error = null;
  saveJob(job);

  const tried = new Set();
  const startIndex = job.attempts.length + 1;

  for (let i = 0; i < attempts; i += 1) {
    const attemptNum = startIndex + i;
    const attemptTag = String(attemptNum).padStart(2, "0");
    let pool;
    try {
      pool = selectCandidates(job.role, {
        requested: requestedModel,
        refresh: i === 0,
      }).filter((m) => !tried.has(m.id));
    } catch (err) {
      job.status = "models_exhausted";
      job.error = err.message;
      saveJob(job);
      return job;
    }

    if (pool.length === 0) {
      job.status = "models_exhausted";
      job.error = "No quedan modelos gratuitos sin intentar para este encargo.";
      saveJob(job);
      return job;
    }

    const selected = pool[0];
    tried.add(selected.id);

    const attemptDir = path.join(jobDir, "attempts", attemptTag);
    const workspaceDir = path.join(attemptDir, "workspace");
    const workOrderPath = path.join(attemptDir, "WORK_ORDER.md");

    fs.mkdirSync(attemptDir, { recursive: true });
    cloneBaselineToWorkspace(baselineDir, workspaceDir);
    fs.writeFileSync(
      workOrderPath,
      buildWorkOrderPrompt({
        role: job.role,
        task: job.task,
        files: job.files,
        workspaceDir,
      }),
      "utf8"
    );

    const env = buildWorkerEnv({
      modelId: selected.id,
      workspaceDir,
      attemptDir,
      workOrderPath,
      role: job.role,
      files: job.files,
    });

    const args = [
      "--standalone",
      "run",
      "Ejecuta el encargo definido en WORK_ORDER.md dentro de esta copia aislada.",
      "--archived",
      "--agent",
      `lidar-${job.role}`,
      "--model",
      selected.id,
      "--format",
      "json",
      "--title",
      `LidarMapper ${job.id}`,
      "--file",
      workOrderPath,
    ];

    const started = Date.now();
    const proc = await runProcessWithTimeout({
      bin,
      args,
      cwd: workspaceDir,
      env,
      timeoutSec,
    });
    const elapsedSec = (Date.now() - started) / 1000;

    fs.writeFileSync(path.join(attemptDir, "events.jsonl"), proc.stdout, "utf8");
    fs.writeFileSync(path.join(attemptDir, "stderr.log"), proc.stderr, "utf8");

    const parsed = parseOpenCodeJsonl(proc.stdout);
    const changes = collectWorkspaceChanges(baselineDir, workspaceDir, job.files, job.role);
    fs.writeFileSync(path.join(attemptDir, "changes.diff"), changes.diffText, "utf8");
    fs.writeFileSync(
      path.join(attemptDir, "report.md"),
      (parsed.finalAnswer || parsed.answer || "(Sin respuesta final del modelo)") + "\n",
      "utf8"
    );

    const record = {
      attempt: attemptTag,
      model: selected.id,
      elapsedSec: Number(elapsedSec.toFixed(2)),
      reportedCost: parsed.cost,
      steps: parsed.steps,
      tokens: parsed.tokens,
      touched: changes.touched,
      scopeViolations: changes.scopeViolations,
      error: null,
    };

    if (parsed.cost > 0) {
      record.error = `Violación de coste: el modelo reportó $${parsed.cost}`;
      recordModelOutcome(selected.id, false, elapsedSec, "pricing_violation", 86_400);
      job.attempts.push(record);
      job.status = "pricing_error";
      job.error = record.error;
      saveJob(job);
      return job;
    }

    let failureText = "";
    if (proc.timedOut) {
      failureText = `Timeout tras ${timeoutSec}s`;
    } else if (parsed.errors.length > 0) {
      failureText = parsed.errors.join("\n");
    } else if (proc.code !== 0 && !parsed.answer) {
      failureText = proc.stderr.slice(-1500) || `OpenCode salió con código ${proc.code}`;
    } else if (!parsed.answer) {
      failureText = "El modelo no devolvió respuesta textual.";
    } else if (changes.scopeViolations.length > 0) {
      failureText = `Violación de alcance fuera de --files: ${changes.scopeViolations.join(", ")}`;
    }

    if (failureText) {
      const { kind, cooldownSec } = classifyError(failureText);
      record.error = failureText.slice(-1500);
      recordModelOutcome(selected.id, false, elapsedSec, kind, cooldownSec);
      job.attempts.push(record);
      if (changes.scopeViolations.length > 0) {
        job.status = "scope_violation";
      }
      saveJob(job);
      continue;
    }

    recordModelOutcome(selected.id, true, elapsedSec);
    job.attempts.push(record);
    job.winningAttempt = attemptTag;

    const isBlocked = /\bBLOQUEADO\b/i.test(parsed.finalAnswer || parsed.answer);
    job.status = isBlocked ? "blocked_needs_decision" : "completed";
    saveJob(job);
    return job;
  }

  if (job.status === "running") {
    job.status = "failed";
    job.error = "Se agotaron los intentos configurados sin éxito.";
    saveJob(job);
  }
  return job;
}

export function spawnBackgroundWorker({ jobId, attempts = 3, timeoutSec = 240, requestedModel = null }) {
  assertNotInsideWorker();
  const jobDir = getJobDir(jobId);
  const logPath = path.join(jobDir, "background.log");
  const outFd = fs.openSync(logPath, "w");

  const args = [
    CLI_ENTRY,
    "_run-worker",
    jobId,
    "--attempts",
    String(attempts),
    "--timeout",
    String(timeoutSec),
  ];
  if (requestedModel) {
    args.push("--model", requestedModel);
  }

  const child = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ["ignore", outFd, outFd],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(outFd);

  const job = readJob(jobId);
  job.status = "running";
  job.pid = child.pid;
  saveJob(job);
  return { jobId, status: "running", pid: child.pid, directory: jobDir };
}

export async function delegate({
  role,
  task,
  files = [],
  attempts = 3,
  timeoutSec = 240,
  requestedModel = null,
  background = false,
}) {
  assertNotInsideWorker();
  const { job } = createIsolatedJob({ role, task, files });
  if (background) {
    return spawnBackgroundWorker({
      jobId: job.id,
      attempts,
      timeoutSec,
      requestedModel,
    });
  }
  return await runJob({
    jobId: job.id,
    attempts,
    timeoutSec,
    requestedModel,
  });
}

export async function delegatePair({
  orders,
  attempts = 3,
  timeoutSec = 240,
  background = false,
}) {
  assertNotInsideWorker();
  if (!Array.isArray(orders) || orders.length !== 2) {
    throw new Error("pair requiere exactamente 2 órdenes en el array JSON.");
  }
  assertDisjointFiles(orders);

  const jobs = orders.map((o) =>
    createIsolatedJob({
      role: o.role,
      task: o.task,
      files: o.files ?? [],
    }).job
  );

  if (background) {
    return jobs.map((j, idx) =>
      spawnBackgroundWorker({
        jobId: j.id,
        attempts: orders[idx].attempts ?? attempts,
        timeoutSec: orders[idx].timeoutSec ?? timeoutSec,
        requestedModel: orders[idx].model ?? null,
      })
    );
  }

  return await Promise.all(
    jobs.map((j, idx) =>
      runJob({
        jobId: j.id,
        attempts: orders[idx].attempts ?? attempts,
        timeoutSec: orders[idx].timeoutSec ?? timeoutSec,
        requestedModel: orders[idx].model ?? null,
      })
    )
  );
}
