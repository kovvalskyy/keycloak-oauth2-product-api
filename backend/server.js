const express = require("express");
const fs = require("fs");
const os = require("os");
const { createRemoteJWKSet, jwtVerify } = require("jose");
const { Pool } = require("pg");
const { createClient } = require("redis");

const PORT = Number(process.env.PORT || 3000);
const STATS_CACHE_KEY = "stats:items";
const STATS_CACHE_TTL_SECONDS = 10;
const REDIS_COMMAND_TIMEOUT_MS = 1000;
const KEYCLOAK_JWKS_URL =
  process.env.KEYCLOAK_JWKS_URL ||
  "http://keycloak:8080/realms/project/protocol/openid-connect/certs";
const KEYCLOAK_ISSUERS = (
  process.env.KEYCLOAK_ISSUERS ||
  "http://keycloak:8080/realms/project,http://localhost:8082/realms/project"
)
  .split(",")
  .map((issuer) => issuer.trim())
  .filter(Boolean);
const API_AUDIENCE = "products-api";
const jwks = createRemoteJWKSet(new URL(KEYCLOAK_JWKS_URL));

function readSecret(path, fallback = "") {
  try {
    return fs.readFileSync(path, "utf8").trim();
  } catch (error) {
    return fallback;
  }
}

const dbUser = readSecret(process.env.POSTGRES_USER_FILE || "/run/secrets/db_user");
const dbPassword = readSecret(process.env.POSTGRES_PASSWORD_FILE || "/run/secrets/db_password");

const pool = new Pool({
  host: process.env.POSTGRES_HOST || "postgres",
  port: Number(process.env.POSTGRES_PORT || 5432),
  database: process.env.POSTGRES_DB || "itemsdb",
  user: dbUser,
  password: dbPassword,
  connectionTimeoutMillis: 2000
});

pool.on("error", (error) => {
  console.error("PostgreSQL connection error:", error.message);
});

const redis = createClient({
  url: process.env.REDIS_URL || "redis://redis:6379",
  disableOfflineQueue: true,
  commandsQueueMaxLength: 100
});

redis.on("error", (error) => {
  console.error("Redis error:", error.message);
});

const app = express();
let requestCount = 0;
let server;
let skipStatsCacheUntil = 0;

app.use(express.json());
app.use((req, res, next) => {
  requestCount += 1;
  next();
});

app.get("/health", async (req, res) => {
  const result = {
    status: "ok",
    service: "backend",
    uptime: Math.round(process.uptime()),
    postgres: "ok",
    redis: "ok"
  };

  try {
    await pool.query("SELECT 1");
  } catch (error) {
    result.status = "error";
    result.postgres = "error";
  }

  if (await tryRedis("health check", () => redis.ping()) !== "PONG") {
    result.status = "error";
    result.redis = "error";
  }

  res.status(result.status === "ok" ? 200 : 503).json(result);
});

app.get("/items", requireRole("user", "admin"), async (req, res, next) => {
  try {
    const rows = await pool.query(
      "SELECT id, name, created_at FROM items ORDER BY id ASC"
    );
    res.json({ items: rows.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/items", requireRole("admin"), async (req, res, next) => {
  const name = String(req.body.name || "").trim();

  if (!name) {
    res.status(400).json({ error: "Field 'name' is required" });
    return;
  }

  try {
    const rows = await pool.query(
      "INSERT INTO items(name) VALUES($1) RETURNING id, name, created_at",
      [name]
    );
    await invalidateStatsCache();
    res.status(201).json(rows.rows[0]);
  } catch (error) {
    next(error);
  }
});

app.put("/items/:id", requireRole("admin"), async (req, res, next) => {
  const id = Number(req.params.id);
  const name = String(req.body.name || "").trim();

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid item id" });
    return;
  }

  if (!name) {
    res.status(400).json({ error: "Field 'name' is required" });
    return;
  }

  try {
    const result = await pool.query(
      "UPDATE items SET name = $1 WHERE id = $2 RETURNING id, name, created_at",
      [name, id]
    );

    if (result.rowCount === 0) {
      res.status(404).json({ error: "Item not found" });
      return;
    }

    await invalidateStatsCache();
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

app.delete("/items/:id", requireRole("admin"), async (req, res, next) => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid item id" });
    return;
  }

  try {
    const result = await pool.query(
      "DELETE FROM items WHERE id = $1 RETURNING id",
      [id]
    );

    if (result.rowCount === 0) {
      res.status(404).json({ error: "Item not found" });
      return;
    }

    await invalidateStatsCache();
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get("/stats", requireRole("user", "admin"), async (req, res, next) => {
  try {
    const cached = Date.now() >= skipStatsCacheUntil
      ? await tryRedis("read statistics", async () => {
        const value = await redis.get(STATS_CACHE_KEY);
        return value ? JSON.parse(value) : null;
      })
      : undefined;

    if (cached) {
      res.set("X-Cache", "HIT");
      res.json(cached);
      return;
    }

    const rows = await pool.query("SELECT COUNT(*)::int AS count FROM items");
    const stats = {
      itemsCount: rows.rows[0].count,
      generatedAt: new Date().toISOString(),
      requestCount,
      instance: process.env.INSTANCE_ID || os.hostname()
    };

    const saved = cached === null && Date.now() >= skipStatsCacheUntil
      ? await tryRedis("cache statistics", () => redis.setEx(STATS_CACHE_KEY, STATS_CACHE_TTL_SECONDS, JSON.stringify(stats)))
      : undefined;
    res.set("X-Cache", saved === "OK" ? "MISS" : "BYPASS");
    res.json(stats);
  } catch (error) {
    next(error);
  }
});

async function invalidateStatsCache() {
  const deleted = await tryRedis("invalidate statistics", () => redis.del(STATS_CACHE_KEY));
  if (deleted === undefined) {
    skipStatsCacheUntil = Date.now() + STATS_CACHE_TTL_SECONDS * 1000;
  }
}

async function tryRedis(operation, run) {
  let timer;
  try {
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Command timed out")), REDIS_COMMAND_TIMEOUT_MS);
    });
    return await Promise.race([timeout, run()]);
  } catch (error) {
    console.warn(`Redis ${operation}: ${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

function requireRole(...allowedRoles) {
  return async (req, res, next) => {
    const authorization = req.headers.authorization || "";
    const [scheme, token] = authorization.split(" ");

    if (scheme !== "Bearer" || !token) {
      res.status(401).json({ error: "missing_bearer_token" });
      return;
    }

    try {
      const result = await jwtVerify(token, jwks, {
        issuer: KEYCLOAK_ISSUERS,
        audience: API_AUDIENCE
      });

      const roles = getRoles(result.payload);
      const allowed = allowedRoles.some((role) => roles.includes(role));

      if (!allowed) {
        res.status(403).json({ error: "forbidden", required_roles: allowedRoles });
        return;
      }

      req.user = {
        subject: result.payload.sub,
        clientId: result.payload.azp || result.payload.client_id,
        username: result.payload.preferred_username,
        roles
      };

      next();
    } catch (error) {
      const reason = error.code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && error.claim === "iss"
        ? "invalid_issuer"
        : "invalid_token";
      res.status(401).json({ error: reason });
    }
  };
}

function getRoles(payload) {
  const roles = new Set(payload.realm_access?.roles || []);

  for (const access of Object.values(payload.resource_access || {})) {
    for (const role of access.roles || []) {
      roles.add(role);
    }
  }

  return Array.from(roles);
}

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ error: "Internal server error" });
});

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS items (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function start() {
  await redis.connect();
  await initDatabase();

  server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Backend listening on ${PORT}`);
  });
}

async function shutdown(signal) {
  console.log(`${signal} received, closing connections`);

  if (server) {
    server.close(async () => {
      await pool.end();
      if (redis.isOpen) {
        await redis.quit();
      }
      process.exit(0);
    });
  }

  setTimeout(() => {
    process.exit(1);
  }, 9000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

start().catch((error) => {
  console.error("Startup failed:", error);
  process.exit(1);
});
