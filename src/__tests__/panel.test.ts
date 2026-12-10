import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { panelHtml } from "../hosted/panel.js";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("operator panel", () => {
  it("renders the English operator surface with connection info, nonce attributes, 4-column table, labels, forms, and live regions", () => {
    const nonce = "test-nonce-123";
    const html = panelHtml({
      audience: "https://mcp.example.com/team/mcp",
      issuer: "https://auth.example.com",
      hostedEnabledTools: 12,
      nonce,
    });
    expect(html).toContain("Hosted Pilot Panel");
    expect(html).toContain("https://mcp.example.com/team/mcp");
    expect(html).toContain("https://auth.example.com");
    expect(html).not.toContain("unsafe-inline");
    expect(html).toContain(`<style nonce="${nonce}">`);
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).not.toContain("Kullanım sayaçları sonraki dilimdedir");

    const dom = new JSDOM(html);
    try {
      const doc = dom.window.document;
      expect(doc.documentElement.getAttribute("lang")).toBe("en");
      const headers = [...doc.querySelectorAll("#wsTable thead th")].map((th) => th.textContent);
      expect(headers).toHaveLength(4);

      // Every input must have an explicitly associated <label for="...">.
      const inputs = [...doc.querySelectorAll("input")];
      expect(inputs.length).toBeGreaterThanOrEqual(11);
      for (const input of inputs) {
        const id = input.getAttribute("id");
        expect(id).toBeTruthy();
        const label = doc.querySelector(`label[for="${id}"]`);
        expect(label?.textContent?.trim()).toBeTruthy();
      }

      // Error nodes must be live alerts and a polite status region must exist.
      expect(doc.getElementById("loginError")?.getAttribute("role")).toBe("alert");
      expect(doc.getElementById("appError")?.getAttribute("role")).toBe("alert");
      expect(doc.getElementById("appStatus")?.getAttribute("aria-live")).toBe("polite");

      // All action groups are real forms so Enter submits cleanly.
      for (const formId of ["loginForm", "createWsForm", "disableWsForm", "grantForm", "revokeForm", "mintForm"]) {
        expect(doc.getElementById(formId)?.tagName).toBe("FORM");
      }
    } finally {
      dom.window.close();
    }
  });

  it("escapes script-breaking characters server-side and renders unquoted audience/issuer without firing unauthenticated calls", () => {
    const audience = "https://mcp.example.com/team/mcp";
    const issuer = 'https://auth.example.com/</script>\\"\u2028\u2029';
    const html = panelHtml({
      audience,
      issuer,
      hostedEnabledTools: 12,
      nonce: "n1",
    });
    expect(html).not.toContain("</script>\\");
    expect(html).toContain("\\u003c/script\\u003e");
    expect(html).toContain("\\u2028");
    expect(html).toContain("\\u2029");

    const fetchCalls: string[] = [];
    const dom = new JSDOM(html, {
      url: "http://127.0.0.1:8081/admin/panel",
      runScripts: "dangerously",
      beforeParse(window) {
        window.fetch = (async (input: string | URL | Request) => {
          fetchCalls.push(String(input));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              workspaces: [],
              memberships: [],
              since: "2026-12-10T00:00:00Z",
              totals: { calls: 0, errors: 0 },
              scopes: [],
            }),
          } as unknown as Response;
        }) as typeof window.fetch;
      },
    });
    try {
      // With empty sessionStorage, #login remains visible and no API calls fire on load.
      expect(dom.window.document.getElementById("login")?.hidden).toBe(false);
      expect(dom.window.document.getElementById("app")?.hidden).toBe(true);
      expect(fetchCalls).toEqual([]);

      // Submitting login form clears #token.value, moves focus into #app, and displays unquoted audience/issuer.
      const tokenInput = dom.window.document.getElementById("token") as HTMLInputElement;
      tokenInput.value = "secret-admin-token";
      dom.window.document.getElementById("loginBtn")?.click();
      expect(tokenInput.value).toBe("");
      expect(dom.window.document.getElementById("cfgAudience")?.textContent).toBe(audience);
      expect(dom.window.document.getElementById("cfgIssuer")?.textContent).toBe(issuer);
      expect(dom.window.document.activeElement?.id).toBe("appHeading");
    } finally {
      dom.window.close();
    }
  });

  it("restores focus to #token and maps API error codes to readable messages on login failure", async () => {
    const html = panelHtml({
      audience: "https://mcp.example.com/team/mcp",
      issuer: "https://auth.example.com",
      hostedEnabledTools: 12,
      nonce: "n2",
    });

    const dom = new JSDOM(html, {
      url: "http://127.0.0.1:8081/admin/panel",
      runScripts: "dangerously",
      beforeParse(window) {
        window.fetch = (async () =>
          ({
            ok: false,
            status: 401,
            json: async () => ({ error: "unauthenticated" }),
          }) as unknown as Response) as typeof window.fetch;
      },
    });
    try {
      const doc = dom.window.document;
      const tokenInput = doc.getElementById("token") as HTMLInputElement;
      tokenInput.value = "bad-token";
      doc.getElementById("loginForm")?.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
      await flushMicrotasks();

      expect(doc.getElementById("login")?.hidden).toBe(false);
      expect(doc.getElementById("app")?.hidden).toBe(true);
      expect(doc.activeElement?.id).toBe("token");
      const errText = doc.getElementById("loginError")?.textContent ?? "";
      expect(errText).toMatch(/authentication failed/i);
      expect(errText).not.toBe("unauthenticated");
    } finally {
      dom.window.close();
    }
  });

  it("wires #usageBtn, announces live status, and requires confirmation before revoking memberships or disabling workspaces", async () => {
    const html = panelHtml({
      audience: "https://mcp.example.com/team/mcp",
      issuer: "https://auth.example.com",
      hostedEnabledTools: 12,
      nonce: "n3",
    });

    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const confirmMock = vi.fn(() => false);
    const dom = new JSDOM(html, {
      url: "http://127.0.0.1:8081/admin/panel",
      runScripts: "dangerously",
      beforeParse(window) {
        window.confirm = confirmMock;
        window.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          calls.push({
            method: init?.method ?? "GET",
            url: String(input),
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              workspaces: [],
              memberships: [],
              since: "2026-12-10T00:00:00Z",
              totals: { calls: 3, errors: 0 },
              scopes: [],
              ok: true,
            }),
          } as unknown as Response;
        }) as typeof window.fetch;
      },
    });
    try {
      const doc = dom.window.document;
      (doc.getElementById("token") as HTMLInputElement).value = "valid-token";
      doc.getElementById("loginForm")?.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
      await flushMicrotasks();

      calls.length = 0;
      doc.getElementById("usageBtn")?.click();
      await flushMicrotasks();
      expect(calls.some((c) => c.method === "GET" && c.url === "/admin/usage")).toBe(true);
      expect(doc.getElementById("appStatus")?.textContent).toMatch(/usage/i);

      // Revoke cancelled -> no POST.
      calls.length = 0;
      confirmMock.mockReturnValue(false);
      (doc.getElementById("rPrincipal") as HTMLInputElement).value = "carol";
      (doc.getElementById("rWorkspace") as HTMLInputElement).value = "ws-pilot";
      doc.getElementById("revokeForm")?.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
      await flushMicrotasks();
      expect(confirmMock).toHaveBeenCalledTimes(1);
      expect(calls.some((c) => c.url === "/admin/memberships/revoke")).toBe(false);

      // Revoke confirmed -> POST sent.
      confirmMock.mockReturnValue(true);
      doc.getElementById("revokeForm")?.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
      await flushMicrotasks();
      expect(calls).toContainEqual({
        method: "POST",
        url: "/admin/memberships/revoke",
        body: { principalId: "carol", workspaceId: "ws-pilot" },
      });

      // Disable workspace cancelled -> no POST; confirmed -> POST /admin/workspaces/disable.
      calls.length = 0;
      confirmMock.mockReturnValue(false);
      (doc.getElementById("disableWs") as HTMLInputElement).value = "ws-pilot";
      doc.getElementById("disableWsForm")?.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
      await flushMicrotasks();
      expect(calls.some((c) => c.url === "/admin/workspaces/disable")).toBe(false);

      confirmMock.mockReturnValue(true);
      doc.getElementById("disableWsForm")?.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
      await flushMicrotasks();
      expect(calls).toContainEqual({
        method: "POST",
        url: "/admin/workspaces/disable",
        body: { workspaceId: "ws-pilot" },
      });
    } finally {
      dom.window.close();
    }
  });
});
