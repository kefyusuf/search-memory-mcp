import { expect, it, vi } from "vitest";
import { budgetProviderRequest, withProviderRequestBudget } from "../providers/request-budget.js";
import { fetchProvider } from "../providers/shared.js";

it("bounds actual fetchProvider redirect hops including the private-service transport", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: "/next" } }));
  vi.stubGlobal("fetch", fetch);
  const { network } = await withProviderRequestBudget(1, async () => {
    await expect(fetchProvider("http://localhost/search", {}, { allowPrivate: true })).rejects.toThrow(
      "benchmark-network-limit",
    );
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(network).toEqual({ requests: 1, rejected: 1, failures: 0, peakConcurrency: 1 });
});

it("rejects concurrent calls before network and does not expose request errors", async () => {
  let release!: (response: Response) => void;
  const { network } = await withProviderRequestBudget(2, async () => {
    const first = budgetProviderRequest(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    await expect(budgetProviderRequest(async () => new Response())).rejects.toThrow("benchmark-network-limit");
    release(new Response());
    await first;
    await expect(
      budgetProviderRequest(async () => {
        throw new Error("Bearer secret C:\\private https://user:key@example.org");
      }),
    ).rejects.toThrow(/^benchmark-network-error$/);
    await expect(budgetProviderRequest(async () => new Response())).rejects.toThrow("benchmark-network-limit");
  });
  expect(network).toEqual({ requests: 2, rejected: 2, failures: 1, peakConcurrency: 1 });
  await expect(budgetProviderRequest(async () => new Response("normal"))).resolves.toBeInstanceOf(Response);
});
