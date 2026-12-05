const express = require("express");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const CLIENT_ID = process.env.CLIENT_ID || "b2b-client";
const CLIENT_SECRET = process.env.CLIENT_SECRET || "";
const TOKEN_ENDPOINT =
  process.env.TOKEN_ENDPOINT ||
  "http://keycloak:8080/realms/project/protocol/openid-connect/token";
const API_URL = process.env.API_URL || "http://backend:3000";

app.get("/", (req, res) => {
  res.type("text").send("B2B client\n/run\n");
});

app.get("/run", async (req, res) => {
  try {
    const tokenResponse = await getToken();
    const accessToken = tokenResponse.access_token;

    const [items, stats] = await Promise.all([
      callApi("/items", accessToken),
      callApi("/stats", accessToken)
    ]);

    res.json({
      token_payload: decodeJwt(accessToken),
      items,
      stats
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

async function getToken() {
  const body = new URLSearchParams();
  body.set("grant_type", "client_credentials");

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

function decodeJwt(token) {
  const payload = token.split(".")[1];

  if (!payload) {
    return null;
  }

  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`B2B client listening on ${PORT}`);
});
