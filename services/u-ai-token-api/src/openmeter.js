import crypto from "node:crypto";

const appLocale = "en-US";

function now() {
  return new Date();
}

function normalizeBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/g, "");
}

function sanitizeSubject(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9_.:-]/g, "_")
    .slice(0, 180);
}

function tokenSubject(token = {}) {
  return sanitizeSubject(`uai_token_${token.id || "unknown"}`);
}

function startOfToday(date = now()) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

function oneMinuteAgo(date = now()) {
  return new Date(new Date(date).getTime() - 60 * 1000);
}

function oneHourAgo(date = now()) {
  return new Date(new Date(date).getTime() - 60 * 60 * 1000);
}

function rangeStartForDays(days, date = now()) {
  const today = startOfToday(date);
  const result = new Date(today);
  result.setDate(today.getDate() - Math.max(0, Number(days || 1) - 1));
  return result;
}

function localDateKey(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function localHourKey(date) {
  return `${localDateKey(date)}T${String(date.getHours()).padStart(2, "0")}`;
}

function bucketKeyFor(date, periodDays) {
  return Number(periodDays) === 1 ? localHourKey(date) : localDateKey(date);
}

function buildBuckets(periodDays) {
  if (Number(periodDays) === 1) {
    const start = startOfToday();
    return Array.from({length: 24}, (_, hour) => {
      const date = new Date(start);
      date.setHours(hour, 0, 0, 0);
      return {
        key: localHourKey(date),
        label: new Intl.DateTimeFormat(appLocale, {hour: "2-digit"}).format(date),
        requests: 0,
        success: 0,
        failed: 0,
        total: 0,
        successRate: null,
        promptTokens: 0,
        responseTokens: 0,
        totalTokens: 0,
        price: 0,
      };
    });
  }

  const today = startOfToday();
  return Array.from({length: Number(periodDays || 7)}, (_, index) => {
    const offset = Number(periodDays || 7) - 1 - index;
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    return {
      key: localDateKey(date),
      label: new Intl.DateTimeFormat(appLocale, Number(periodDays) <= 7 ? {weekday: "short"} : {month: "short", day: "numeric"}).format(date),
      requests: 0,
      success: 0,
      failed: 0,
      total: 0,
      successRate: null,
      promptTokens: 0,
      responseTokens: 0,
      totalTokens: 0,
      price: 0,
    };
  });
}

function emptyTotals() {
  return {
    requests: 0,
    success: 0,
    failed: 0,
    successRate: null,
    promptTokens: 0,
    responseTokens: 0,
    totalTokens: 0,
    price: 0,
  };
}

function emptyMetrics({periodDays, selectedTokenId = "all", enabled = false, source = "openmeter"}) {
  return {
    enabled,
    source,
    selectedTokenId,
    periodDays,
    generatedAt: new Date().toISOString(),
    totals: emptyTotals(),
    selectedTotals: emptyTotals(),
    byToken: {},
    requestByToken: {},
    limitByToken: {},
    usageSeries: buildBuckets(periodDays),
    requestSeries: buildBuckets(periodDays),
    failedStatusChart: {
      lines: [],
      series: buildBuckets(periodDays),
    },
    failureBreakdown: [],
  };
}

function metricRows(payload) {
  return Array.isArray(payload?.data) ? payload.data : [];
}

async function readJsonOrText(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

function errorMessage(payload, response) {
  return payload?.detail
    || payload?.title
    || payload?.message
    || payload?.error?.message
    || `${response.status} ${response.statusText}`;
}

function tokenIdFromRow(row) {
  return row?.groupBy?.token_id || "";
}

function normalizeStatus(value, httpStatus) {
  const status = String(value || "").toLowerCase();
  if (status === "success" || status === "failed") return status;
  return Number(httpStatus || 0) >= 400 ? "failed" : "success";
}

function addTokenValue(byToken, tokenId, field, value) {
  if (!tokenId) return;
  byToken[tokenId] = byToken[tokenId] || emptyTotals();
  byToken[tokenId][field] += Number(value || 0);
}

function addSeriesValue(seriesByKey, row, periodDays, selectedTokenIds, field) {
  const tokenId = tokenIdFromRow(row);
  if (selectedTokenIds.size && !selectedTokenIds.has(tokenId)) return;

  const date = new Date(row?.windowStart || "");
  if (Number.isNaN(date.getTime())) return;

  const bucket = seriesByKey.get(bucketKeyFor(date, periodDays));
  if (bucket) bucket[field] += Number(row?.value || 0);
}

function sumRows(rows) {
  return rows.reduce((total, row) => total + Number(row?.value || 0), 0);
}

function formatLimitCheck({key, label, used, projected, limit, source = "openmeter"}) {
  const blocked = limit > 0 && projected > limit;
  return {
    key,
    label,
    used,
    projected,
    limit,
    source,
    exceeded: blocked,
    blocked,
    missing: false,
    remaining: limit > 0 ? Math.max(0, limit - used) : Infinity,
  };
}

export function createOpenMeterClient(options = {}) {
  const baseUrl = trimTrailingSlash(options.baseUrl);
  const config = {
    enabled: normalizeBoolean(options.enabled, false) && Boolean(baseUrl),
    baseUrl,
    apiToken: String(options.apiToken || ""),
    failClosed: normalizeBoolean(options.failClosed, true),
    meterSlug: String(options.meterSlug || "tokens_total"),
    requestMeterSlug: String(options.requestMeterSlug || "requests_total"),
    promptMeterSlug: String(options.promptMeterSlug || "prompt_tokens_total"),
    completionMeterSlug: String(options.completionMeterSlug || "completion_tokens_total"),
    costMeterSlug: String(options.costMeterSlug || "cost_total"),
    eventType: String(options.eventType || "prompt"),
    eventSource: String(options.eventSource || "u-ai"),
    timeoutMs: Number(options.timeoutMs || 2500),
  };

  async function request(pathname, requestOptions = {}) {
    if (!config.enabled) throw new Error("OpenMeter is disabled");
    const headers = {
      Accept: "application/json",
      ...(requestOptions.headers || {}),
    };
    if (config.apiToken) headers.Authorization = `Bearer ${config.apiToken}`;

    const response = await fetch(`${config.baseUrl}${pathname}`, {
      ...requestOptions,
      headers,
      signal: requestOptions.signal || AbortSignal.timeout(config.timeoutMs),
    });
    const payload = await readJsonOrText(response);
    if (!response.ok) {
      const error = new Error(errorMessage(payload, response));
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  async function queryMeterRows(meterSlug, {subject, from, to, windowSize, groupBy = []} = {}) {
    const params = new URLSearchParams();
    if (subject) params.append("subject", subject);
    if (from) params.set("from", new Date(from).toISOString());
    if (to) params.set("to", new Date(to).toISOString());
    if (windowSize) params.set("windowSize", windowSize);
    [...new Set(groupBy.filter(Boolean))].forEach((field) => params.append("groupBy", field));

    const query = params.toString();
    const payload = await request(`/api/v1/meters/${encodeURIComponent(meterSlug)}/query${query ? `?${query}` : ""}`);
    return metricRows(payload);
  }

  async function queryRowsForTokens(meterSlug, {tokens, from, to, windowSize, groupBy = []}) {
    const nestedRows = await Promise.all(tokens.map(async (token) => {
      const rows = await queryMeterRows(meterSlug, {
        subject: tokenSubject(token),
        from,
        to,
        windowSize,
        groupBy: [...new Set(["token_id", ...groupBy])],
      });

      return rows.map((row) => ({
        ...row,
        groupBy: {
          token_id: token.id,
          ...(row.groupBy || {}),
        },
      }));
    }));

    return nestedRows.flat();
  }

  async function queryUsage(meterSlug, token, {from, to} = {}) {
    return sumRows(await queryMeterRows(meterSlug, {
      subject: tokenSubject(token),
      from,
      to,
    }));
  }

  async function recordRequest(token, event = {}) {
    if (!config.enabled || !token?.id) return {enabled: false};

    const requestId = event.id || event.requestId || crypto.randomUUID();
    const cloudEvent = {
      id: `u-ai-${requestId}`,
      source: config.eventSource,
      specversion: "1.0",
      type: config.eventType,
      subject: tokenSubject(token),
      time: event.createdAt || new Date().toISOString(),
      data: {
        request_count: 1,
        tokens: Number(event.totalTokens || 0),
        prompt_tokens: Number(event.promptTokens || 0),
        completion_tokens: Number(event.completionTokens || event.responseTokens || 0),
        price: Number(event.price || 0),
        model: event.model || "u-ai-ragflow",
        source: event.source || "api",
        status: event.status || "success",
        http_status: Number(event.httpStatus || 200),
        error_type: event.errorType || "",
        error_message: event.errorMessage || "",
        failure_stage: event.failureStage || "",
        latency_ms: Number(event.latencyMs || 0),
        gateway_request_id: event.gatewayRequestId || "",
        upstream_response_id: event.upstreamResponseId || event.responseId || "",
        token_id: token.id,
        token_name: token.name || token.id,
      },
    };

    await request("/api/v1/events", {
      method: "POST",
      headers: {"Content-Type": "application/cloudevents-batch+json"},
      body: JSON.stringify([cloudEvent]),
    });

    return {enabled: true, subject: cloudEvent.subject};
  }

  async function getLimitStatus(token, pendingTokens = 0) {
    if (!config.enabled) return null;

    const nowDate = now();
    const limits = token?.limits || {};
    const [totalTokens, requestsPerMinute, requestsPerHour, requestsPerDay, tokensPerDay] = await Promise.all([
      queryUsage(config.meterSlug, token, {from: "1970-01-01T00:00:00.000Z", to: nowDate}),
      queryUsage(config.requestMeterSlug, token, {from: oneMinuteAgo(nowDate), to: nowDate}),
      queryUsage(config.requestMeterSlug, token, {from: oneHourAgo(nowDate), to: nowDate}),
      queryUsage(config.requestMeterSlug, token, {from: startOfToday(nowDate), to: nowDate}),
      queryUsage(config.meterSlug, token, {from: startOfToday(nowDate), to: nowDate}),
    ]);

    const checks = [
      {key: "totalTokens", label: "Observed token quota", used: totalTokens, projected: totalTokens + Number(pendingTokens || 0), limit: Number(limits.totalTokens || 0)},
      {key: "requestsPerMinute", label: "Requests / minute", used: requestsPerMinute, projected: requestsPerMinute + 1, limit: Number(limits.requestsPerMinute || 0)},
      {key: "requestsPerHour", label: "Requests / hour", used: requestsPerHour, projected: requestsPerHour + 1, limit: Number(limits.requestsPerHour || 0)},
      {key: "requestsPerDay", label: "Requests / day", used: requestsPerDay, projected: requestsPerDay + 1, limit: Number(limits.requestsPerDay || 0)},
      {key: "tokensPerDay", label: "Observed tokens / day", used: tokensPerDay, projected: tokensPerDay + Number(pendingTokens || 0), limit: Number(limits.tokensPerDay || 0)},
    ].map((check) => formatLimitCheck(check));
    const blocked = checks.filter((check) => check.blocked);

    return {
      allowed: token?.status !== "Active" ? false : blocked.length === 0,
      reasons: [
        ...(token?.status !== "Active" ? ["Token is inactive"] : []),
        ...blocked.map((check) => `${check.label} limit reached (${Math.floor(check.used)}/${check.limit})`),
      ],
      checks,
      limits,
      metering: {
        provider: "openmeter",
        status: "active",
        subject: tokenSubject(token),
        meterSlug: config.meterSlug,
      },
    };
  }

  async function getTokenMetrics({tokens = [], periodDays = 7, selectedTokenId = "all"} = {}) {
    const normalizedDays = [1, 7, 30, 90].includes(Number(periodDays)) ? Number(periodDays) : 7;
    const metrics = emptyMetrics({
      periodDays: normalizedDays,
      selectedTokenId,
      enabled: config.enabled,
      source: config.enabled ? "openmeter-apisix-events" : "openmeter-disabled",
    });

    for (const token of tokens) {
      metrics.byToken[token.id] = emptyTotals();
      metrics.requestByToken[token.id] = metrics.byToken[token.id];
    }

    if (!config.enabled || tokens.length === 0) return metrics;

    const selectedIds = new Set((selectedTokenId && selectedTokenId !== "all")
      ? tokens.filter((token) => token.id === selectedTokenId).map((token) => token.id)
      : tokens.map((token) => token.id));
    const from = rangeStartForDays(normalizedDays);
    const to = now();
    const windowSize = normalizedDays === 1 ? "HOUR" : "DAY";

    const [totalRows, promptRows, completionRows, costRows, requestRows, limitEntries] = await Promise.all([
      queryRowsForTokens(config.meterSlug, {tokens, from, to, windowSize}),
      queryRowsForTokens(config.promptMeterSlug, {tokens, from, to, windowSize}),
      queryRowsForTokens(config.completionMeterSlug, {tokens, from, to, windowSize}),
      queryRowsForTokens(config.costMeterSlug, {tokens, from, to, windowSize}),
      queryRowsForTokens(config.requestMeterSlug, {
        tokens,
        from,
        to,
        windowSize,
        groupBy: ["status", "http_status", "error_type", "failure_stage"],
      }),
      Promise.all(tokens.map(async (token) => [token.id, await getLimitStatus(token, 0)])),
    ]);

    metrics.limitByToken = Object.fromEntries(limitEntries);

    totalRows.forEach((row) => addTokenValue(metrics.byToken, tokenIdFromRow(row), "totalTokens", row.value));
    promptRows.forEach((row) => addTokenValue(metrics.byToken, tokenIdFromRow(row), "promptTokens", row.value));
    completionRows.forEach((row) => addTokenValue(metrics.byToken, tokenIdFromRow(row), "responseTokens", row.value));
    costRows.forEach((row) => addTokenValue(metrics.byToken, tokenIdFromRow(row), "price", row.value));

    requestRows.forEach((row) => {
      const tokenId = tokenIdFromRow(row);
      const status = normalizeStatus(row?.groupBy?.status, row?.groupBy?.http_status);
      const value = Number(row?.value || 0);
      addTokenValue(metrics.byToken, tokenId, "requests", value);
      addTokenValue(metrics.byToken, tokenId, status === "success" ? "success" : "failed", value);
    });

    Object.values(metrics.byToken).forEach((summary) => {
      summary.successRate = summary.requests > 0 ? (summary.success / summary.requests) * 100 : null;
    });

    for (const summary of Object.values(metrics.byToken)) {
      metrics.totals.requests += summary.requests;
      metrics.totals.success += summary.success;
      metrics.totals.failed += summary.failed;
      metrics.totals.promptTokens += summary.promptTokens;
      metrics.totals.responseTokens += summary.responseTokens;
      metrics.totals.totalTokens += summary.totalTokens;
      metrics.totals.price += summary.price;
    }
    metrics.totals.successRate = metrics.totals.requests > 0 ? (metrics.totals.success / metrics.totals.requests) * 100 : null;

    for (const [tokenId, summary] of Object.entries(metrics.byToken)) {
      if (!selectedIds.has(tokenId)) continue;
      metrics.selectedTotals.requests += summary.requests;
      metrics.selectedTotals.success += summary.success;
      metrics.selectedTotals.failed += summary.failed;
      metrics.selectedTotals.promptTokens += summary.promptTokens;
      metrics.selectedTotals.responseTokens += summary.responseTokens;
      metrics.selectedTotals.totalTokens += summary.totalTokens;
      metrics.selectedTotals.price += summary.price;
    }
    metrics.selectedTotals.successRate = metrics.selectedTotals.requests > 0 ? (metrics.selectedTotals.success / metrics.selectedTotals.requests) * 100 : null;

    const usageByKey = new Map(metrics.usageSeries.map((bucket) => [bucket.key, bucket]));
    totalRows.forEach((row) => addSeriesValue(usageByKey, row, normalizedDays, selectedIds, "totalTokens"));
    promptRows.forEach((row) => addSeriesValue(usageByKey, row, normalizedDays, selectedIds, "promptTokens"));
    completionRows.forEach((row) => addSeriesValue(usageByKey, row, normalizedDays, selectedIds, "responseTokens"));
    costRows.forEach((row) => addSeriesValue(usageByKey, row, normalizedDays, selectedIds, "price"));

    const requestByKey = new Map(metrics.requestSeries.map((bucket) => [bucket.key, bucket]));
    const failedStatusSeries = buildBuckets(normalizedDays);
    const failedStatusByKey = new Map(failedStatusSeries.map((bucket) => [bucket.key, bucket]));
    const failedStatusCodes = new Set();
    const failureCounts = {};

    requestRows.forEach((row) => {
      const tokenId = tokenIdFromRow(row);
      if (!selectedIds.has(tokenId)) return;

      const date = new Date(row?.windowStart || "");
      if (Number.isNaN(date.getTime())) return;

      const key = bucketKeyFor(date, normalizedDays);
      const status = normalizeStatus(row?.groupBy?.status, row?.groupBy?.http_status);
      const value = Number(row?.value || 0);
      const bucket = requestByKey.get(key);

      if (bucket) {
        if (status === "success") bucket.success += value;
        else bucket.failed += value;
        bucket.total += value;
        bucket.requests += value;
      }

      const usageBucket = usageByKey.get(key);
      if (usageBucket) usageBucket.requests += value;

      if (status !== "success") {
        const httpStatus = String(row?.groupBy?.http_status || "unknown");
        const statusKey = `status_${httpStatus.replace(/[^a-zA-Z0-9]/g, "_")}`;
        const failureType = row?.groupBy?.error_type || row?.groupBy?.failure_stage || "unknown";
        const failureBucket = failedStatusByKey.get(key);
        failedStatusCodes.add(httpStatus);
        failureCounts[failureType] = (failureCounts[failureType] || 0) + value;
        if (failureBucket) failureBucket[statusKey] = Number(failureBucket[statusKey] || 0) + value;
      }
    });

    metrics.requestSeries = metrics.requestSeries.map((bucket) => ({
      ...bucket,
      successRate: bucket.total > 0 ? (bucket.success / bucket.total) * 100 : null,
    }));
    metrics.failedStatusChart = {
      lines: [...failedStatusCodes].sort().map((statusCode, index) => ({
        key: `status_${statusCode.replace(/[^a-zA-Z0-9]/g, "_")}`,
        label: statusCode === "unknown" ? "Unknown status" : `HTTP ${statusCode}`,
        className: `line-status-${index % 6}`,
      })),
      series: failedStatusSeries,
    };
    metrics.failureBreakdown = Object.entries(failureCounts)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 6);

    return metrics;
  }

  return {
    enabled: config.enabled,
    config,
    recordRequest,
    getLimitStatus,
    getTokenMetrics,
  };
}
