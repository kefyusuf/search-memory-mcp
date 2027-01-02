import type { SearchResultItem } from "../cache/types.js";
import {
  FALLBACK_TARGET_MS,
  DDG_FETCH_MS,
  MARGINALIA_TRIAL_MIN_REMAINING_MS,
  BACKUP_DNS_DELAY_MS,
  PEER_VALIDATION_MS,
  ProviderChallengeError,
  ProviderTrialTimeoutError,
  ProviderWaitDeferred,
  type BingRecoveryHint,
  type SearchProvider,
} from "../providers/base.js";
import type { ProviderHealthTracker } from "../providers/health.js";
import { InvocationError, throwIfAborted } from "../runtime/request-context.js";
import { filterSearchResultsByDomain, type SearchLocale } from "../search-utils.js";
import { createFallbackPrecheck } from "../security/guarded-fetch.js";
import { ProviderRateLimitError } from "../security/politeness.js";
import { removeInvisibleCharacters } from "../security/untrusted.js";
import { fuseSearchResults } from "./fusion.js";
import type { SearchPlan } from "./planner.js";
import {
  createProviderTimings,
  withProviderTimings,
  snapshotProviderTimings,
  publishProviderPhaseObservation,
  type ProviderTimings,
} from "../runtime/provider-timing.js";

export type SearchStrategy = "fallback" | "aggregate";
export type SearchResultFilter = (results: SearchResultItem[]) => SearchResultItem[];

/** One provider call, reported so responses can explain empty or partial results. */
export type ProviderAttempt = {
  provider: string;
  status: "ok" | "empty" | "error" | "backoff" | "deferred";
  resultCount: number;
  durationMs: number;
  error?: string;
  cachedEmpty?: boolean;
  requestedWaitMs?: number;
  resumed?: boolean;
  phaseTimings?: ProviderTimings;
};
export type ProviderAttemptListener = (attempt: ProviderAttempt) => void;

const MAX_ATTEMPT_ERROR_LENGTH = 160;

export type ExecuteProviderSearchOptions = {
  providers: SearchProvider[];
  query: string;
  locale: SearchLocale;
  strategy: SearchStrategy;
  healthTracker: ProviderHealthTracker;
  resultFilter?: SearchResultFilter | undefined;
  onAttempt?: ProviderAttemptListener | undefined;
  signal?: AbortSignal | undefined;
};

export type ExecuteSearchPlanOptions = {
  providers: SearchProvider[];
  query: string;
  locale: SearchLocale;
  plan: SearchPlan;
  healthTracker: ProviderHealthTracker;
  resultFilter?: SearchResultFilter | undefined;
  onAttempt?: ProviderAttemptListener | undefined;
  signal?: AbortSignal | undefined;
};

function dedupeProviderResults(results: SearchResultItem[]): SearchResultItem[] {
  const seen = new Set<string>();
  const cleaned: SearchResultItem[] = [];
  for (const result of results) {
    const url = removeInvisibleCharacters(result.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    cleaned.push({
      ...result,
      title: removeInvisibleCharacters(result.title),
      snippet: removeInvisibleCharacters(result.snippet),
      url,
    });
  }
  return cleaned;
}

function uniqueProvidersByName(providers: SearchProvider[]): SearchProvider[] {
  const seen = new Set<string>();
  return providers.filter((provider) => {
    if (seen.has(provider.name)) return false;
    seen.add(provider.name);
    return true;
  });
}

function providersInPlanOrder(providers: SearchProvider[], providerNames: string[]): SearchProvider[] {
  const byName = new Map<string, SearchProvider>();
  for (const provider of providers) {
    if (!byName.has(provider.name)) byName.set(provider.name, provider);
  }

  return providerNames
    .map((name) => byName.get(name))
    .filter((provider): provider is SearchProvider => provider !== undefined);
}

function applyResultFilter(results: SearchResultItem[], resultFilter?: SearchResultFilter): SearchResultItem[] {
  return resultFilter ? resultFilter(results) : results;
}

function inferSiteResultFilter(query: string): SearchResultFilter | undefined {
  const match = query.match(/(?:^|\s)site:([^\s]+)\s*$/i);
  const domain = match?.[1];
  return domain ? (results) => filterSearchResultsByDomain(results, domain) : undefined;
}

function attemptError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  return message.slice(0, MAX_ATTEMPT_ERROR_LENGTH);
}

async function runProvider(
  provider: SearchProvider,
  query: string,
  locale: SearchLocale,
  healthTracker: ProviderHealthTracker,
  onAttempt?: ProviderAttemptListener,
  signal?: AbortSignal,
  options: {
    onFailure?: (challenge: boolean, validationTimedOut: boolean) => void;
    onDeferred?: (wait: ProviderWaitDeferred) => void;
    fallbackDeadline?: number | undefined;
    ddgValidationTimedOut?: boolean;
    ddgDeferred?: boolean;
    withPrecheck?: ReturnType<typeof createFallbackPrecheck> | undefined;
    deferWait?: boolean;
    resumed?: boolean;
    onTrialFailure?: (() => void) | undefined;
  } = {},
): Promise<SearchResultItem[]> {
  throwIfAborted(signal);
  const startedAt = Date.now();
  let phaseTimings: ProviderTimings | undefined;
  const report = (
    status: ProviderAttempt["status"],
    resultCount: number,
    error?: string,
    cachedEmpty?: boolean,
    requestedWaitMs?: number,
  ) => {
    const attempt: ProviderAttempt = {
      provider: provider.name,
      status,
      resultCount,
      durationMs: Date.now() - startedAt,
      ...(error === undefined ? {} : { error }),
      ...(cachedEmpty ? { cachedEmpty: true } : {}),
      ...(requestedWaitMs === undefined ? {} : { requestedWaitMs }),
      ...(options.resumed ? { resumed: true } : {}),
      ...(phaseTimings ? { phaseTimings: snapshotProviderTimings(phaseTimings) } : {}),
    };
    onAttempt?.(attempt);
    publishProviderPhaseObservation(attempt);
  };

  if (!healthTracker.tryAcquire(provider.name, options.onTrialFailure !== undefined)) {
    console.error(`Skipping provider ${provider.name}: provider is in backoff window`);
    report("backoff", 0);
    return [];
  }

  try {
    if (provider.hasCachedEmpty?.(query, locale)) {
      healthTracker.releaseProbe(provider.name);
      report("empty", 0, undefined, true);
      return [];
    }
    phaseTimings = createProviderTimings();
    const execute =
      options.deferWait && provider.executeWithDeferredWait ? provider.executeWithDeferredWait : provider.execute;
    let recovery: BingRecoveryHint | undefined;
    if (provider.name === "bing" && options.fallbackDeadline !== undefined) {
      if (healthTracker.hasRecentSuccess("marginalia")) recovery = "recent-success";
      else if (options.ddgValidationTimedOut || options.ddgDeferred) recovery = "dns-pressure";
      if (options.ddgDeferred) phaseTimings.ddgDnsDeferrals = 1;
    }
    const invoke = () =>
      options.fallbackDeadline !== undefined
        ? execute.call(provider, query, locale, signal, true, options.fallbackDeadline, recovery)
        : signal
          ? execute.call(provider, query, locale, signal)
          : execute.call(provider, query, locale);
    const results = await withProviderTimings(phaseTimings, () =>
      options.withPrecheck ? options.withPrecheck(invoke) : invoke(),
    );
    throwIfAborted(signal);
    const deduped = dedupeProviderResults(results);

    if (deduped.length === 0) {
      // A clean 0-result response is not a transport or HTTP failure; do not
      // poison the circuit breaker on niche queries.
      healthTracker.recordMiss(provider.name);
      console.error(`Provider ${provider.name} returned 0 parsed results`);
      report("empty", 0);
      return [];
    }

    if (deduped.length < results.length) {
      console.error(`Deduplicated ${results.length - deduped.length} duplicate URLs from ${provider.name}`);
    }

    withProviderTimings(phaseTimings, () => healthTracker.record(provider.name, true));
    console.error(`Provider ${provider.name} returned ${deduped.length} results`);
    report("ok", deduped.length);
    return deduped;
  } catch (error) {
    if (signal?.aborted) {
      // Client cancellation is not a provider outage; release any probe slot without penalizing health.
      healthTracker.releaseProbe(provider.name);
      throw new InvocationError("cancelled");
    }
    if (error instanceof ProviderWaitDeferred && options.onDeferred) {
      healthTracker.releaseProbe(provider.name);
      report("deferred", 0, undefined, undefined, error.requestedWaitMs);
      options.onDeferred(error);
      return [];
    }
    if (error instanceof ProviderTrialTimeoutError) {
      healthTracker.recordMiss(provider.name);
    } else {
      if (error instanceof ProviderChallengeError) healthTracker.recordChallenge(provider.name);
      else if (error instanceof ProviderRateLimitError)
        healthTracker.recordRateLimit(provider.name, error.retryAfterMs);
      else healthTracker.record(provider.name, false);
      options.onTrialFailure?.();
    }
    console.error(`Provider ${provider.name} error:`, error instanceof Error ? error.message : String(error));
    // Benchmark request budgets mask transport errors but preserve phase counters.
    options.onFailure?.(error instanceof ProviderChallengeError, (phaseTimings?.validationTimeouts ?? 0) > 0);
    report("error", 0, attemptError(error));
    return [];
  }
}

export async function executeProviderSearch({
  providers,
  query,
  locale,
  strategy,
  healthTracker,
  resultFilter,
  onAttempt,
  signal,
}: ExecuteProviderSearchOptions): Promise<SearchResultItem[]> {
  throwIfAborted(signal);
  if (strategy === "fallback") {
    const fallbackDeadline = performance.now() + FALLBACK_TARGET_MS;
    // Defer half-open providers behind healthy peers. A failed trial or a pair
    // of due probes can earn one bounded recovery with a healthy Bing backup.
    const deferred = new Set(
      providers.filter((provider) => healthTracker.getSnapshot(provider.name).state === "half-open"),
    );
    const ongoingChallenge = providers.some(
      (provider) => provider.name === "duckduckgo" && healthTracker.isChallengeCoolingDown(provider.name),
    );
    const [ddg, peer, bing] = providers;
    const standardPeers =
      ddg?.name === "duckduckgo" &&
      peer?.name === "marginalia" &&
      peer.executeWithDeferredWait !== undefined &&
      bing?.name === "bing" &&
      healthTracker.getSnapshot(bing.name).state === "closed";
    const standardTrio = standardPeers && providers.length === 3;
    const awaitingProbe = standardPeers && deferred.has(ddg);
    const paced = ongoingChallenge || (awaitingProbe && healthTracker.isPacingWaits(ddg.name));
    const priorRecovery =
      standardPeers && (ongoingChallenge || awaitingProbe) && healthTracker.isTrialRecoveryDue(peer.name);
    const dualProbe =
      standardTrio &&
      awaitingProbe &&
      !priorRecovery &&
      healthTracker.isAvailable(ddg.name) &&
      healthTracker.isChallengeProbeDue(peer.name);
    const recovery = (priorRecovery || dualProbe) && !peer.hasCachedEmpty?.(query, locale) ? peer : undefined;
    if (recovery) deferred.delete(recovery);
    // Only a complete, recent pair of validation timeouts can move DDG to
    // the end once. Preserve configured subsets, custom order and active probes.
    const ddgDeferred =
      standardTrio &&
      healthTracker.getSnapshot(ddg.name).state === "closed" &&
      healthTracker.getSnapshot(peer.name).state === "closed" &&
      !peer.hasCachedEmpty?.(query, locale) &&
      healthTracker.takePairedValidationTimeout();
    const ordered = ddgDeferred
      ? [bing, peer, ddg]
      : [
          ...providers.filter((provider) => !deferred.has(provider)),
          ...providers.filter((provider) => deferred.has(provider)),
        ];
    // Carry original admission across a wait handoff without restarting the time budget.
    const continuations = new Map<SearchProvider, (() => void) | undefined>();
    let ddgValidationTimedOut = false;
    let withPrecheck: ReturnType<typeof createFallbackPrecheck> | undefined;
    let unusedWait = false;
    let preferBing = paced;
    while (ordered.length > 0) {
      throwIfAborted(signal);
      const provider = ordered.shift();
      if (!provider) break;
      const bingIndex = ordered.findIndex(
        (candidate) =>
          candidate.name === "bing" &&
          !deferred.has(candidate) &&
          healthTracker.getSnapshot(candidate.name).state === "closed",
      );
      const canDefer =
        provider.name === "marginalia" &&
        !continuations.has(provider) &&
        !deferred.has(provider) &&
        (provider === recovery || healthTracker.getSnapshot(provider.name).state === "closed") &&
        bingIndex !== -1;
      let releaseTrial: (() => void) | undefined;
      let trial = false;
      if ((preferBing || provider === recovery) && canDefer && !provider.hasCachedEmpty?.(query, locale)) {
        // Never sample on the triggering DDG failure or move an unrelated peer behind the trial.
        if (
          (paced || provider === recovery) &&
          bingIndex === 0 &&
          provider.executeWithDeferredWait &&
          !provider.shouldYieldTrial?.(locale) &&
          fallbackDeadline - performance.now() >= MARGINALIA_TRIAL_MIN_REMAINING_MS
        ) {
          // Outside a paced window, the half-open peer owns the single-probe lease.
          if (paced) releaseTrial = healthTracker.tryAcquireChallengeTrial("duckduckgo");
          trial = !paced || releaseTrial !== undefined;
        }
        if (!trial) {
          ordered.splice(bingIndex + 1, 0, provider);
          continue;
        }
      }
      const hasBackup =
        (provider.name === "duckduckgo" && bingIndex !== -1) ||
        (provider.name === "bing" &&
          ordered.some(
            (candidate) =>
              candidate.name === "marginalia" &&
              !continuations.has(candidate) &&
              !deferred.has(candidate) &&
              healthTracker.getSnapshot(candidate.name).state === "closed" &&
              !candidate.hasCachedEmpty?.(query, locale),
          ));
      const bounded =
        trial || (hasBackup && !deferred.has(provider) && healthTracker.getSnapshot(provider.name).state === "closed");
      const onTrialFailure = trial
        ? healthTracker.trialFailureHandler("duckduckgo", provider.name)
        : continuations.get(provider);
      // Only cold DNS pressure reserves enough time to overlap the backup's
      // origin check with a slow Bing connection. HTTP attempts remain serial.
      if (
        standardTrio &&
        provider === bing &&
        bounded &&
        (ddgValidationTimedOut || ddgDeferred) &&
        ordered[0] === peer &&
        peer.precheckOrigin &&
        !healthTracker.hasRecentSuccess(peer.name)
      ) {
        withPrecheck = createFallbackPrecheck(
          peer.precheckOrigin,
          BACKUP_DNS_DELAY_MS,
          () =>
            healthTracker.getSnapshot(peer.name).state === "closed" &&
            !peer.hasCachedEmpty?.(query, locale) &&
            !peer.shouldYieldTrial?.(locale),
        );
      }
      const attemptStart = performance.now();
      // An extra half-open probe only gets the minimum trial window. Preserve
      // the original soft deadline and last-source allowance for Bing.
      const deadline =
        dualProbe && provider === recovery && trial
          ? Math.min(fallbackDeadline, attemptStart + MARGINALIA_TRIAL_MIN_REMAINING_MS)
          : fallbackDeadline;
      const attempt = runProvider(provider, query, locale, healthTracker, onAttempt, signal, {
        ddgValidationTimedOut,
        ddgDeferred,
        withPrecheck: provider === bing || provider === peer ? withPrecheck : undefined,
        onFailure: (challenge, validationTimedOut) => {
          if (standardTrio && provider === peer && ddgValidationTimedOut && validationTimedOut)
            healthTracker.recordPairedValidationTimeout();
          // Timer delivery can lag behind a blocked event loop. Keep this preference local to the request.
          if (
            provider.name === "duckduckgo" &&
            (challenge || validationTimedOut || performance.now() - attemptStart >= DDG_FETCH_MS)
          ) {
            preferBing = true;
            ddgValidationTimedOut = validationTimedOut;
          }
        },
        // Keep Bing's pre-existing allowance when DDG moves behind it.
        fallbackDeadline: bounded
          ? ddgDeferred && provider === bing
            ? deadline - PEER_VALIDATION_MS
            : deadline
          : undefined,
        deferWait: canDefer,
        resumed: continuations.has(provider),
        onTrialFailure,
        ...(canDefer
          ? {
              onDeferred: (wait: ProviderWaitDeferred) => {
                unusedWait = awaitingProbe && provider === peer && !trial && wait.requestedWaitMs === 1000;
                const continuation: SearchProvider = {
                  ...provider,
                  execute: (_query, _locale, resumeSignal) => wait.resume(resumeSignal),
                };
                continuations.set(continuation, onTrialFailure);
                ordered.splice(bingIndex + 1, 0, continuation);
              },
            }
          : {}),
      });
      const results = applyResultFilter(await (releaseTrial ? attempt.finally(releaseTrial) : attempt), resultFilter);
      if (results.length > 0) {
        if (unusedWait && provider === bing) healthTracker.recordWaitOutcome("duckduckgo", "unused");
        if (awaitingProbe && provider.name === "marginalia") healthTracker.recordWaitOutcome("duckduckgo", "hit");
        return results;
      }
    }
    return [];
  }

  const aggregateProviders = uniqueProvidersByName(providers);
  const settled = await Promise.all(
    aggregateProviders.map(async (provider) => ({
      provider: provider.name,
      results: applyResultFilter(
        await runProvider(provider, query, locale, healthTracker, onAttempt, signal),
        resultFilter,
      ),
    })),
  );

  return fuseSearchResults(settled.filter(({ results }) => results.length > 0));
}

export async function executeSearchPlan({
  providers,
  query,
  locale,
  plan,
  healthTracker,
  resultFilter,
  onAttempt,
  signal,
}: ExecuteSearchPlanOptions): Promise<SearchResultItem[]> {
  throwIfAborted(signal);
  const effectiveResultFilter = resultFilter ?? inferSiteResultFilter(query);
  const primaryProviders = providersInPlanOrder(providers, plan.primaryProviderNames);
  const primaryResults = await executeProviderSearch({
    providers: primaryProviders,
    query,
    locale,
    strategy: plan.strategy,
    healthTracker,
    resultFilter: effectiveResultFilter,
    onAttempt,
    signal,
  });

  if (plan.strategy === "fallback" || primaryResults.length > 0 || plan.fallbackProviderNames.length === 0) {
    return primaryResults;
  }

  throwIfAborted(signal);
  const fallbackProviders = providersInPlanOrder(providers, plan.fallbackProviderNames);
  return executeProviderSearch({
    providers: fallbackProviders,
    query,
    locale,
    strategy: "fallback",
    healthTracker,
    resultFilter: effectiveResultFilter,
    onAttempt,
    signal,
  });
}
