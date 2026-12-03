#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const { spawn, spawnSync, execSync } = require("child_process");

const ROOT_DIR = __dirname;
const BACKEND_DIR = path.join(ROOT_DIR, "backend");

// Load root .env variables without external dependencies
function loadEnvFile(filePath) {
    if (!fs.existsSync(filePath)) return;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (!(key in process.env)) process.env[key] = val;
    }
}

loadEnvFile(path.join(ROOT_DIR, ".env"));
loadEnvFile(path.join(BACKEND_DIR, ".env"));

const NODE_PORT = Number(process.env.PORT || 3000);
const FASTAPI_PORT = Number(process.env.FASTAPI_PORT || 8000);
const PG_CONFIG = (() => {
    const fallbackPort = Number(process.env.POSTGRES_PORT || 5433);
    const fallbackUser = process.env.POSTGRES_USER || "mdi_user";
    const fallbackPassword = process.env.POSTGRES_PASSWORD || "mdi_password_local_dev";
    const fallbackDb = process.env.POSTGRES_DB || "mdi_db";
    const dbUrl = process.env.DATABASE_URL || "";
    try {
        if (dbUrl) {
            const normalized = dbUrl.replace(/^postgresql\+[a-z0-9_]+:\/\//i, "postgresql://");
            const parsed = new URL(normalized);
            return {
                port: Number(parsed.port || fallbackPort),
                user: decodeURIComponent(parsed.username || fallbackUser),
                password: decodeURIComponent(parsed.password || fallbackPassword),
                db: decodeURIComponent((parsed.pathname || "").replace(/^\//, "") || fallbackDb),
            };
        }
    } catch (_) { }
    return {
        port: fallbackPort,
        user: fallbackUser,
        password: fallbackPassword,
        db: fallbackDb,
    };
})();
const PG_PORT = PG_CONFIG.port;

const managedChildren = [];
let shuttingDown = false;

function log(tag, msg) {
    const ts = new Date().toTimeString().slice(0, 8);
    console.log(`[${ts}] [${tag}] ${msg}`);
}

function pipeStream(stream, tag, isErr = false) {
    if (!stream) return;
    let buf = "";
    stream.on("data", (chunk) => {
        buf += chunk.toString();
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        for (const line of lines) {
            if (line.trim()) (isErr ? console.error : console.log)(`[${tag}] ${line}`);
        }
    });
}

function isPortOpen(host, port, timeoutMs = 800) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(timeoutMs);
        socket.once("connect", () => finish(true));
        socket.once("timeout", () => finish(false));
        socket.once("error", () => finish(false));
        socket.connect(port, host);
    });
}

function checkHttpOk(url, timeoutMs = 1500) {
    return new Promise((resolve) => {
        const req = http.get(url, { timeout: timeoutMs }, (res) => {
            res.resume();
            resolve(res.statusCode >= 200 && res.statusCode < 400);
        });
        req.on("timeout", () => {
            req.destroy();
            resolve(false);
        });
        req.on("error", () => resolve(false));
    });
}

async function waitFor(checkFn, label, timeoutMs = 30000, intervalMs = 500) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await checkFn()) return true;
        await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out waiting for ${label} after ${timeoutMs / 1000}s`);
}

function resolveConfiguredPgData(defaultDataDir) {
    if (process.env.PGDATA && process.env.PGDATA.trim()) {
        const raw = process.env.PGDATA.trim();
        return path.isAbsolute(raw) ? raw : path.resolve(ROOT_DIR, raw);
    }
    const localCluster = path.join(ROOT_DIR, ".postgres_data");
    if (fs.existsSync(path.join(localCluster, "PG_VERSION"))) {
        return localCluster;
    }
    return defaultDataDir;
}

function findPostgresInstallation() {
    if (process.env.PG_CTL_PATH && fs.existsSync(process.env.PG_CTL_PATH)) {
        const binDir = path.dirname(process.env.PG_CTL_PATH);
        const pgIsReady = path.join(binDir, process.platform === "win32" ? "pg_isready.exe" : "pg_isready");
        const psqlBin = path.join(binDir, process.platform === "win32" ? "psql.exe" : "psql");
        return {
            pgCtl: process.env.PG_CTL_PATH,
            pgIsReady: fs.existsSync(pgIsReady) ? pgIsReady : null,
            psqlBin: fs.existsSync(psqlBin) ? psqlBin : null,
            pgData: resolveConfiguredPgData(path.join(path.dirname(binDir), "data")),
        };
    }

    const baseDirs = ["C:\\Program Files\\PostgreSQL", "C:\\Program Files (x86)\\PostgreSQL"];
    for (const base of baseDirs) {
        if (!fs.existsSync(base)) continue;
        const versions = fs.readdirSync(base).sort((a, b) => Number(b) - Number(a));
        for (const ver of versions) {
            const binDir = path.join(base, ver, "bin");
            const pgCtl = path.join(binDir, "pg_ctl.exe");
            const pgIsReady = path.join(binDir, "pg_isready.exe");
            const psqlBin = path.join(binDir, "psql.exe");
            const pgData = resolveConfiguredPgData(path.join(base, ver, "data"));
            if (fs.existsSync(pgCtl) && fs.existsSync(pgData)) {
                return {
                    pgCtl,
                    pgIsReady: fs.existsSync(pgIsReady) ? pgIsReady : null,
                    psqlBin: fs.existsSync(psqlBin) ? psqlBin : null,
                    pgData,
                };
            }
        }
    }

    try {
        const found = execSync(process.platform === "win32" ? "where pg_ctl" : "which pg_ctl", {
            stdio: ["ignore", "pipe", "ignore"],
        })
            .toString()
            .split(/\r?\n/)[0]
            .trim();
        if (found && fs.existsSync(found)) {
            const binDir = path.dirname(found);
            const pgIsReady = path.join(binDir, process.platform === "win32" ? "pg_isready.exe" : "pg_isready");
            const psqlBin = path.join(binDir, process.platform === "win32" ? "psql.exe" : "psql");
            return {
                pgCtl: found,
                pgIsReady: fs.existsSync(pgIsReady) ? pgIsReady : null,
                psqlBin: fs.existsSync(psqlBin) ? psqlBin : null,
                pgData: resolveConfiguredPgData(path.join(path.dirname(binDir), "data")),
            };
        }
    } catch (_) { }

    return null;
}

async function checkPostgresReady(pgIsReadyPath) {
    if (pgIsReadyPath && fs.existsSync(pgIsReadyPath)) {
        const res = spawnSync(
            pgIsReadyPath,
            ["-h", "127.0.0.1", "-p", String(PG_PORT), "-U", PG_CONFIG.user],
            { encoding: "utf8", windowsHide: true, timeout: 3000 }
        );
        return {
            ok: res.status === 0,
            status: res.status,
            output: `${res.stdout || ""} ${res.stderr || ""}`.trim(),
        };
    }
    const open = await isPortOpen("127.0.0.1", PG_PORT);
    return {
        ok: open,
        status: open ? 0 : 2,
        output: open ? "tcp_port_open" : "tcp_port_closed",
    };
}

function verifyPostgresAuth(psqlBinPath, pgDataHint) {
    if (!psqlBinPath || !fs.existsSync(psqlBinPath)) return;
    const res = spawnSync(
        psqlBinPath,
        [
            "-h", "127.0.0.1",
            "-p", String(PG_PORT),
            "-U", PG_CONFIG.user,
            "-d", PG_CONFIG.db,
            "-w",
            "-tAc", "SELECT 1"
        ],
        {
            env: { ...process.env, PGPASSWORD: PG_CONFIG.password },
            encoding: "utf8",
            windowsHide: true,
            timeout: 5000,
        }
    );

    if (res.status !== 0) {
        const detail = `${res.stderr || ""} ${res.stdout || ""}`.trim();
        const isAuthOrRoleErr =
            /password authentication failed|role .* does not exist|database .* does not exist|no pg_hba\.conf entry/i.test(
                detail
            );
        if (isAuthOrRoleErr) {
            throw new Error(
                `PostgreSQL authentication/database check failed on 127.0.0.1:${PG_PORT} ` +
                `for user "${PG_CONFIG.user}" / db "${PG_CONFIG.db}" (PGDATA=${pgDataHint || "unknown"}). ` +
                `Detail: ${detail}. Ensure no other PostgreSQL cluster is running on port ${PG_PORT} and PGDATA points to the project cluster.`
            );
        }
        throw new Error(`PostgreSQL connection check failed on 127.0.0.1:${PG_PORT}: ${detail || `exit ${res.status}`}`);
    }
}

async function ensurePostgres() {
    const install = findPostgresInstallation();
    const pgIsReadyPath = install?.pgIsReady || null;
    const psqlBinPath = install?.psqlBin || null;

    const initialCheck = await checkPostgresReady(pgIsReadyPath);
    if (initialCheck.ok) {
        log("POSTGRES", `Already running and accepting connections on 127.0.0.1:${PG_PORT} (${initialCheck.output || "pg_isready OK"})`);
        verifyPostgresAuth(psqlBinPath, install?.pgData);
        return;
    }

    log("POSTGRES", `Starting PostgreSQL on port ${PG_PORT}${install?.pgData ? ` (PGDATA=${install.pgData})` : ""}...`);

    if (install) {
        const logFile = path.join(BACKEND_DIR, "postgres-startup.log");
        const child = spawn(
            install.pgCtl,
            ["start", "-w", "-D", install.pgData, "-l", logFile, "-o", `-p ${PG_PORT}`],
            { detached: true, stdio: "ignore", windowsHide: true }
        );
        child.unref();
    } else if (process.platform === "win32") {
        try {
            execSync(
                'powershell -NoProfile -Command "Get-Service postgresql* | Where-Object {$_.Status -ne \'Running\'} | Start-Service"',
                { stdio: "ignore" }
            );
        } catch (err) {
            throw new Error(
                `PostgreSQL is not listening on ${PG_PORT} and pg_ctl.exe was not found. Set PG_CTL_PATH and PGDATA in .env.`
            );
        }
    }

    await waitFor(
        async () => {
            const probe = await checkPostgresReady(pgIsReadyPath);
            return probe.ok;
        },
        `PostgreSQL pg_isready (127.0.0.1:${PG_PORT})`,
        30000,
        500
    );
    verifyPostgresAuth(psqlBinPath, install?.pgData);
    log("POSTGRES", `Ready on 127.0.0.1:${PG_PORT} (pg_isready & auth verified)`);
}

async function ensureMongoIfLocal() {
    const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
    if (!mongoUri.includes("127.0.0.1") && !mongoUri.includes("localhost")) {
        log("MONGODB", "Using remote MongoDB URI from .env");
        return;
    }
    if (await isPortOpen("127.0.0.1", 27017)) {
        log("MONGODB", "Already running on 127.0.0.1:27017");
        return;
    }
    if (process.platform === "win32") {
        try {
            log("MONGODB", "Starting local MongoDB Windows service...");
            execSync('powershell -NoProfile -Command "Start-Service MongoDB"', { stdio: "ignore" });
            await waitFor(() => isPortOpen("127.0.0.1", 27017), "MongoDB (127.0.0.1:27017)", 15000);
            log("MONGODB", "Ready on 127.0.0.1:27017");
        } catch (_) {
            log("MONGODB", "Warning: Local port 27017 is not open; verify MongoDB is installed or check MONGO_URI.");
        }
    }
}

async function ensureFastAPI() {
    const healthUrl = `http://127.0.0.1:${FASTAPI_PORT}/api/v1/health`;
    if (await checkHttpOk(healthUrl)) {
        log("FASTAPI", `Already healthy on http://127.0.0.1:${FASTAPI_PORT}`);
        return;
    }

    const venvPython =
        process.platform === "win32"
            ? path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe")
            : path.join(BACKEND_DIR, ".venv", "bin", "python");
    const pythonBin = fs.existsSync(venvPython) ? venvPython : "python";

    log("FASTAPI", `Launching uvicorn on http://127.0.0.1:${FASTAPI_PORT}...`);
    const uv = spawn(
        pythonBin,
        ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(FASTAPI_PORT)],
        {
            cwd: BACKEND_DIR,
            env: { ...process.env, PYTHONUNBUFFERED: "1" },
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        }
    );

    managedChildren.push({ name: "FASTAPI", proc: uv });
    pipeStream(uv.stdout, "FASTAPI", false);
    pipeStream(uv.stderr, "FASTAPI", true);

    uv.on("exit", (code) => {
        if (!shuttingDown) {
            log("FASTAPI", `Exited unexpectedly with code ${code}`);
            shutdown(code || 1);
        }
    });

    await waitFor(() => checkHttpOk(healthUrl), `FastAPI (${healthUrl})`, 35000);
    log("FASTAPI", `Healthy on http://127.0.0.1:${FASTAPI_PORT}`);
}

async function ensureNodeApp() {
    const nodeUrl = `http://127.0.0.1:${NODE_PORT}`;
    if (await checkHttpOk(nodeUrl)) {
        log("NODE", `Already running on http://localhost:${NODE_PORT}`);
        return;
    }

    const outputCss = path.join(ROOT_DIR, "public", "output.css");
    if (!fs.existsSync(outputCss)) {
        log("BUILD", "Building Tailwind CSS bundle (public/output.css)...");
        execSync("npm run build:css", { cwd: ROOT_DIR, stdio: "inherit" });
    }

    log("NODE", `Launching server.js on http://localhost:${NODE_PORT}...`);
    const nodeProc = spawn(process.execPath, ["server.js"], {
        cwd: ROOT_DIR,
        env: { ...process.env, PORT: String(NODE_PORT) },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
    });

    managedChildren.push({ name: "NODE", proc: nodeProc });
    pipeStream(nodeProc.stdout, "NODE", false);
    pipeStream(nodeProc.stderr, "NODE", true);

    nodeProc.on("exit", (code) => {
        if (!shuttingDown) {
            log("NODE", `Exited unexpectedly with code ${code}`);
            shutdown(code || 1);
        }
    });

    await waitFor(() => checkHttpOk(nodeUrl), `Node.js (${nodeUrl})`, 25000);
    log("NODE", `Ready on http://localhost:${NODE_PORT}`);
}

function killProcessTree(proc) {
    if (!proc || !proc.pid) return;
    try {
        if (process.platform === "win32") {
            execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore" });
        } else {
            proc.kill("SIGTERM");
        }
    } catch (_) { }
}

function shutdown(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    log("SYSTEM", "Shutting down FastAPI and Node.js servers...");
    for (const item of managedChildren.reverse()) {
        killProcessTree(item.proc);
    }
    process.exit(exitCode);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

(async () => {
    try {
        await ensurePostgres();
        await ensureMongoIfLocal();
        await ensureFastAPI();
        await ensureNodeApp();

        console.log("\n========================================================");
        console.log("  AskMyNotes Multimodal Document Intelligence — READY");
        console.log("========================================================");
        console.log(`  Web App:         http://localhost:${NODE_PORT}`);
        console.log(`  Research Studio: http://localhost:${NODE_PORT}/research`);
        console.log(`  FastAPI Docs:    http://127.0.0.1:${FASTAPI_PORT}/docs`);
        console.log(`  PostgreSQL:      127.0.0.1:${PG_PORT}`);
        console.log("  Press Ctrl+C to stop Node.js and FastAPI cleanly.");
        console.log("========================================================\n");
    } catch (err) {
        console.error(`\n[STARTUP ERROR] ${err.message}`);
        shutdown(1);
    }
})();