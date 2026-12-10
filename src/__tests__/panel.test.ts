import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { panelHtml } from "../hosted/panel.js";

describe("operator panel", () => {
  it("renders the operator surface with connection info, nonce attributes, 4-column table, and no stale hint", () => {
    const nonce = "test-nonce-123";
    const html = panelHtml({
      audience: "https://mcp.example.com/team/mcp",
      issuer: "https://auth.example.com",
      hostedEnabledTools: 12,
      nonce,
    });
    expect(html).toContain("Hosted Pilot Paneli");
    expect(html).toContain("https://mcp.example.com/team/mcp");
    expect(html).toContain("https://auth.example.com");
    expect(html).not.toContain("unsafe-inline");
    expect(html).toContain(`<style nonce="${nonce}">`);
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).not.toContain("Kullanım sayaçları sonraki dilimdedir");

    const dom = new JSDOM(html);
    try {
      const headers = [...dom.window.document.querySelectorAll("#wsTable thead th")].map((th) => th.textContent);
      expect(headers).toHaveLength(4);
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

      // Submitting login clears #token.value and displays clean unquoted audience/issuer.
      const tokenInput = dom.window.document.getElementById("token") as HTMLInputElement;
      tokenInput.value = "secret-admin-token";
      dom.window.document.getElementById("loginBtn")?.click();
      expect(tokenInput.value).toBe("");
      expect(dom.window.document.getElementById("cfgAudience")?.textContent).toBe(audience);
      expect(dom.window.document.getElementById("cfgIssuer")?.textContent).toBe(issuer);
    } finally {
      dom.window.close();
    }
  });
});
