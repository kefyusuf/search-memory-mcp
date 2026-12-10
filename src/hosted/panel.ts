function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Serialize a value into an inline <script> literal on the server.
 * JSON.stringify escapes quotes and backslashes; escaping `<`, `>`, U+2028,
 * and U+2029 prevents `</script>` and JS line-terminator breakouts.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * Self-contained operator panel (Faz D, minimal scope per ADR-0005):
 * workspace list/create, membership grant/revoke, pilot token mint with
 * one-time display, usage counters, and MCP connection info. Zero external
 * assets; CSP nonce is enforced via HTTP response headers.
 */
export function panelHtml(config: {
  audience: string;
  issuer: string;
  hostedEnabledTools: number;
  nonce?: string;
}): string {
  const nonceAttr = config.nonce ? ` nonce="${escapeHtml(config.nonce)}"` : "";
  const audienceLiteral = jsonForScript(config.audience);
  const issuerLiteral = jsonForScript(config.issuer);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Search Memory — Hosted Pilot Panel</title>
<style${nonceAttr}>
  body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 60rem; padding: 0 1rem; color: #1a1a2e; background: #f6f7fb; }
  h1 { font-size: 1.3rem; } h2 { font-size: 1.05rem; margin-top: 1.6rem; }
  table { border-collapse: collapse; width: 100%; background: #fff; }
  th, td { border: 1px solid #d9dce3; padding: 0.35rem 0.6rem; font-size: 0.85rem; text-align: left; }
  input, button { font: inherit; padding: 0.3rem 0.55rem; margin: 0.15rem 0; }
  input:focus-visible, button:focus-visible, h2:focus-visible { outline: 2px solid #3b5bdb; outline-offset: 2px; }
  button { background: #3b5bdb; color: #fff; border: 0; cursor: pointer; }
  button.danger { background: #c0392b; } button.secondary { background: #5f6b7a; }
  fieldset { border: 1px solid #d9dce3; background: #fff; margin: 0.6rem 0; }
  label { display: inline-block; min-width: 9.5rem; font-size: 0.85rem; }
  .field { margin: 0.25rem 0; }
  .tokenbox { background: #10233f; color: #9fe3a1; padding: 0.6rem; font-family: monospace; font-size: 0.75rem; word-break: break-all; white-space: pre-wrap; }
  .error { color: #c0392b; font-size: 0.85rem; }
  .status { color: #1f5c3a; font-size: 0.85rem; }
  .hint { color: #5f6b7a; font-size: 0.8rem; }
  code { background: #e8eaf1; padding: 0.05rem 0.3rem; }
</style>
</head>
<body>
<main>
<h1>Search Memory — Hosted Pilot Panel</h1>
<p class="hint">Operator surface (Phase D, minimal scope). Hosted tool surface: ${config.hostedEnabledTools}/12 tools.</p>
<div id="login">
  <h2>Operator Sign-In</h2>
  <p class="hint">The admin token is kept in this tab's sessionStorage and cleared when the tab closes.</p>
  <form id="loginForm">
    <div class="field">
      <label for="token">Admin Token</label>
      <input id="token" type="password" autocomplete="current-password" placeholder="e.g. paste HOSTED_ADMIN_TOKEN" size="48">
      <button id="loginBtn" type="submit">Sign In</button>
    </div>
  </form>
  <p id="loginError" class="error" role="alert"></p>
</div>
<div id="app" hidden>
  <h2 id="appHeading" tabindex="-1">MCP Connection Info (share with invited users)</h2>
  <table>
    <tr><th scope="row">Audience (MCP endpoint)</th><td><code id="cfgAudience"></code></td></tr>
    <tr><th scope="row">Issuer</th><td><code id="cfgIssuer"></code></td></tr>
    <tr><th scope="row">Authentication</th><td>Pilot tokens are minted in this panel (server-signed, ADR-0006)</td></tr>
  </table>
  <p id="appStatus" class="status" role="status" aria-live="polite"></p>
  <p id="appError" class="error" role="alert"></p>
  <h2>Workspaces</h2>
  <button id="reloadBtn" type="button" class="secondary">Refresh All</button>
  <table id="wsTable"><thead><tr><th scope="col">Workspace</th><th scope="col">Tenant</th><th scope="col">Status</th><th scope="col">Memberships</th></tr></thead><tbody id="wsBody"></tbody></table>
  <form id="createWsForm">
    <fieldset><legend>Create Workspace</legend>
      <div class="field"><label for="newWs">Workspace ID</label><input id="newWs" placeholder="e.g. ws-pilot"></div>
      <div class="field"><label for="newTenant">Tenant ID (optional)</label><input id="newTenant" placeholder="e.g. defaults to workspace ID"></div>
      <button id="createWsBtn" type="submit">Create Workspace</button>
    </fieldset>
  </form>
  <form id="disableWsForm">
    <fieldset><legend>Disable Workspace</legend>
      <div class="field"><label for="disableWs">Workspace ID</label><input id="disableWs" placeholder="e.g. ws-pilot"></div>
      <button id="disableWsBtn" type="submit" class="danger">Disable Workspace</button>
    </fieldset>
  </form>
  <h2>Memberships</h2>
  <form id="grantForm">
    <fieldset><legend>Grant Membership</legend>
      <div class="field"><label for="mPrincipal">Principal ID</label><input id="mPrincipal" placeholder="e.g. invited-user"></div>
      <div class="field"><label for="mWorkspace">Workspace ID</label><input id="mWorkspace" placeholder="e.g. ws-pilot"></div>
      <button id="grantBtn" type="submit">Grant Membership</button>
    </fieldset>
  </form>
  <form id="revokeForm">
    <fieldset><legend>Revoke Membership</legend>
      <div class="field"><label for="rPrincipal">Principal ID</label><input id="rPrincipal" placeholder="e.g. invited-user"></div>
      <div class="field"><label for="rWorkspace">Workspace ID</label><input id="rWorkspace" placeholder="e.g. ws-pilot"></div>
      <button id="revokeBtn" type="submit" class="danger">Revoke Membership</button>
    </fieldset>
  </form>
  <h2>Mint Pilot Token</h2>
  <form id="mintForm">
    <fieldset><legend>Issue Server-Signed Token</legend>
      <div class="field"><label for="tPrincipal">Principal ID</label><input id="tPrincipal" placeholder="e.g. invited-user"></div>
      <div class="field"><label for="tWorkspace">Workspace ID</label><input id="tWorkspace" placeholder="e.g. ws-pilot"></div>
      <div class="field"><label for="tTtl">Validity (days)</label><input id="tTtl" type="number" value="7" min="1" max="30"></div>
      <button id="mintBtn" type="submit">Mint Token</button>
    </fieldset>
  </form>
  <div id="tokenOut" hidden>
    <p class="hint">This token is shown once — deliver it to the invited user over a secure channel.</p>
    <div class="tokenbox" id="tokenValue"></div>
  </div>
  <h2>Usage <span class="hint" id="usageSince"></span></h2>
  <button id="usageBtn" type="button" class="secondary">Refresh Usage</button>
  <table id="usageTable"><thead><tr><th scope="col">Tenant</th><th scope="col">Workspace</th><th scope="col">Tool</th><th scope="col">Calls</th><th scope="col">Errors</th></tr></thead><tbody id="usageBody"></tbody></table>
  <p class="hint" id="usageTotals"></p>
</div>
</main>
<script${nonceAttr}>
"use strict";
var AUDIENCE = ${audienceLiteral};
var ISSUER = ${issuerLiteral};
var TOKEN_KEY = "smm-admin-token";
var ERROR_MESSAGES = {
  unauthenticated: "Authentication failed. Check the admin token and try again.",
  rate_exceeded: "Too many admin requests. Please wait a moment and try again.",
  invalid_content_type: "Request rejected: expected application/json content type.",
  forbidden_origin: "Cross-origin admin request was blocked.",
  payload_too_large: "Request payload is too large.",
  invalid_json: "Malformed JSON request body.",
  invalid_body: "Invalid request body.",
  invalid_workspace_id: "Invalid workspace or tenant ID.",
  already_exists: "Workspace already exists.",
  invalid_membership_id: "Invalid principal ID or workspace ID.",
  membership_already_exists: "Active membership already exists for that principal and workspace.",
  invalid_permissions: "Invalid permissions list.",
  invalid_pagination: "Invalid pagination parameters.",
  workspace_not_found: "Workspace not found or already disabled.",
  membership_not_found: "Active membership not found for that principal and workspace.",
  invalid_token_request: "Invalid principal ID or workspace ID for token minting.",
  invalid_ttl: "Token validity must be an integer between 1 and 30 days.",
  not_found: "Requested admin endpoint was not found.",
  internal_error: "Internal server error. Check server logs for details.",
};
var api = {
  call: function (method, path, body) {
    var token = sessionStorage.getItem(TOKEN_KEY) || "";
    return fetch(path, {
      method: method,
      headers: { "authorization": "Bearer " + token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (res) {
      return res.json().then(function (payload) {
        if (!res.ok) {
          var code = payload && payload.error ? String(payload.error) : ("HTTP " + res.status);
          var err = new Error(ERROR_MESSAGES[code] || code);
          err.code = code;
          err.status = res.status;
          throw err;
        }
        return payload;
      });
    });
  },
};
function show(id) { document.getElementById(id).hidden = false; }
function fail(id, error) {
  var code = error && error.code ? error.code : (error && error.message ? error.message : String(error));
  document.getElementById(id).textContent = ERROR_MESSAGES[code] || (error && error.message) || String(error);
}
function announce(message) {
  document.getElementById("appError").textContent = "";
  document.getElementById("appStatus").textContent = message;
}
function cell(row, value) { var td = document.createElement("td"); td.textContent = value === null || value === undefined ? "" : String(value); row.appendChild(td); }
function loadWorkspaces() {
  return api.call("GET", "/admin/workspaces").then(function (data) {
    var body = document.getElementById("wsBody");
    body.textContent = "";
    data.workspaces.forEach(function (ws) {
      var row = document.createElement("tr");
      cell(row, ws.workspace_id); cell(row, ws.tenant_id);
      cell(row, ws.disabled_at ? "disabled" : "active");
      var memberships = data.memberships.filter(function (m) { return m.workspace_id === ws.workspace_id; });
      var mCell = document.createElement("td");
      memberships.forEach(function (m) {
        var line = document.createElement("div");
        line.textContent = m.principal_id + (m.revoked_at ? " (revoked)" : " (active)");
        mCell.appendChild(line);
      });
      row.appendChild(mCell);
      body.appendChild(row);
    });
  });
}
function loadUsage() {
  return api.call("GET", "/admin/usage").then(function (data) {
    var body = document.getElementById("usageBody");
    body.textContent = "";
    data.scopes.forEach(function (s) {
      var row = document.createElement("tr");
      cell(row, s.tenantId); cell(row, s.workspaceId); cell(row, s.tool); cell(row, s.calls); cell(row, s.errors);
      body.appendChild(row);
    });
    if (data.scopes.length === 0) {
      var row = document.createElement("tr");
      cell(row, "—"); cell(row, "—"); cell(row, "no calls recorded yet"); cell(row, ""); cell(row, "");
      body.appendChild(row);
    }
    document.getElementById("usageSince").textContent = "(counting since: " + data.since + ")";
    document.getElementById("usageTotals").textContent = "Total: " + data.totals.calls + " calls, " + data.totals.errors + " errors. Counters reset on server restart.";
  });
}
function enterApp(moveFocus) {
  document.getElementById("login").hidden = true;
  show("app");
  document.getElementById("cfgAudience").textContent = AUDIENCE;
  document.getElementById("cfgIssuer").textContent = ISSUER;
  if (moveFocus) {
    document.getElementById("appHeading").focus();
  }
  loadUsage().catch(function (e) { fail("appError", e); });
  return loadWorkspaces();
}
document.getElementById("loginForm").addEventListener("submit", function (event) {
  event.preventDefault();
  var tokenInput = document.getElementById("token");
  var token = tokenInput.value.trim();
  tokenInput.value = "";
  if (!token) {
    fail("loginError", new Error("Admin token is required."));
    tokenInput.focus();
    return;
  }
  sessionStorage.setItem(TOKEN_KEY, token);
  document.getElementById("loginError").textContent = "";
  enterApp(true)
    .then(function () { announce("Signed in. Workspaces loaded."); })
    .catch(function (e) {
      sessionStorage.removeItem(TOKEN_KEY);
      document.getElementById("login").hidden = false;
      document.getElementById("app").hidden = true;
      fail("loginError", e);
      tokenInput.focus();
    });
});
document.getElementById("reloadBtn").addEventListener("click", function () {
  Promise.all([loadWorkspaces(), loadUsage()])
    .then(function () { announce("Workspaces and usage refreshed."); })
    .catch(function (e) { fail("appError", e); });
});
document.getElementById("usageBtn").addEventListener("click", function () {
  loadUsage()
    .then(function () { announce("Usage refreshed."); })
    .catch(function (e) { fail("appError", e); });
});
document.getElementById("createWsForm").addEventListener("submit", function (event) {
  event.preventDefault();
  var workspaceId = document.getElementById("newWs").value.trim();
  var tenantId = document.getElementById("newTenant").value.trim() || undefined;
  api.call("POST", "/admin/workspaces", { workspaceId: workspaceId, tenantId: tenantId })
    .then(function () {
      document.getElementById("newWs").value = "";
      document.getElementById("newTenant").value = "";
      return loadWorkspaces();
    })
    .then(function () { announce("Workspace created: " + workspaceId + "."); })
    .catch(function (e) { fail("appError", e); });
});
document.getElementById("disableWsForm").addEventListener("submit", function (event) {
  event.preventDefault();
  var workspaceId = document.getElementById("disableWs").value.trim();
  if (!workspaceId) { fail("appError", new Error("Workspace ID is required.")); return; }
  if (!window.confirm("Disable workspace \\"" + workspaceId + "\\"? Active tokens for this workspace will stop working.")) {
    return;
  }
  api.call("POST", "/admin/workspaces/disable", { workspaceId: workspaceId })
    .then(function () {
      document.getElementById("disableWs").value = "";
      return loadWorkspaces();
    })
    .then(function () { announce("Workspace disabled: " + workspaceId + "."); })
    .catch(function (e) { fail("appError", e); });
});
document.getElementById("grantForm").addEventListener("submit", function (event) {
  event.preventDefault();
  var principalId = document.getElementById("mPrincipal").value.trim();
  var workspaceId = document.getElementById("mWorkspace").value.trim();
  api.call("POST", "/admin/memberships", { principalId: principalId, workspaceId: workspaceId })
    .then(function () {
      document.getElementById("mPrincipal").value = "";
      return loadWorkspaces();
    })
    .then(function () { announce("Membership granted for " + principalId + "."); })
    .catch(function (e) { fail("appError", e); });
});
document.getElementById("revokeForm").addEventListener("submit", function (event) {
  event.preventDefault();
  var principalId = document.getElementById("rPrincipal").value.trim();
  var workspaceId = document.getElementById("rWorkspace").value.trim();
  if (!principalId || !workspaceId) { fail("appError", new Error("Principal ID and workspace ID are required.")); return; }
  if (!window.confirm("Revoke membership for \\"" + principalId + "\\" in workspace \\"" + workspaceId + "\\"?")) {
    return;
  }
  api.call("POST", "/admin/memberships/revoke", { principalId: principalId, workspaceId: workspaceId })
    .then(function () {
      document.getElementById("rPrincipal").value = "";
      return loadWorkspaces();
    })
    .then(function () { announce("Membership revoked for " + principalId + "."); })
    .catch(function (e) { fail("appError", e); });
});
document.getElementById("mintForm").addEventListener("submit", function (event) {
  event.preventDefault();
  var principalId = document.getElementById("tPrincipal").value.trim();
  var workspaceId = document.getElementById("tWorkspace").value.trim();
  api.call("POST", "/admin/tokens", {
    principalId: principalId,
    workspaceId: workspaceId,
    ttlDays: Number(document.getElementById("tTtl").value) || 7,
  }).then(function (payload) {
    document.getElementById("tokenValue").textContent = payload.token;
    show("tokenOut");
    return loadWorkspaces();
  }).then(function () {
    announce("Pilot token minted for " + principalId + ". Copy it now; it is shown only once.");
  }).catch(function (e) { fail("appError", e); });
});
if (sessionStorage.getItem(TOKEN_KEY)) {
  enterApp(false).catch(function (e) { fail("appError", e); });
}
</script>
</body>
</html>`;
}
