import { promises as dns } from "node:dns";
import { afterEach, expect, it, vi } from "vitest";
import { isPrivateHost } from "../ssrf.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("finishes two slow family lookups at the slower duration rather than their sum", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(dns, "resolve4").mockImplementation(
    () => new Promise<string[]>((resolve) => setTimeout(() => resolve(["93.184.216.34"]), 60)) as never,
  );
  vi.spyOn(dns, "resolve6").mockImplementation(
    () => new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 80)) as never,
  );
  let result: boolean | undefined;
  const pending = isPrivateHost("synthetic.example").then((value) => {
    result = value;
  });
  await vi.advanceTimersByTimeAsync(79);
  expect(result).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(result).toBe(false);
  expect(performance.now()).toBe(80);
});
it("starts both families before either resolves and waits for both before allowing the host", async () => {
  let finish4!: (addresses: string[]) => void;
  let finish6!: (addresses: string[]) => void;
  const a = vi.spyOn(dns, "resolve4").mockImplementation(
    () =>
      new Promise<string[]>((resolve) => {
        finish4 = resolve;
      }) as never,
  );
  const aaaa = vi.spyOn(dns, "resolve6").mockImplementation(
    () =>
      new Promise<string[]>((resolve) => {
        finish6 = resolve;
      }) as never,
  );
  let settled = false;
  const pending = isPrivateHost("synthetic.example").then((value) => {
    settled = true;
    return value;
  });
  const bothStarted = a.mock.calls.length === 1 && aaaa.mock.calls.length === 1;
  finish4(["93.184.216.34"]);
  await Promise.resolve();
  await Promise.resolve();
  if (!bothStarted) {
    await Promise.resolve();
  }
  expect(settled).toBe(false);
  finish6(["::1"]);
  expect(await pending).toBe(true);
  expect(bothStarted).toBe(true);
});
