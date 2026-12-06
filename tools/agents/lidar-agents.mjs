#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  loadCatalog,
  loadHealth,
  REPO_ROOT,
  resolveOpenCodeBin,
  ROLES,
  selectCandidates,
} from "./lib/catalog.mjs";
import { integrateJob, preflightJob, verifyWorkspace } from "./lib/lifecycle.mjs";
import { delegate, delegatePair, runJob } from "./lib/runner.mjs";
import { getJobDir, listJobs, readJob } from "./lib/workspace.mjs";

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function resolveTaskText(rawTask) {
  if (!rawTask || typeof rawTask !== "string") {
    throw new Error("--task es obligatorio");
  }
  if (rawTask.startsWith("@")) {
    const filePath = path.resolve(REPO_ROOT, rawTask.slice(1));
    return fs.readFileSync(filePath, "utf8");
  }
  return rawTask;
}

function parseCsvFiles(rawFiles) {
  if (!rawFiles || rawFiles === true) return [];
  return String(rawFiles)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function cmdDoctor() {
  const bin = resolveOpenCodeBin();
  const models = loadCatalog({ refresh: true });
  const byProvider = models.reduce((acc, m) => {
    acc[m.provider] = (acc[m.provider] ?? 0) + 1;
    return acc;
  }, {});

  const agentProfiles = ROLES.map((role) => {
    const filePath = path.join(REPO_ROOT, ".opencode", "agents", `lidar-${role}.md`);
    return {
      agent: `lidar-${role}`,
      exists: fs.existsSync(filePath),
    };
  });

  const missingProfiles = agentProfiles.filter((a) => !a.exists);
  const ok = models.length > 0 && missingProfiles.length === 0;

  console.log(
    JSON.stringify(
      {
        ok,
        opencodeBin: bin,
        zeroCostModelsTotal: models.length,
        byProvider,
        agentProfiles,
      },
      null,
      2
    )
  );
  if (!ok) process.exitCode = 1;
}

function cmdModels(flags) {
  const refresh = Boolean(flags.refresh);
  const image = Boolean(flags.image);
  const role = typeof flags.role === "string" ? flags.role : null;

  if (role) {
    const selected = selectCandidates(role, { image, refresh });
    console.log(JSON.stringify({ role, image, candidates: selected }, null, 2));
    return;
  }

  const all = loadCatalog({ refresh });
  const health = loadHealth().models ?? {};
  const list = all
    .filter((m) => !image || m.image)
    .map((m) => ({
      id: m.id,
      context: m.context,
      image: m.image,
      reasoning: m.reasoning,
      failures: health[m.id]?.failures ?? 0,
      lastError: health[m.id]?.lastError ?? null,
    }));
  console.log(JSON.stringify({ total: list.length, models: list }, null, 2));
}

async function cmdDelegate(flags) {
  const role = flags.role;
  const task = resolveTaskText(flags.task);
  const files = parseCsvFiles(flags.files);
  const attempts = flags.attempts ? Number(flags.attempts) : 3;
  const timeoutSec = flags.timeout ? Number(flags.timeout) : 240;
  const requestedModel = typeof flags.model === "string" ? flags.model : null;
  const background = Boolean(flags.background);

  const result = await delegate({
    role,
    task,
    files,
    attempts,
    timeoutSec,
    requestedModel,
    background,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!background && !["completed", "blocked_needs_decision"].includes(result.status)) {
    process.exitCode = 1;
  }
}

async function cmdPair(flags) {
  if (typeof flags.file !== "string") {
    throw new Error("pair requiere --file <ruta-orders.json>");
  }
  const abs = path.resolve(REPO_ROOT, flags.file);
  const orders = JSON.parse(fs.readFileSync(abs, "utf8"));
  const background = Boolean(flags.background);
  const attempts = flags.attempts ? Number(flags.attempts) : 3;
  const timeoutSec = flags.timeout ? Number(flags.timeout) : 240;

  const result = await delegatePair({ orders, attempts, timeoutSec, background });
  console.log(JSON.stringify(result, null, 2));
}

function cmdStatus(positionals, flags) {
  const jobId = positionals[1];
  if (!jobId) {
    const jobs = listJobs().map((j) => ({
      id: j.id,
      role: j.role,
      status: j.status,
      winningAttempt: j.winningAttempt,
      files: j.files,
      createdAt: j.createdAt,
    }));
    console.log(JSON.stringify({ total: jobs.length, jobs }, null, 2));
    return;
  }

  const job = readJob(jobId);
  if (!flags.full) {
    console.log(JSON.stringify(job, null, 2));
    return;
  }

  const jobDir = getJobDir(jobId);
  const attemptTag =
    job.winningAttempt ?? job.attempts[job.attempts.length - 1]?.attempt ?? null;
  let report = "";
  let diff = "";
  if (attemptTag) {
    const attemptDir = path.join(jobDir, "attempts", attemptTag);
    const reportPath = path.join(attemptDir, "report.md");
    const diffPath = path.join(attemptDir, "changes.diff");
    if (fs.existsSync(reportPath)) report = fs.readFileSync(reportPath, "utf8");
    if (fs.existsSync(diffPath)) diff = fs.readFileSync(diffPath, "utf8");
  }

  console.log(JSON.stringify({ job, attemptTag, report, diff }, null, 2));
}

async function cmdRunWorker(positionals, flags) {
  const jobId = positionals[1];
  if (!jobId) throw new Error("_run-worker requiere <jobId>");
  const attempts = flags.attempts ? Number(flags.attempts) : 3;
  const timeoutSec = flags.timeout ? Number(flags.timeout) : 240;
  const requestedModel = typeof flags.model === "string" ? flags.model : null;
  const result = await runJob({ jobId, attempts, timeoutSec, requestedModel });
  console.log(JSON.stringify(result, null, 2));
}

function printHelp() {
  console.log(`LidarMapper Agents CLI (3-Tier Orchestration)

Uso:
  node tools/agents/lidar-agents.mjs <comando> [opciones]

Comandos:
  doctor                               Verifica OpenCode, catálogo $0.00 y perfiles locales
  models [--refresh] [--role <rol>] [--image]
  delegate --role <rol> --task <texto|@fichero> [--files a,b] [--model id] [--attempts 3] [--timeout 240] [--background]
  pair --file <orders.json> [--background]
  status [jobId] [--full]              Lista jobs o muestra detalle + report.md + changes.diff
  preflight <jobId>                    Verifica hash/conflictos y alcance antes de integrar
  verify [--job <jobId>] [--suite quick|full]
  integrate <jobId>                    Aplica el intento ganador validado al repo vivo

Roles válidos: ${ROLES.join(", ")}`);
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (!cmd || cmd === "help" || flags.help) {
    printHelp();
    return;
  }

  switch (cmd) {
    case "doctor":
      cmdDoctor();
      break;
    case "models":
      cmdModels(flags);
      break;
    case "delegate":
      await cmdDelegate(flags);
      break;
    case "pair":
      await cmdPair(flags);
      break;
    case "status":
      cmdStatus(positionals, flags);
      break;
    case "preflight": {
      const jobId = positionals[1];
      if (!jobId) throw new Error("preflight requiere <jobId>");
      const res = preflightJob(jobId);
      console.log(JSON.stringify(res, null, 2));
      if (!res.passed) process.exitCode = 1;
      break;
    }
    case "verify": {
      const jobId = typeof flags.job === "string" ? flags.job : null;
      const suite = typeof flags.suite === "string" ? flags.suite : "quick";
      const res = verifyWorkspace({ jobId, suite });
      console.log(JSON.stringify(res, null, 2));
      if (!res.passed) process.exitCode = 1;
      break;
    }
    case "integrate": {
      const jobId = positionals[1];
      if (!jobId) throw new Error("integrate requiere <jobId>");
      const res = integrateJob(jobId);
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "_run-worker":
      await cmdRunWorker(positionals, flags);
      break;
    default:
      throw new Error(`Comando desconocido: ${cmd}`);
  }
}

main().catch((err) => {
  console.error(`[lidar-agents] Error: ${err.message}`);
  process.exit(1);
});
