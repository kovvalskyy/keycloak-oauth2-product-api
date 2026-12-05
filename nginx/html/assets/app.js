const keycloakBase = "http://localhost:8082/realms/project";
const clientId = "spa-client";
const redirectUri = window.location.origin + "/";

Vue.createApp({
  data() {
    return {
      accessToken: sessionStorage.getItem("access_token"),
      healthOk: false,
      items: [],
      stats: {},
      cacheStatus: "-",
      name: "",
      editingId: null,
      editName: "",
      error: ""
    };
  },
  computed: {
    payload() {
      return this.accessToken ? decodeJwt(this.accessToken) : null;
    },
    roles() {
      return this.payload?.realm_access?.roles || [];
    },
    isAdmin() {
      return this.roles.includes("admin");
    },
    userLabel() {
      if (!this.payload) {
        return "Niezalogowany";
      }

      return `${this.payload.preferred_username || this.payload.sub} (${this.roles.join(", ")})`;
    },
    healthText() {
      return this.healthOk ? "OK" : "ERROR";
    }
  },
  async mounted() {
    await this.handleCallback();
    await this.refresh();
  },
  methods: {
    async handleCallback() {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      const state = params.get("state");

      if (!code) {
        return;
      }

      if (state !== sessionStorage.getItem("oauth_state")) {
        this.error = "Niepoprawny state";
        return;
      }

      const body = new URLSearchParams();
      body.set("grant_type", "authorization_code");
      body.set("client_id", clientId);
      body.set("code", code);
      body.set("redirect_uri", redirectUri);
      body.set("code_verifier", sessionStorage.getItem("code_verifier"));

      const response = await fetch(`${keycloakBase}/protocol/openid-connect/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body
      });
      const data = await response.json();

      if (!response.ok) {
        this.error = JSON.stringify(data);
        return;
      }

      sessionStorage.setItem("access_token", data.access_token);
      this.accessToken = data.access_token;
      window.history.replaceState({}, document.title, "/");
    },
    async startLogin() {
      const verifier = randomString();
      const challenge = await pkceChallenge(verifier);
      const state = randomString();

      sessionStorage.setItem("code_verifier", verifier);
      sessionStorage.setItem("oauth_state", state);

      const url = new URL(`${keycloakBase}/protocol/openid-connect/auth`);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", "openid profile email");
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", challenge);
      url.searchParams.set("code_challenge_method", "S256");

      window.location.href = url.toString();
    },
    logout() {
      sessionStorage.removeItem("access_token");
      this.accessToken = null;
      this.items = [];
      this.stats = {};
      this.cacheStatus = "-";
      this.error = "";
    },
    async refresh() {
      this.error = "";
      await this.loadHealth();

      if (!this.accessToken) {
        return;
      }

      try {
        await Promise.all([this.loadItems(), this.loadStats()]);
      } catch (error) {
        this.error = error.message;
      }
    },
    async loadHealth() {
      try {
        const response = await fetch("/health");
        this.healthOk = response.ok;
      } catch (error) {
        this.healthOk = false;
      }
    },
    async loadItems() {
      const data = await this.apiFetch("/api/items");
      this.items = data.items;
    },
    async loadStats() {
      const response = await this.apiFetch("/api/stats", {}, true);
      this.stats = await response.json();
      this.cacheStatus = response.headers.get("X-Cache") || "-";
    },
    async addItem() {
      const itemName = this.name.trim();

      if (!itemName || !this.isAdmin) {
        return;
      }

      await this.apiFetch("/api/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: itemName })
      });
      this.name = "";
      await this.refresh();
    },
    startEdit(item) {
      this.editingId = item.id;
      this.editName = item.name;
    },
    cancelEdit() {
      this.editingId = null;
      this.editName = "";
    },
    async saveEdit(id) {
      const itemName = this.editName.trim();

      if (!itemName) {
        return;
      }

      await this.apiFetch(`/api/items/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: itemName })
      });
      this.cancelEdit();
      await this.refresh();
    },
    async deleteItem(id) {
      await this.apiFetch(`/api/items/${id}`, { method: "DELETE" }, true);
      await this.refresh();
    },
    async apiFetch(path, options = {}, raw = false) {
      const headers = Object.assign({}, options.headers || {}, {
        Authorization: `Bearer ${this.accessToken}`
      });
      const response = await fetch(path, Object.assign({}, options, { headers }));

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`${response.status}: ${text}`);
      }

      return raw ? response : response.json();
    },
    formatDate(value) {
      return new Date(value).toLocaleString("pl-PL");
    }
  }
}).mount("#app");

function decodeJwt(token) {
  const payload = token.split(".")[1];
  return JSON.parse(base64urlDecode(payload));
}

function base64urlDecode(value) {
  let text = value.replace(/-/g, "+").replace(/_/g, "/");

  while (text.length % 4) {
    text += "=";
  }

  return atob(text);
}

async function pkceChallenge(verifier) {
  const bytes = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return base64url(new Uint8Array(digest));
}

function randomString() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

function base64url(bytes) {
  let text = "";

  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }

  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
