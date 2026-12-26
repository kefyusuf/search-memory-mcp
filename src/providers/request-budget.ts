import { AsyncLocalStorage } from "node:async_hooks";

type Budget = {
  maxRequests: number;
  requests: number;
  rejected: number;
  failures: number;
  active: number;
  peakConcurrency: number;
};
const scope = new AsyncLocalStorage<Budget>();

/** Explicit benchmark scope; normal provider execution has no imposed benchmark budget. */
export async function withProviderRequestBudget<T>(maxRequests: number, operation: () => Promise<T>) {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 100)
    throw new Error("Invalid network budget");
  const budget: Budget = { maxRequests, requests: 0, rejected: 0, failures: 0, active: 0, peakConcurrency: 0 };
  const result = await scope.run(budget, operation);
  const { requests, rejected, failures, peakConcurrency } = budget;
  return { result, network: { requests, rejected, failures, peakConcurrency } };
}

/** Count each actual provider HTTP hop, even when transport bypasses global fetch. */
export async function budgetProviderRequest(operation: () => Promise<Response>): Promise<Response> {
  const budget = scope.getStore();
  if (!budget) return operation();
  if (budget.requests >= budget.maxRequests || budget.active) {
    budget.rejected++;
    throw new Error("benchmark-network-limit");
  }
  budget.requests++;
  budget.active++;
  budget.peakConcurrency = Math.max(budget.peakConcurrency, budget.active);
  try {
    return await operation();
  } catch {
    budget.failures++;
    throw new Error("benchmark-network-error");
  } finally {
    budget.active--;
  }
}
