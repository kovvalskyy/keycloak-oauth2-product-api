const crypto = require("crypto");
const express = require("express");

const app = express();
const sessions = new Map();

const PORT = Number(process.env.PORT || 3000);
const CLIENT_ID = process.env.CLIENT_ID || "ssr-client";
const CLIENT_SECRET = process.env.CLIENT_SECRET || "";
const REDIRECT_URI = process.env.REDIRECT_URI || "http://localhost:3001/callback";
const AUTH_ENDPOINT =
  process.env.AUTH_ENDPOINT ||
  "http://localhost:8082/realms/project/protocol/openid-connect/auth";
const TOKEN_ENDPOINT =
  process.env.TOKEN_ENDPOINT ||
  "http://keycloak:8080/realms/project/protocol/openid-connect/token";
const API_URL = process.env.API_URL || "http://backend:3000";

app.use((req, res, next) => {
  const cookies = parseCookies(req.headers.cookie || "");
  let sid = cookies.ssr_sid;

  if (!sid || !sessions.has(sid)) {
    sid = randomId();
    sessions.set(sid, {});
    res.setHeader("Set-Cookie", `ssr_sid=${sid}; HttpOnly; SameSite=Lax; Path=/`);
  }

  req.session = sessions.get(sid);
  next();
});

app.get("/", async (req, res) => {
  if (!req.session.accessToken) {
    res.send(page("SSR client", '<a href="/login">Zaloguj przez Keycloak</a>'));
    return;
  }

  try {
    const [items, stats] = await Promise.all([
      callApi("/items", req.session.accessToken),
      callApi("/stats", req.session.accessToken)
    ]);

    res.send(page("SSR client", `
      <p>Zalogowano jako: ${escapeHtml(req.session.username || "")}</p>
      <p><a href="/logout">Wyloguj</a></p>
      <h2>Produkty</h2>
      <pre>${escapeHtml(JSON.stringify(items, null, 2))}</pre>
      <h2>Statystyki</h2>
      <pre>${escapeHtml(JSON.stringify(stats, null, 2))}</pre>
    `));
  } catch (error) {
    res.status(500).send(page("Blad", `<pre>${escapeHtml(error.message)}</pre>`));
  }
});

app.get("/login", (req, res) => {
  const state = randomId();
  req.session.state = state;

  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("scope", "openid profile email");
  url.searchParams.set("state", state);

  res.redirect(url.toString());
});

app.get("/callback", async (req, res) => {
  const { code, state } = req.query;
  if (typeof code !== "string" || !code || !req.session.state || state !== req.session.state) {
    res.status(400).send("Invalid callback");
    return;
  }

  delete req.session.state;
  try {
    const tokenResponse = await exchangeCode(code);
    req.session.accessToken = tokenResponse.access_token;
    req.session.username = decodeJwt(tokenResponse.access_token)?.preferred_username;
    res.redirect("/");
  } catch (error) {
    res.status(500).send(page("Blad logowania", `<pre>${escapeHtml(error.message)}</pre>`));
  }
});

app.get("/logout", (req, res) => {
  req.session.accessToken = null;
  res.redirect("/");
});

async function exchangeCode(code) {
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", code);
  body.set("redirect_uri", REDIRECT_URI);

  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body
  });

  return readJsonOrThrow(response);
}

async function callApi(path, token) {
  const response = await fetch(`${API_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });

  return readJsonOrThrow(response);
}

async function readJsonOrThrow(response) {
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};

  if (!response.ok) {
    throw new Error(`${response.status}: ${JSON.stringify(data)}`);
  }

  return data;
}

function parseCookies(header) {
  return header.split(";").reduce((cookies, part) => {
    const [name, ...valueParts] = part.trim().split("=");

    if (name) {
      cookies[name] = decodeURIComponent(valueParts.join("="));
    }

    return cookies;
  }, {});
}

function decodeJwt(token) {
  const payload = token.split(".")[1];

  if (!payload) {
    return null;
  }

  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function randomId() {
  return crypto.randomBytes(24).toString("hex");
}

function page(title, body) {
  return `<!doctype html>
<html lang="pl">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: Arial, sans-serif; max-width: 900px; margin: 30px auto; padding: 0 16px; }
    pre { background: #f4f6f8; padding: 12px; overflow: auto; }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  ${body}
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`SSR client listening on ${PORT}`);
});
