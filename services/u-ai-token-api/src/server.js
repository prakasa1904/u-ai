import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import {createOpenMeterClient} from "./openmeter.js";

const port = Number(process.env.PORT || 3000);
const stateFile = process.env.U_AI_STATE_FILE || "/data/tokens.json";
const adminKey = process.env.U_AI_ADMIN_KEY || "dev-admin-key";
const cookieName = "u_ai_session";
const appLocale = "en-US";
const autoProvisionDefaultToken = String(process.env.U_AI_AUTO_PROVISION_DEFAULT_TOKEN || "true").toLowerCase() !== "false";

const gateway = {
  publicApiBaseUrl: trimTrailingSlash(process.env.U_AI_GATEWAY_API_BASE_URL || "http://localhost:7080/api/v1"),
  internalApiBaseUrl: trimTrailingSlash(process.env.U_AI_GATEWAY_INTERNAL_API_BASE_URL || "http://apisix:9080/api/v1"),
  publicRagflowApiBaseUrl: trimTrailingSlash(process.env.U_AI_RAGFLOW_GATEWAY_API_BASE_URL || "http://localhost:7080/ragflow/api/v1"),
  apisixAdminBaseUrl: trimTrailingSlash(process.env.APISIX_ADMIN_BASE_URL || "http://apisix:9180/apisix/admin"),
  apisixAdminKey: process.env.APISIX_ADMIN_KEY || "dev-apisix-admin-key",
};

const openMeter = createOpenMeterClient({
  enabled: process.env.OPENMETER_ENABLED || "true",
  baseUrl: process.env.OPENMETER_BASE_URL || "http://openmeter:8888",
  apiToken: process.env.OPENMETER_API_TOKEN || "",
  failClosed: process.env.OPENMETER_FAIL_CLOSED || "true",
  meterSlug: process.env.OPENMETER_METER_SLUG || "tokens_total",
  requestMeterSlug: process.env.OPENMETER_REQUEST_METER_SLUG || "requests_total",
  promptMeterSlug: process.env.OPENMETER_PROMPT_METER_SLUG || "prompt_tokens_total",
  completionMeterSlug: process.env.OPENMETER_COMPLETION_METER_SLUG || "completion_tokens_total",
  costMeterSlug: process.env.OPENMETER_COST_METER_SLUG || "cost_total",
  eventType: process.env.OPENMETER_EVENT_TYPE || "prompt",
  eventSource: process.env.OPENMETER_EVENT_SOURCE || "u-ai",
  timeoutMs: process.env.OPENMETER_TIMEOUT_MS || 2500,
});

const ragflow = {
  internalApiBaseUrl: trimTrailingSlash(process.env.RAGFLOW_INTERNAL_API_BASE_URL || "http://ragflow:9380"),
  publicBaseUrl: trimTrailingSlash(process.env.RAGFLOW_PUBLIC_BASE_URL || "http://localhost:29380"),
  apiKey: process.env.RAGFLOW_API_KEY || "replace-with-ragflow-api-key",
  chatId: process.env.RAGFLOW_CHAT_ID || "replace-with-ragflow-chat-id",
  datasetId: process.env.RAGFLOW_DATASET_ID || "",
  model: process.env.U_AI_MODEL || "u-ai-ragflow",
};

const dummyModel = {
  internalApiBaseUrl: trimTrailingSlash(process.env.DUMMY_MODEL_INTERNAL_API_BASE_URL || "http://dummy-model:8000"),
  apiKey: process.env.DUMMY_MODEL_API_KEY || "local-dummy-key",
};

const casdoor = {
  baseUrl: trimTrailingSlash(process.env.CASDOOR_BASE_URL || "http://casdoor:8000"),
  publicBaseUrl: trimTrailingSlash(process.env.CASDOOR_PUBLIC_BASE_URL || "http://localhost:28000"),
  organization: process.env.CASDOOR_ORGANIZATION || "ifm",
  application: process.env.CASDOOR_APPLICATION || "u-ai",
  clientId: process.env.CASDOOR_CLIENT_ID || "u-ai-client",
  clientSecret: process.env.CASDOOR_CLIENT_SECRET || "u-ai-secret",
  redirectUri: process.env.CASDOOR_REDIRECT_URI || "http://u-ai.local/callback",
};

const profileColumns = [
  "displayName",
  "firstName",
  "lastName",
  "email",
  "phone",
  "countryCode",
  "region",
  "location",
  "address",
  "affiliation",
  "title",
  "homepage",
  "bio",
  "tag",
  "language",
  "gender",
  "birthday",
  "education",
  "avatar",
  "updatedTime",
];

function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/g, "");
}

function isPlaceholder(value) {
  return !value || String(value).includes("replace-with");
}

function isRagflowChatConfigured() {
  return !isPlaceholder(ragflow.apiKey) && !isPlaceholder(ragflow.chatId);
}

function now() {
  return new Date().toISOString();
}

function randomId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

function randomSecret(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString("base64url");
}

function hashSecret(secret) {
  return crypto.createHash("sha256").update(String(secret || "")).digest("hex");
}

function normalizeLimits(limits = {}) {
  const budget = Number(limits.maxBudgetUsd || 0);

  return {
    totalTokens: Math.max(0, Math.floor(Number(limits.totalTokens || 0))),
    requestsPerMinute: Math.max(0, Math.floor(Number(limits.requestsPerMinute || 0))),
    requestsPerHour: Math.max(0, Math.floor(Number(limits.requestsPerHour || 0))),
    requestsPerDay: Math.max(0, Math.floor(Number(limits.requestsPerDay || 0))),
    tokensPerDay: Math.max(0, Math.floor(Number(limits.tokensPerDay || 0))),
    maxBudgetUsd: Number.isFinite(budget) ? Math.max(0, Math.round(budget * 1000000) / 1000000) : 0,
  };
}

function normalizeState(state = {}) {
  return {
    version: 1,
    sessions: Array.isArray(state.sessions) ? state.sessions : [],
    tokens: Array.isArray(state.tokens) ? state.tokens.map((token) => ({
      ...token,
      status: token.status || "Active",
      value: token.value || "",
      secretHash: token.secretHash || hashSecret(token.value || ""),
      apisixConsumer: token.apisixConsumer || token.id || "",
      credentialProvider: "apisix-key-auth",
      limits: normalizeLimits(token.limits || {}),
    })) : [],
    chats: Array.isArray(state.chats) ? state.chats : [],
    messages: Array.isArray(state.messages) ? state.messages : [],
    requestEvents: Array.isArray(state.requestEvents) ? state.requestEvents : [],
  };
}

async function readState() {
  try {
    const raw = await fs.readFile(stateFile, "utf8");
    return normalizeState(JSON.parse(raw));
  } catch {
    return normalizeState();
  }
}

async function writeState(state) {
  await fs.mkdir(path.dirname(stateFile), {recursive: true});
  const tempFile = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempFile, `${JSON.stringify(normalizeState(state), null, 2)}\n`);
  await fs.rename(tempFile, stateFile);
}

function publicToken(token) {
  const {secretHash, ...rest} = token;
  return rest;
}

function publicAccountFromSession(session) {
  return {
    owner: session.organization || casdoor.organization,
    name: session.username,
    displayName: session.displayName || session.username,
    email: session.email || "",
    language: session.language || "en",
    createdTime: session.createdAt || "",
    updatedTime: session.updatedAt || "",
    lastSigninTime: session.lastSigninAt || "",
  };
}

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": headers["Access-Control-Allow-Origin"] || "*",
    "Access-Control-Allow-Credentials": "true",
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function sendOk(response, data, headers = {}) {
  sendJson(response, 200, {status: "ok", data}, headers);
}

function sendError(response, status, message, type = "invalid_request_error") {
  sendJson(response, status, {status: "error", msg: message, error: {message, type}});
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readJson(request) {
  const raw = (await readBody(request)).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function parseCookies(request) {
  return Object.fromEntries(String(request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf("=");
      return index >= 0 ? [part.slice(0, index), decodeURIComponent(part.slice(index + 1))] : [part, ""];
    }));
}

function sessionCookie(value, maxAge = 60 * 60 * 24 * 14) {
  return `${cookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function expiredSessionCookie() {
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function requireAdmin(request, response) {
  if (request.headers["x-u-ai-admin-key"] !== adminKey) {
    sendError(response, 401, "Missing or invalid admin key", "authentication_error");
    return false;
  }

  return true;
}

async function requireUser(request, response) {
  const sessionId = parseCookies(request)[cookieName];
  if (!sessionId) {
    sendError(response, 401, "Please sign in first", "authentication_error");
    return null;
  }

  const state = await readState();
  const session = state.sessions.find((item) => item.id === sessionId && new Date(item.expiresAt).getTime() > Date.now());
  if (!session) {
    sendError(response, 401, "Please sign in first", "authentication_error");
    return null;
  }

  return {state, session};
}

async function requestJson(url, {method = "GET", headers = {}, body} = {}) {
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : body,
  });
  const text = await response.text();
  let payload = null;

  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.status === "error") {
    const error = new Error(payload?.msg || payload?.error?.message || text || `${response.status} ${response.statusText}`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload;
}

async function casdoorLoginCode({username, password}) {
  const state = `u-ai-${Date.now()}-${randomSecret(6)}`;
  const query = new URLSearchParams({
    clientId: casdoor.clientId,
    responseType: "code",
    redirectUri: casdoor.redirectUri,
    type: "code",
    scope: "profile",
    state,
    nonce: "",
    code_challenge_method: "",
    code_challenge: "",
  });
  const payload = await requestJson(`${casdoor.baseUrl}/api/login?${query.toString()}`, {
    method: "POST",
    headers: {"Content-Type": "text/plain;charset=UTF-8", "Accept-Language": "en"},
    body: JSON.stringify({
      username,
      password,
      organization: casdoor.organization,
      application: casdoor.application,
      signinMethod: "Password",
      type: "code",
      language: "",
    }),
  });

  if (!payload?.data) {
    throw new Error("Casdoor login did not return a sign-in code");
  }

  return {code: payload.data, state};
}

async function casdoorSignup({username, displayName, password}) {
  const state = `u-ai-signup-${Date.now()}-${randomSecret(6)}`;
  const query = new URLSearchParams({
    clientId: casdoor.clientId,
    responseType: "code",
    redirectUri: casdoor.redirectUri,
    type: "code",
    scope: "profile",
    state,
    nonce: "",
    code_challenge_method: "",
    code_challenge: "",
  });
  const payload = await requestJson(`${casdoor.baseUrl}/api/signup?${query.toString()}`, {
    method: "POST",
    headers: {"Content-Type": "text/plain;charset=UTF-8", "Accept-Language": "en"},
    body: JSON.stringify({
      username,
      name: displayName || username,
      password,
      organization: casdoor.organization,
      application: casdoor.application,
      type: "code",
      language: "",
    }),
  });

  if (!payload?.data) {
    throw new Error("Casdoor registration did not return a sign-in code");
  }

  return {code: payload.data, state};
}

async function exchangeCasdoorToken(code) {
  if (!casdoor.clientSecret) return "";

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: casdoor.clientId,
    client_secret: casdoor.clientSecret,
    code,
    redirect_uri: casdoor.redirectUri,
  });

  const payload = await requestJson(`${casdoor.baseUrl}/api/login/oauth/access_token`, {
    method: "POST",
    headers: {"Content-Type": "application/x-www-form-urlencoded", Accept: "application/json"},
    body: body.toString(),
  });

  return payload?.access_token || "";
}

async function casdoorGetUser(session) {
  const id = `${session.organization || casdoor.organization}/${session.username}`;
  if (!session.accessToken) return publicAccountFromSession(session);

  const payload = await requestJson(`${casdoor.baseUrl}/api/get-user?id=${encodeURIComponent(id)}`, {
    headers: {Authorization: `Bearer ${session.accessToken}`},
  });

  const user = payload?.data || {};
  return {
    owner: user.owner || session.organization || casdoor.organization,
    name: user.name || session.username,
    displayName: user.displayName || user.display_name || session.displayName || session.username,
    email: user.email || "",
    phone: user.phone || "",
    countryCode: user.countryCode || "",
    region: user.region || "",
    location: user.location || "",
    title: user.title || "",
    affiliation: user.affiliation || "",
    homepage: user.homepage || "",
    avatar: user.avatar || "",
    bio: user.bio || "",
    language: user.language || "en",
    gender: user.gender || "",
    birthday: user.birthday || "",
    education: user.education || "",
    createdTime: user.createdTime || user.created_time || session.createdAt || "",
    updatedTime: user.updatedTime || user.updated_time || session.updatedAt || "",
    lastSigninTime: user.lastSigninTime || user.last_signin_time || session.lastSigninAt || "",
    password: user.password || "***",
  };
}

async function casdoorUpdateUser(session, updates) {
  if (!session.accessToken) {
    throw new Error("Please sign out and sign in again before saving your profile.");
  }

  const current = await casdoorGetUser(session);
  const id = `${current.owner}/${current.name}`;
  const query = new URLSearchParams({
    id,
    columns: profileColumns.join(","),
  });
  const nextProfile = {
    ...current,
    ...updates,
    password: current.password || "***",
    updatedTime: now(),
  };

  await requestJson(`${casdoor.baseUrl}/api/update-user?${query.toString()}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      "Content-Type": "text/plain;charset=UTF-8",
    },
    body: JSON.stringify(nextProfile),
  });

  return nextProfile;
}

async function apisixRequest(pathname, {method = "GET", body} = {}) {
  const payload = await requestJson(`${gateway.apisixAdminBaseUrl}${pathname}`, {
    method,
    headers: {
      "X-API-KEY": gateway.apisixAdminKey,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  return payload;
}

function corsPlugin() {
  return {
    allow_origins: "*",
    allow_methods: "GET,POST,PATCH,DELETE,OPTIONS",
    allow_headers: "Authorization,Content-Type,X-Request-Id,X-U-AI-Admin-Key",
  };
}

function requestIdPlugin() {
  return {
    header_name: "X-Request-Id",
    include_in_response: true,
    algorithm: "uuid",
  };
}

function quotaAuthPlugin() {
  return {
    uri: "http://u-ai-token-api:3000/gateway/authorize",
    request_headers: ["Authorization"],
    upstream_headers: ["Authorization", "X-U-AI-Token-Id"],
    client_headers: ["Content-Type"],
    status_on_error: 503,
    timeout: 3000,
    keepalive: true,
  };
}

function gatewayLoggerPlugin() {
  return {
    uri: "http://u-ai-token-api:3000/gateway/events",
    timeout: 3,
    keepalive: true,
    batch_max_size: 1,
    include_req_body: false,
    include_resp_body: true,
  };
}

function openAiProxyPlugins({rewriteTo} = {}) {
  const plugins = {
    cors: corsPlugin(),
    "request-id": requestIdPlugin(),
    "forward-auth": quotaAuthPlugin(),
    "key-auth": {
      header: "Authorization",
      hide_credentials: false,
    },
    "http-logger": gatewayLoggerPlugin(),
  };

  if (rewriteTo) {
    plugins["proxy-rewrite"] = {
      regex_uri: ["^/api/v1/chat/completions$", rewriteTo],
    };
  }

  return plugins;
}

async function ensureGatewayRoutes() {
  const useRagflowChat = isRagflowChatConfigured();

  await apisixRequest("/routes/u-ai-openai-compatible-chat", {
    method: "PUT",
    body: {
      name: useRagflowChat
        ? "U-AI OpenAI-compatible chat through RAGFlow"
        : "U-AI OpenAI-compatible chat through local dummy model",
      uri: "/api/v1/chat/completions",
      priority: 30,
      plugins: openAiProxyPlugins({
        rewriteTo: useRagflowChat
          ? `/api/v1/openai/${ragflow.chatId}/chat/completions`
          : "/v1/chat/completions",
      }),
      upstream: {
        type: "roundrobin",
        nodes: useRagflowChat
          ? {"ragflow:9380": 1}
          : {"dummy-model:8000": 1},
      },
    },
  });

  await apisixRequest("/routes/u-ai-ragflow-openai", {
    method: "PUT",
    body: {
      name: "U-AI direct RAGFlow OpenAI-compatible APIs",
      uri: "/api/v1/openai/*",
      priority: 20,
      plugins: openAiProxyPlugins(),
      upstream: {
        type: "roundrobin",
        nodes: {
          "ragflow:9380": 1,
        },
      },
    },
  });

  await apisixRequest("/routes/u-ai-ragflow-http-api", {
    method: "PUT",
    body: {
      name: "U-AI direct RAGFlow HTTP APIs",
      uri: "/ragflow/api/v1/*",
      priority: 20,
      plugins: {
        ...openAiProxyPlugins(),
        "proxy-rewrite": {
          regex_uri: ["^/ragflow/(.*)", "/$1"],
        },
      },
      upstream: {
        type: "roundrobin",
        nodes: {
          "ragflow:9380": 1,
        },
      },
    },
  });

  await apisixRequest("/routes/u-ai-token-admin", {
    method: "PUT",
    body: {
      name: "U-AI token admin API",
      uris: ["/admin/*", "/health"],
      priority: 10,
      plugins: {
        cors: corsPlugin(),
        "request-id": requestIdPlugin(),
      },
      upstream: {
        type: "roundrobin",
        nodes: {
          "u-ai-token-api:3000": 1,
        },
      },
    },
  });

  return {syncedAt: now()};
}

function limitPluginFor(limits) {
  const clean = normalizeLimits(limits);
  const count = clean.requestsPerMinute || clean.requestsPerDay || clean.requestsPerHour;
  if (!count) return null;

  const timeWindow = clean.requestsPerMinute ? 60 : clean.requestsPerHour ? 3600 : 86400;
  return {
    count,
    time_window: timeWindow,
    key_type: "var",
    key: "consumer_name",
    rejected_code: 429,
    rejected_msg: "Token request limit reached",
    policy: "local",
    show_limit_quota_header: true,
  };
}

async function syncTokenToApisix(token) {
  const consumer = token.apisixConsumer || token.id;

  if (token.status !== "Active") {
    await apisixRequest(`/consumers/${encodeURIComponent(consumer)}`, {method: "DELETE"}).catch(() => null);
    return {consumer, status: "deleted"};
  }

  const plugins = {
    "key-auth": {
      key: `Bearer ${token.value}`,
    },
  };
  const limitPlugin = limitPluginFor(token.limits);
  if (limitPlugin) {
    plugins["limit-count"] = limitPlugin;
  }

  await apisixRequest(`/consumers/${encodeURIComponent(consumer)}`, {
    method: "PUT",
    body: {
      username: consumer,
      desc: token.name || token.id,
      labels: {
        "u-ai-token-id": token.id,
        "u-ai-user": token.userId || "",
      },
      plugins,
    },
  });

  return {consumer, status: "active"};
}

async function syncAllTokensToApisix(state) {
  const results = [];
  for (const token of state.tokens) {
    results.push(await syncTokenToApisix(token).catch((error) => ({
      consumer: token.apisixConsumer || token.id,
      status: "error",
      error: error.message,
    })));
  }
  return results;
}

function tokenForUser(state, session) {
  return state.tokens.filter((token) => token.userId === session.username || token.owner === session.username);
}

function createToken({name, limits, session}) {
  const id = randomId("tok");
  const secret = `uai_${randomSecret(32)}`;
  const createdAt = now();

  return {
    id,
    owner: session.organization || casdoor.organization,
    userId: session.username,
    name: name || `Token ${createdAt.slice(0, 10)}`,
    value: secret,
    prefix: secret.slice(0, 12),
    secretHash: hashSecret(secret),
    apisixConsumer: id,
    credentialProvider: "apisix-key-auth",
    provider: "APISIX",
    status: "Active",
    limits: normalizeLimits(limits),
    createdAt,
    updatedAt: createdAt,
    lastUsedAt: "",
  };
}

async function ensureDefaultTokenForUser(state, session) {
  if (!autoProvisionDefaultToken) {
    return null;
  }

  const tokens = tokenForUser(state, session);
  if (tokens.length > 0) {
    return null;
  }

  const token = {
    ...createToken({
      name: "Default UI Token",
      limits: {},
      session,
    }),
    isDefault: true,
  };

  state.tokens.push(token);
  await syncTokenToApisix(token);
  return token;
}

function startOfToday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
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

function rangeStartForDays(days) {
  const today = startOfToday();
  const start = new Date(today);
  start.setDate(today.getDate() - Math.max(0, Number(days || 7) - 1));
  return start;
}

function buildBuckets(days) {
  if (Number(days) === 1) {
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
  return Array.from({length: Number(days || 7)}, (_, index) => {
    const offset = Number(days || 7) - 1 - index;
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    return {
      key: localDateKey(date),
      label: new Intl.DateTimeFormat(appLocale, Number(days) <= 7 ? {weekday: "short"} : {month: "short", day: "numeric"}).format(date),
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

function bucketKeyFor(date, days) {
  return Number(days) === 1 ? localHourKey(date) : localDateKey(date);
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

function addEventToTotals(totals, event) {
  totals.requests += 1;
  if (event.status === "success") totals.success += 1;
  else totals.failed += 1;
  totals.promptTokens += Number(event.promptTokens || 0);
  totals.responseTokens += Number(event.responseTokens || 0);
  totals.totalTokens += Number(event.totalTokens || 0);
  totals.price += Number(event.price || 0);
  totals.successRate = totals.requests > 0 ? (totals.success / totals.requests) * 100 : null;
}

function statusCodeKey(statusCode) {
  return `status_${String(statusCode || "unknown").replace(/[^a-zA-Z0-9]/g, "_")}`;
}

function statusCodeLabel(statusCode) {
  const value = String(statusCode || "unknown").trim();
  return value ? `HTTP ${value}` : "Unknown status";
}

function topEntries(counts, limit = 6) {
  return Object.entries(counts)
    .sort((left, right) => right[1] - left[1])
    .slice(0, limit);
}

function tokenLogSummary(events) {
  return events.reduce((summary, event) => {
    summary.total += 1;
    summary.promptTokens += Number(event.promptTokens || 0);
    summary.responseTokens += Number(event.responseTokens || 0);
    summary.totalTokens += Number(event.totalTokens || 0);
    if (event.status === "success") summary.success += 1;
    else {
      summary.failed += 1;
      if (!summary.lastFailureAt || event.createdAt > summary.lastFailureAt) {
        summary.lastFailureAt = event.createdAt || "";
        summary.lastFailureReason = event.errorMessage || event.errorType || event.failureStage || "Failed";
      }
    }
    if (!summary.lastSeenAt || String(event.createdAt || "").localeCompare(summary.lastSeenAt) > 0) {
      summary.lastSeenAt = event.createdAt || "";
    }
    return summary;
  }, {
    total: 0,
    success: 0,
    failed: 0,
    promptTokens: 0,
    responseTokens: 0,
    totalTokens: 0,
    lastSeenAt: "",
    lastFailureAt: "",
    lastFailureReason: "",
  });
}

function requestEventFromUsage(usage) {
  return {
    id: usage.id || randomId("req"),
    tokenId: usage.tokenId || "",
    createdAt: usage.createdAt || now(),
    source: usage.source || "ui-chat",
    status: usage.status || "success",
    httpStatus: usage.httpStatus || 200,
    gatewayRequestId: usage.gatewayRequestId || "",
    upstreamResponseId: usage.upstreamResponseId || usage.responseId || "",
    errorType: usage.errorType || "",
    errorMessage: usage.errorMessage || "",
    failureStage: usage.failureStage || "",
    promptTokens: Number(usage.promptTokens || 0),
    responseTokens: Number(usage.responseTokens || usage.completionTokens || 0),
    completionTokens: Number(usage.responseTokens || usage.completionTokens || 0),
    totalTokens: Number(usage.totalTokens || 0),
    price: Number(usage.price || 0),
    model: usage.model || ragflow.model,
    modelProvider: usage.modelProvider || "RAGFlow",
    latencyMs: Number(usage.latencyMs || 0),
    chatName: usage.chatName || "",
    chatTitle: usage.chatTitle || "",
    historyKey: usage.historyKey || ragflow.chatId,
    endpoint: usage.endpoint || "/api/v1/chat/completions",
    method: usage.method || "POST",
  };
}

function parseJsonMaybe(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  if (typeof value !== "string") return null;

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function gatewayResponseBody(payload) {
  return payload?.response?.body ||
    payload?.response_body ||
    payload?.resp_body ||
    payload?.body ||
    "";
}

function gatewayResponseJson(payload) {
  return parseJsonMaybe(gatewayResponseBody(payload));
}

function headerValue(headers = {}, name) {
  const lowerName = String(name || "").toLowerCase();
  const match = Object.entries(headers || {}).find(([key]) => String(key).toLowerCase() === lowerName);
  return match ? String(match[1] || "") : "";
}

function usageFromGatewayPayload(payload) {
  const parsed = gatewayResponseJson(payload);
  const usage = parsed?.usage || parsed?.data?.usage || {};
  const promptTokens = Number(usage.prompt_tokens || usage.promptTokens || 0);
  const responseTokens = Number(usage.completion_tokens || usage.responseTokens || usage.completionTokens || 0);
  const totalTokens = Number(usage.total_tokens || usage.totalTokens || promptTokens + responseTokens || 0);

  return {
    promptTokens,
    responseTokens,
    completionTokens: responseTokens,
    totalTokens,
  };
}

function tokenFromAuthorization(state, authorization) {
  const raw = String(authorization || "").trim();
  const secret = raw.replace(/^Bearer\s+/i, "").trim();

  return state.tokens.find((token) => token.value === secret || `Bearer ${token.value}` === raw);
}

function upstreamAuthorizationForGatewayPath(pathname) {
  const pathOnly = String(pathname || "").split("?")[0];
  if (pathOnly === "/api/v1/chat/completions" && !isRagflowChatConfigured()) {
    return `Bearer ${dummyModel.apiKey}`;
  }

  return `Bearer ${ragflow.apiKey}`;
}

function normalizeGatewayEvent(payload, state) {
  const responseStatus = Number(
    payload?.response?.status ||
    payload?.status ||
    payload?.var?.status ||
    payload?.upstream_status ||
    0,
  );
  const consumer = String(
    payload?.consumer_name ||
    payload?.consumer?.username ||
    payload?.consumer?.name ||
    payload?.var?.consumer_name ||
    payload?.request?.headers?.["x-consumer-username"] ||
    "",
  );
  const token = state.tokens.find((item) => item.apisixConsumer === consumer || item.id === consumer);
  if (!token) return null;

  const request = payload?.request || {};
  const requestHeaders = request.headers || payload?.request_headers || {};
  const responseHeaders = payload?.response?.headers || payload?.response_headers || {};
  const status = responseStatus && responseStatus < 400 ? "success" : "failed";
  const latencyMs = Number(payload?.latency || payload?.request_time || payload?.var?.request_time || 0);
  const usage = usageFromGatewayPayload(payload);
  const responseJson = gatewayResponseJson(payload);
  const responseErrorMessage = responseJson?.msg || responseJson?.error?.message || "";
  const upstreamResponseId = responseJson?.id || responseJson?.data?.id || "";
  const gatewayRequestId = headerValue(requestHeaders, "x-request-id")
    || headerValue(responseHeaders, "x-request-id")
    || payload?.request_id
    || payload?.var?.request_id
    || "";
  const provider = isRagflowChatConfigured() ? "RAGFlow" : "Dummy Model";

  return {
    id: randomId("gw"),
    tokenId: token.id,
    tokenName: token.name,
    userId: token.userId || "",
    createdAt: now(),
    source: "apisix-gateway",
    status,
    httpStatus: responseStatus || (status === "success" ? 200 : 500),
    gatewayRequestId,
    upstreamResponseId,
    errorType: status === "success" ? "" : `http_${responseStatus || "unknown"}`,
    errorMessage: status === "success" ? "" : responseErrorMessage || `Gateway request failed with HTTP ${responseStatus || "unknown"}`,
    failureStage: status === "success" ? "" : "gateway",
    promptTokens: usage.promptTokens,
    responseTokens: usage.responseTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    price: 0,
    model: ragflow.model,
    modelProvider: provider,
    latencyMs: Math.round(latencyMs > 1000 ? latencyMs : latencyMs * 1000),
    chatName: "",
    chatTitle: "",
    historyKey: isRagflowChatConfigured() ? ragflow.chatId : "local-dummy",
    endpoint: request.uri || payload?.uri || payload?.var?.uri || "",
    method: request.method || payload?.method || payload?.var?.request_method || "",
  };
}

function addOrMergeUsageEvent(state, usageEvent) {
  const usageTime = new Date(usageEvent.createdAt || now()).getTime();
  const candidate = [...state.requestEvents].reverse().find((event) => {
    if (event.tokenId !== usageEvent.tokenId) return false;
    if (event.status !== "success") return false;
    if (!["apisix-gateway", "ui-chat"].includes(event.source)) return false;
    const eventTime = new Date(event.createdAt || "").getTime();
    return Number.isFinite(eventTime) && Math.abs(usageTime - eventTime) < 90 * 1000;
  });

  if (!candidate) {
    state.requestEvents.push(usageEvent);
    return;
  }

  Object.assign(candidate, {
    ...candidate,
    promptTokens: usageEvent.promptTokens,
    responseTokens: usageEvent.responseTokens,
    completionTokens: usageEvent.completionTokens,
    totalTokens: usageEvent.totalTokens,
    price: usageEvent.price,
    gatewayRequestId: usageEvent.gatewayRequestId,
    upstreamResponseId: usageEvent.upstreamResponseId,
    chatName: usageEvent.chatName,
    chatTitle: usageEvent.chatTitle,
    model: usageEvent.model,
    modelProvider: usageEvent.modelProvider,
    historyKey: usageEvent.historyKey,
  });
}

function eventsInRange(events, days) {
  const start = rangeStartForDays(days);
  return events.filter((event) => {
    const date = new Date(event.createdAt || "");
    return !Number.isNaN(date.getTime()) && date >= start;
  });
}

function metricsFromEvents({events, tokens, periodDays, selectedTokenId}) {
  const selectedEvents = selectedTokenId === "all" ? events : events.filter((event) => event.tokenId === selectedTokenId);
  const buckets = buildBuckets(periodDays);
  const bucketMap = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const totals = emptyTotals();
  const selectedTotals = emptyTotals();
  const byToken = {};
  const requestByToken = {};
  const statusCodes = new Set();
  const failedBuckets = buildBuckets(periodDays);
  const failedBucketMap = new Map(failedBuckets.map((bucket) => [bucket.key, bucket]));

  for (const token of tokens) {
    byToken[token.id] = emptyTotals();
    requestByToken[token.id] = {
      total: 0,
      success: 0,
      failed: 0,
      successRate: null,
      lastSuccessAt: "",
      lastFailureAt: "",
      lastFailureReason: "",
    };
  }

  for (const event of events) {
    if (!byToken[event.tokenId]) byToken[event.tokenId] = emptyTotals();
    if (!requestByToken[event.tokenId]) {
      requestByToken[event.tokenId] = {
        total: 0,
        success: 0,
        failed: 0,
        successRate: null,
        lastSuccessAt: "",
        lastFailureAt: "",
        lastFailureReason: "",
      };
    }

    addEventToTotals(totals, event);
    addEventToTotals(byToken[event.tokenId], event);

    const requestSummary = requestByToken[event.tokenId];
    requestSummary.total += 1;
    if (event.status === "success") {
      requestSummary.success += 1;
      requestSummary.lastSuccessAt = event.createdAt || requestSummary.lastSuccessAt;
    } else {
      requestSummary.failed += 1;
      requestSummary.lastFailureAt = event.createdAt || requestSummary.lastFailureAt;
      requestSummary.lastFailureReason = event.errorMessage || event.errorType || event.failureStage || "Failed";
    }
    requestSummary.successRate = requestSummary.total > 0 ? (requestSummary.success / requestSummary.total) * 100 : null;

    const date = new Date(event.createdAt || "");
    const bucket = bucketMap.get(bucketKeyFor(date, periodDays));
    if (bucket) {
      addEventToTotals(bucket, event);
    }
  }

  for (const event of selectedEvents) {
    addEventToTotals(selectedTotals, event);
    const date = new Date(event.createdAt || "");
    if (event.status !== "success") {
      const bucket = failedBucketMap.get(bucketKeyFor(date, periodDays));
      const statusCode = String(event.httpStatus || "unknown");
      if (bucket) {
        const key = statusCodeKey(statusCode);
        bucket[key] = Number(bucket[key] || 0) + 1;
        statusCodes.add(statusCode);
      }
    }
  }

  const sortedStatusCodes = [...statusCodes].sort((left, right) => Number(left) - Number(right));
  const failureCounts = selectedEvents
    .filter((event) => event.status !== "success")
    .reduce((result, event) => {
      const key = event.errorType || event.failureStage || "unknown";
      result[key] = (result[key] || 0) + 1;
      return result;
    }, {});

  return {
    enabled: true,
    source: "apisix-gateway-events",
    selectedTokenId,
    periodDays,
    generatedAt: now(),
    totals,
    selectedTotals,
    byToken,
    requestByToken,
    limitByToken: Object.fromEntries(tokens.map((token) => [token.id, limitStatus(token, events)])),
    usageSeries: buckets,
    requestSeries: buckets,
    failedStatusChart: {
      lines: sortedStatusCodes.map((statusCode, index) => ({
        key: statusCodeKey(statusCode),
        label: statusCodeLabel(statusCode),
        className: `line-status-${index % 6}`,
      })),
      series: failedBuckets,
    },
    failureBreakdown: topEntries(failureCounts),
  };
}

function limitStatus(token, events, pendingTokens = 0) {
  const limits = normalizeLimits(token?.limits || {});
  const tokenEvents = events.filter((event) => event.tokenId === token?.id);
  const nowTime = Date.now();
  const minuteStart = nowTime - 60 * 1000;
  const hourStart = nowTime - 60 * 60 * 1000;
  const dayStart = startOfToday().getTime();
  const used = {
    totalTokens: tokenEvents.reduce((sum, event) => sum + Number(event.totalTokens || 0), 0),
    requestsPerMinute: tokenEvents.filter((event) => new Date(event.createdAt || "").getTime() >= minuteStart).length,
    requestsPerHour: tokenEvents.filter((event) => new Date(event.createdAt || "").getTime() >= hourStart).length,
    requestsPerDay: tokenEvents.filter((event) => new Date(event.createdAt || "").getTime() >= dayStart).length,
    tokensPerDay: tokenEvents
      .filter((event) => new Date(event.createdAt || "").getTime() >= dayStart)
      .reduce((sum, event) => sum + Number(event.totalTokens || 0), 0),
  };
  const checks = [
    {key: "totalTokens", label: "Observed token quota", used: used.totalTokens, projected: used.totalTokens + Number(pendingTokens || 0), limit: limits.totalTokens},
    {key: "requestsPerMinute", label: "Requests / minute", used: used.requestsPerMinute, projected: used.requestsPerMinute + 1, limit: limits.requestsPerMinute},
    {key: "requestsPerHour", label: "Requests / hour", used: used.requestsPerHour, projected: used.requestsPerHour + 1, limit: limits.requestsPerHour},
    {key: "requestsPerDay", label: "Requests / day", used: used.requestsPerDay, projected: used.requestsPerDay + 1, limit: limits.requestsPerDay},
    {key: "tokensPerDay", label: "Observed tokens / day", used: used.tokensPerDay, projected: used.tokensPerDay + Number(pendingTokens || 0), limit: limits.tokensPerDay},
  ].map((check) => ({
    ...check,
    remaining: check.limit > 0 ? Math.max(0, check.limit - check.used) : Infinity,
    exceeded: check.limit > 0 && check.projected > check.limit,
    blocked: check.limit > 0 && check.projected > check.limit,
  }));
  const blocked = checks.filter((check) => check.blocked);

  return {
    allowed: token?.status !== "Active" ? false : blocked.length === 0,
    reasons: [
      ...(token?.status !== "Active" ? ["Token is inactive"] : []),
      ...blocked.map((check) => `${check.label} limit reached (${check.used}/${check.limit})`),
    ],
    checks,
    limits,
  };
}

async function effectiveLimitStatus(token, events, pendingTokens = 0) {
  if (!openMeter.enabled) {
    return limitStatus(token, events, pendingTokens);
  }

  try {
    const status = await openMeter.getLimitStatus(token, pendingTokens);
    return status || limitStatus(token, events, pendingTokens);
  } catch (error) {
    if (openMeter.config.failClosed) {
      return {
        allowed: false,
        reasons: [`OpenMeter quota check failed: ${error.message}`],
        checks: [],
        limits: token?.limits || {},
        metering: {
          provider: "openmeter",
          status: "error",
          error: error.message,
        },
      };
    }

    return {
      ...limitStatus(token, events, pendingTokens),
      metering: {
        provider: "openmeter",
        status: "fallback",
        warning: error.message,
      },
    };
  }
}

function tokenRequestLogs({events, tokens, periodDays, tokenId, limit}) {
  const filtered = eventsInRange(events, periodDays)
    .filter((event) => tokenId === "all" || event.tokenId === tokenId)
    .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))
    .slice(0, limit);
  const byToken = {};

  for (const token of tokens) {
    byToken[token.id] = tokenLogSummary(filtered.filter((event) => event.tokenId === token.id));
  }

  return {
    enabled: true,
    source: "apisix-gateway-events",
    selectedTokenId: tokenId,
    periodDays,
    generatedAt: now(),
    totals: tokenLogSummary(filtered),
    byToken,
    events: filtered,
  };
}

function estimateTextTokens(text) {
  const content = String(text || "").trim();
  return content ? Math.max(1, Math.ceil(content.length / 4)) : 0;
}

function chatTitleFromText(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (!compact) return "New Chat";
  return compact.length > 52 ? compact.slice(0, 52) : compact;
}

function completionText(payload) {
  const message = payload?.choices?.[0]?.message;
  if (typeof message?.content === "string") return message.content;
  if (Array.isArray(message?.content)) {
    return message.content.map((part) => part?.text || "").join("");
  }
  return payload?.choices?.[0]?.text || "";
}

function usageFromCompletion(payload, promptText, answerText) {
  const usage = payload?.usage || {};
  const promptTokens = Number(usage.prompt_tokens || usage.promptTokens || estimateTextTokens(promptText));
  const completionTokens = Number(usage.completion_tokens || usage.completionTokens || usage.responseTokens || estimateTextTokens(answerText));
  return {
    promptTokens,
    completionTokens,
    responseTokens: completionTokens,
    totalTokens: Number(usage.total_tokens || usage.totalTokens || promptTokens + completionTokens),
  };
}

function chatMessagesFromState(messages) {
  return messages
    .filter((message) => message.author === "AI" || message.author)
    .slice(-20)
    .map((message) => ({
      role: message.author === "AI" ? "assistant" : "user",
      content: message.text || "",
    }));
}

async function mergeLatestRequestEvents(state) {
  const latest = await readState().catch(() => null);
  if (!latest) return;

  state.sessions = mergeRecordsByKey(latest.sessions, state.sessions, (session) => session.id);
  state.chats = mergeRecordsByKey(latest.chats, state.chats, (chat) => chat.name);
  state.messages = mergeRecordsByKey(latest.messages, state.messages, (message) => message.name);
  state.requestEvents = mergeRequestEvents(latest.requestEvents, state.requestEvents);

  const latestTokens = new Map((latest.tokens || []).map((token) => [token.id, token]));
  for (const token of state.tokens || []) {
    const latestToken = latestTokens.get(token.id);
    if (latestToken?.lastUsedAt && String(latestToken.lastUsedAt).localeCompare(String(token.lastUsedAt || "")) > 0) {
      token.lastUsedAt = latestToken.lastUsedAt;
    }
  }
}

function mergeRecordsByKey(base = [], overlay = [], keyFn) {
  const records = new Map();
  for (const item of base || []) {
    const key = keyFn(item);
    if (key) records.set(key, item);
  }
  for (const item of overlay || []) {
    const key = keyFn(item);
    if (key) records.set(key, item);
  }
  return [...records.values()];
}

function requestEventKey(event) {
  return event.id || [
    event.tokenId,
    event.createdAt,
    event.endpoint,
    event.status,
    event.totalTokens,
  ].join(":");
}

function mergeRequestEvents(...eventLists) {
  return mergeRecordsByKey(eventLists.flat(), [], requestEventKey)
    .sort((left, right) => String(left.createdAt || "").localeCompare(String(right.createdAt || "")))
    .slice(-5000);
}

async function writeGatewayEventState(eventState) {
  const latest = await readState().catch(() => null);
  if (!latest) {
    await writeState(eventState);
    return;
  }

  const tokenUpdates = new Map((eventState.tokens || []).map((token) => [token.id, token]));
  latest.tokens = (latest.tokens || []).map((token) => {
    const update = tokenUpdates.get(token.id);
    if (!update?.lastUsedAt || String(update.lastUsedAt).localeCompare(String(token.lastUsedAt || "")) <= 0) {
      return token;
    }
    return {...token, lastUsedAt: update.lastUsedAt};
  });
  latest.requestEvents = mergeRequestEvents(latest.requestEvents, eventState.requestEvents);
  await writeState(latest);
}

function sessionOwnsChat(session, chat) {
  return chat.userId === session.username || chat.user === session.username;
}

function chatCountForSession(state, session) {
  return state.chats.filter((chat) => sessionOwnsChat(session, chat)).length;
}

async function handleUiChats(response, context) {
  const chats = context.state.chats
    .filter((chat) => sessionOwnsChat(context.session, chat))
    .sort((left, right) => String(right.updatedTime || right.createdTime || "").localeCompare(String(left.updatedTime || left.createdTime || "")));
  sendOk(response, chats);
}

async function handleUiCreateChat(request, response, context) {
  const body = await readJson(request);
  const store = body.store || {};
  const createdAt = now();
  const chat = {
    owner: context.session.organization || casdoor.organization,
    name: randomId("chat_uai"),
    createdTime: createdAt,
    updatedTime: createdAt,
    displayName: `New Chat - ${chatCountForSession(context.state, context.session) + 1}`,
    store: store.name || "ragflow-default",
    modelProvider: store.modelProvider || ragflow.model,
    organization: context.session.organization || casdoor.organization,
    category: "Default Category",
    type: "AI",
    user: context.session.username,
    userId: context.session.username,
    messageCount: 0,
    needTitle: true,
  };
  context.state.chats.push(chat);
  await writeState(context.state);
  sendOk(response, chat);
}

async function handleUiDeleteChat(response, context, chatName) {
  context.state.chats = context.state.chats.filter((chat) => !(chat.name === chatName && sessionOwnsChat(context.session, chat)));
  context.state.messages = context.state.messages.filter((message) => message.chat !== chatName);
  await writeState(context.state);
  sendOk(response, {deleted: true});
}

async function handleUiUpdateChat(request, response, context, chatName) {
  const body = await readJson(request);
  const chat = context.state.chats.find((item) => item.name === chatName && sessionOwnsChat(context.session, item));
  if (!chat) {
    sendError(response, 404, "Chat was not found");
    return;
  }

  if (body.displayName !== undefined) chat.displayName = String(body.displayName || "").trim() || chat.displayName;
  if (body.store !== undefined) chat.store = String(body.store || "ragflow-default");
  if (body.modelProvider !== undefined) chat.modelProvider = String(body.modelProvider || ragflow.model);
  chat.updatedTime = now();
  await writeState(context.state);
  sendOk(response, chat);
}

async function handleUiMessages(response, context, chatName) {
  const chat = context.state.chats.find((item) => item.name === chatName && sessionOwnsChat(context.session, item));
  if (!chat) {
    sendError(response, 404, "Chat was not found");
    return;
  }

  sendOk(response, context.state.messages.filter((message) => message.chat === chatName && !message.isDeleted));
}

async function handleUiUpdateMessage(request, response, context, messageName) {
  const body = await readJson(request);
  const message = context.state.messages.find((item) => item.name === messageName && item.user === context.session.username);
  if (!message) {
    sendError(response, 404, "Message was not found");
    return;
  }

  if (body.text !== undefined) message.text = String(body.text || "");
  if (body.reasonText !== undefined) message.reasonText = String(body.reasonText || "");
  if (body.errorText !== undefined) message.errorText = String(body.errorText || "");
  await writeState(context.state);
  sendOk(response, message);
}

async function handleUiSendMessage(request, response, context, chatName) {
  const body = await readJson(request);
  const state = context.state;
  const chat = state.chats.find((item) => item.name === chatName && sessionOwnsChat(context.session, item));
  if (!chat) {
    sendError(response, 404, "Chat was not found");
    return;
  }

  const token = state.tokens.find((item) => item.id === body.tokenId && item.userId === context.session.username);
  const promptText = String(body.text || "");
  const pendingTokens = estimateTextTokens(promptText);
  const startedAt = Date.now();

  if (!token || token.status !== "Active") {
    sendError(response, 401, "Invalid or inactive U-AI token", "authentication_error");
    return;
  }

  const model = body.model || chat.modelProvider || ragflow.model;
  const fileName = (body.attachments || [])
    .map((item) => item.filename || item.objectKey || "")
    .filter(Boolean)
    .join(", ");
  const userMessage = {
    owner: context.session.organization || casdoor.organization,
    name: randomId("message_uai"),
    createdTime: now(),
    organization: context.session.organization || casdoor.organization,
    store: chat.store || "ragflow-default",
    user: context.session.username,
    chat: chat.name,
    chatName: chat.name,
    replyTo: "",
    author: context.session.username,
    text: promptText,
    tokenCount: pendingTokens,
    isHidden: false,
    isDeleted: false,
    isAlerted: false,
    isRegenerated: false,
    fileName,
    attachments: Array.isArray(body.attachments) ? body.attachments : [],
    webSearchEnabled: false,
    modelProvider: model,
  };
  state.messages.push(userMessage);

  const history = state.messages.filter((message) => message.chat === chat.name && !message.isDeleted);
  const requestId = randomId("chat_req");
  const upstream = await fetch(`${gateway.internalApiBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token.value}`,
      "Content-Type": "application/json",
      "X-Request-Id": requestId,
    },
    body: JSON.stringify({
      model,
      messages: chatMessagesFromState(history),
      stream: false,
    }),
  });
  const text = await upstream.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = {raw: text};
  }

  if (!upstream.ok) {
    chat.messageCount = state.messages.filter((message) => message.chat === chat.name && !message.isDeleted).length;
    chat.updatedTime = now();
    await mergeLatestRequestEvents(state);
    await writeState(state);
    sendError(response, upstream.status, payload?.error?.message || text.slice(0, 240) || "Model request failed", payload?.error?.type || "upstream_error");
    return;
  }

  const answerText = completionText(payload) || "RAGFlow returned an empty answer.";
  const usage = usageFromCompletion(payload, promptText, answerText);
  const answer = {
    owner: context.session.organization || casdoor.organization,
    name: randomId("message_uai"),
    createdTime: now(),
    organization: context.session.organization || casdoor.organization,
    store: chat.store || "ragflow-default",
    user: context.session.username,
    chat: chat.name,
    chatName: chat.name,
    replyTo: userMessage.name,
    author: "AI",
    text: answerText,
    tokenCount: usage.completionTokens,
    promptTokens: usage.promptTokens,
    responseTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    latencyMs: Date.now() - startedAt,
    isHidden: false,
    isDeleted: false,
    isAlerted: false,
    isRegenerated: false,
    fileName: "",
    webSearchEnabled: false,
    modelProvider: model,
  };
  state.messages.push(answer);
  chat.messageCount = state.messages.filter((message) => message.chat === chat.name && !message.isDeleted).length;
  chat.updatedTime = now();
  chat.modelProvider = model;
  if (chat.needTitle && promptText.trim()) {
    chat.displayName = chatTitleFromText(promptText);
    chat.needTitle = false;
  }

  await mergeLatestRequestEvents(state);
  await writeState(state);
  sendOk(response, chat);
}

async function handleGatewayAuthorize(request, response) {
  const state = await readState();
  const token = tokenFromAuthorization(state, request.headers.authorization);
  const forwardedUri = request.headers["x-forwarded-uri"] || "/api/v1/chat/completions";

  if (!token) {
    sendError(response, 401, "Invalid U-AI token", "authentication_error");
    return;
  }

  const status = await effectiveLimitStatus(token, state.requestEvents, 1);
  if (!status.allowed) {
    const message = status.reasons[0] || "Token limit exceeded";
    sendError(response, 429, message, "rate_limit_error");
    return;
  }

  sendOk(response, {allowed: true, tokenId: token.id}, {
    "Authorization": upstreamAuthorizationForGatewayPath(forwardedUri),
    "X-U-AI-Token-Id": token.id,
  });
}

async function handleUiLogin(request, response) {
  const body = await readJson(request);
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!username || !password) {
    sendError(response, 400, "Username and password are required");
    return;
  }

  const {code} = await casdoorLoginCode({username, password});
  const accessToken = await exchangeCasdoorToken(code).catch(() => "");
  const state = await readState();
  const session = {
    id: randomId("sess"),
    username,
    organization: casdoor.organization,
    displayName: username,
    accessToken,
    createdAt: now(),
    updatedAt: now(),
    lastSigninAt: now(),
    expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
  };
  state.sessions = state.sessions.filter((item) => item.username !== username || item.organization !== casdoor.organization);
  state.sessions.push(session);
  await writeState(state);

  sendOk(response, publicAccountFromSession(session), {"Set-Cookie": sessionCookie(session.id)});
}

async function handleUiRegister(request, response) {
  const body = await readJson(request);
  const username = String(body.username || "").trim();
  const displayName = String(body.displayName || username).trim();
  const password = String(body.password || "");
  if (!username || !password) {
    sendError(response, 400, "Username and password are required");
    return;
  }

  const {code} = await casdoorSignup({username, displayName, password});
  const accessToken = await exchangeCasdoorToken(code).catch(() => "");
  const state = await readState();
  const session = {
    id: randomId("sess"),
    username,
    organization: casdoor.organization,
    displayName,
    accessToken,
    createdAt: now(),
    updatedAt: now(),
    lastSigninAt: now(),
    expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
  };
  state.sessions.push(session);
  await writeState(state);

  sendOk(response, publicAccountFromSession(session), {"Set-Cookie": sessionCookie(session.id)});
}

async function handleTokenAction(request, response, context) {
  const body = await readJson(request);
  const action = body.action || "";
  const state = context.state;
  const session = context.session;
  let token = null;

  if (action === "create-token") {
    token = createToken({name: body.name, limits: body.limits, session});
    state.tokens.push(token);
    await syncTokenToApisix(token);
  } else if (action === "toggle-token") {
    token = state.tokens.find((item) => item.id === body.tokenId && item.userId === session.username);
    if (!token) {
      sendError(response, 404, "Token not found");
      return;
    }
    token.status = token.status === "Active" ? "Inactive" : "Active";
    token.updatedAt = now();
    await syncTokenToApisix(token);
  } else if (action === "update-token-limits") {
    token = state.tokens.find((item) => item.id === body.tokenId && item.userId === session.username);
    if (!token) {
      sendError(response, 404, "Token not found");
      return;
    }
    token.limits = normalizeLimits(body.limits || {});
    token.updatedAt = now();
    await syncTokenToApisix(token);
  } else if (action === "delete-token") {
    token = state.tokens.find((item) => item.id === body.tokenId && item.userId === session.username);
    if (!token) {
      sendError(response, 404, "Token not found");
      return;
    }
    await apisixRequest(`/consumers/${encodeURIComponent(token.apisixConsumer || token.id)}`, {method: "DELETE"}).catch(() => null);
    state.tokens = state.tokens.filter((item) => item.id !== token.id);
    state.requestEvents = state.requestEvents.filter((event) => event.tokenId !== token.id);
  } else if (action === "record-usage") {
    if (openMeter.enabled) {
      await mergeLatestRequestEvents(state);
    } else {
      const event = requestEventFromUsage(body.entry || {});
      if (event.tokenId) {
        addOrMergeUsageEvent(state, event);
        token = state.tokens.find((item) => item.id === event.tokenId);
        if (token) token.lastUsedAt = event.createdAt;
      }
    }
  } else if (action === "record-request") {
    if (openMeter.enabled) {
      await mergeLatestRequestEvents(state);
    } else {
      const event = requestEventFromUsage({...(body.event || {}), source: body.event?.source || "ui-chat"});
      if (event.tokenId) {
        state.requestEvents.push(event);
        token = state.tokens.find((item) => item.id === event.tokenId);
        if (token) token.lastUsedAt = event.createdAt;
      }
    }
  } else {
    sendError(response, 400, `Unknown token action: ${action}`);
    return;
  }

  await writeState(state);
  sendOk(response, {
    token: token ? publicToken(token) : null,
    state: {
      version: 1,
      tokens: tokenForUser(state, session).map(publicToken),
    },
  });
}

async function handleAdminTokenCreate(request, response) {
  const body = await readJson(request);
  const state = await readState();
  const session = {
    username: body.userId || "user",
    organization: body.owner || casdoor.organization,
  };
  const token = createToken({name: body.name, limits: body.limits || body, session});
  state.tokens.push(token);
  await syncTokenToApisix(token);
  await writeState(state);
  sendOk(response, {token: publicToken(token)});
}

async function handleAdminTokenDelete(response, tokenId) {
  const state = await readState();
  const token = state.tokens.find((item) => item.id === tokenId);
  if (!token) {
    sendError(response, 404, "Token not found");
    return;
  }
  await apisixRequest(`/consumers/${encodeURIComponent(token.apisixConsumer || token.id)}`, {method: "DELETE"}).catch(() => null);
  state.tokens = state.tokens.filter((item) => item.id !== token.id);
  state.requestEvents = state.requestEvents.filter((event) => event.tokenId !== token.id);
  await writeState(state);
  sendOk(response, {deleted: token.id});
}

async function route(request, response) {
  const url = new URL(request.url || "/", "http://localhost");

  if (request.method === "OPTIONS") {
    sendJson(response, 204, {}, {
      "Access-Control-Allow-Origin": request.headers.origin || "*",
      "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Authorization,Content-Type,X-U-AI-Admin-Key",
    });
    return;
  }

  try {
      if (request.method === "GET" && url.pathname === "/health") {
        sendOk(response, {
          service: "u-ai-token-api",
          status: "ok",
          model: ragflow.model,
          chatRoute: isRagflowChatConfigured() ? "ragflow" : "dummy-model",
          ragflow: {
            publicBaseUrl: ragflow.publicBaseUrl,
            chatId: ragflow.chatId,
          datasetId: ragflow.datasetId,
        },
        gateway: {
          baseUrl: gateway.publicApiBaseUrl,
          ragflowApiBaseUrl: gateway.publicRagflowApiBaseUrl,
        },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/ui/login") {
      await handleUiLogin(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/ui/register") {
      await handleUiRegister(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/ui/logout") {
      sendOk(response, {signedOut: true}, {"Set-Cookie": expiredSessionCookie()});
      return;
    }

    if (url.pathname.startsWith("/ui/")) {
      const context = await requireUser(request, response);
      if (!context) return;

      if (request.method === "GET" && url.pathname === "/ui/account") {
        sendOk(response, publicAccountFromSession(context.session));
        return;
      }

      if (request.method === "GET" && url.pathname === "/ui/profile") {
        sendOk(response, await casdoorGetUser(context.session));
        return;
      }

      if (request.method === "PATCH" && url.pathname === "/ui/profile") {
        const updates = await readJson(request);
        const profile = await casdoorUpdateUser(context.session, updates);
        context.session.displayName = profile.displayName || profile.name || context.session.username;
        context.session.email = profile.email || "";
        context.session.updatedAt = now();
        await writeState(context.state);
        sendOk(response, profile);
        return;
      }

      if (request.method === "GET" && url.pathname === "/ui/runtime") {
        sendOk(response, {
          model: ragflow.model,
          gatewayBaseUrl: gateway.publicApiBaseUrl,
          ragflowGatewayApiBaseUrl: gateway.publicRagflowApiBaseUrl,
          ragflowChatId: ragflow.chatId,
          ragflowDatasetId: ragflow.datasetId,
          ragflowPublicBaseUrl: ragflow.publicBaseUrl,
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/ui/token-state") {
        const token = await ensureDefaultTokenForUser(context.state, context.session);
        if (token) {
          await writeState(context.state);
        }

        sendOk(response, {
          version: 1,
          tokens: tokenForUser(context.state, context.session).map(publicToken),
        });
        return;
      }

      if (request.method === "POST" && url.pathname === "/ui/token-action") {
        await handleTokenAction(request, response, context);
        return;
      }

      if (request.method === "POST" && url.pathname === "/ui/token-limit-check") {
        const body = await readJson(request);
        const token = context.state.tokens.find((item) => item.id === body.tokenId && item.userId === context.session.username);
        if (!token) {
          sendError(response, 404, "Token not found");
          return;
        }
        const status = await effectiveLimitStatus(token, context.state.requestEvents, Number(body.pendingTokens || 0));
        sendOk(response, {
          ...status,
          state: {
            version: 1,
            tokens: tokenForUser(context.state, context.session).map(publicToken),
          },
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/ui/token-metrics") {
        const periodDays = Number(url.searchParams.get("periodDays") || 7);
        const tokenId = url.searchParams.get("tokenId") || "all";
        const tokens = tokenForUser(context.state, context.session);
        const tokenIds = new Set(tokens.map((token) => token.id));
        const events = eventsInRange(context.state.requestEvents, periodDays).filter((event) => tokenIds.has(event.tokenId));
        if (openMeter.enabled) {
          try {
            sendOk(response, await openMeter.getTokenMetrics({tokens, periodDays, selectedTokenId: tokenId}));
            return;
          } catch (error) {
            if (openMeter.config.failClosed) {
              sendError(response, 502, `OpenMeter metrics query failed: ${error.message}`, "openmeter_error");
              return;
            }
          }
        }
        sendOk(response, metricsFromEvents({events, tokens, periodDays, selectedTokenId: tokenId}));
        return;
      }

      if (request.method === "GET" && url.pathname === "/ui/token-request-logs") {
        const periodDays = Number(url.searchParams.get("periodDays") || 7);
        const tokenId = url.searchParams.get("tokenId") || "all";
        const limit = Number(url.searchParams.get("limit") || 500);
        const tokens = tokenForUser(context.state, context.session);
        const tokenIds = new Set(tokens.map((token) => token.id));
        const events = context.state.requestEvents.filter((event) => tokenIds.has(event.tokenId));
        sendOk(response, tokenRequestLogs({events, tokens, periodDays, tokenId, limit}));
        return;
      }

      if (request.method === "GET" && url.pathname === "/ui/chats") {
        await handleUiChats(response, context);
        return;
      }

      if (request.method === "POST" && url.pathname === "/ui/chats") {
        await handleUiCreateChat(request, response, context);
        return;
      }

      const chatMatch = url.pathname.match(/^\/ui\/chats\/([^/]+)$/);
      if (chatMatch && request.method === "PATCH") {
        await handleUiUpdateChat(request, response, context, decodeURIComponent(chatMatch[1]));
        return;
      }
      if (chatMatch && request.method === "DELETE") {
        await handleUiDeleteChat(response, context, decodeURIComponent(chatMatch[1]));
        return;
      }

      const messagesMatch = url.pathname.match(/^\/ui\/chats\/([^/]+)\/messages$/);
      if (messagesMatch && request.method === "GET") {
        await handleUiMessages(response, context, decodeURIComponent(messagesMatch[1]));
        return;
      }
      if (messagesMatch && request.method === "POST") {
        await handleUiSendMessage(request, response, context, decodeURIComponent(messagesMatch[1]));
        return;
      }

      const messageMatch = url.pathname.match(/^\/ui\/messages\/([^/]+)$/);
      if (messageMatch && request.method === "PATCH") {
        await handleUiUpdateMessage(request, response, context, decodeURIComponent(messageMatch[1]));
        return;
      }
    }

    if (request.method === "GET" && url.pathname === "/gateway/authorize") {
      await handleGatewayAuthorize(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/gateway/events") {
      const state = await readState();
      const body = await readJson(request);
      const payloads = Array.isArray(body) ? body : [body];
      let count = 0;

      for (const payload of payloads) {
        const event = normalizeGatewayEvent(payload, state);
        if (!event) continue;
        state.requestEvents.push(event);
        const token = state.tokens.find((item) => item.id === event.tokenId);
        if (token) {
          token.lastUsedAt = event.createdAt;
          await openMeter.recordRequest(token, event).catch((error) => {
            console.warn(`OpenMeter event record failed: ${error.message}`);
          });
        }
        count += 1;
      }

      if (count > 0) {
        state.requestEvents = state.requestEvents.slice(-5000);
        await writeGatewayEventState(state);
      }
      sendOk(response, {accepted: count});
      return;
    }

    if (url.pathname.startsWith("/admin/")) {
      if (!requireAdmin(request, response)) return;

      if (request.method === "POST" && url.pathname === "/admin/gateway/sync") {
        const state = await readState();
        const routes = await ensureGatewayRoutes();
        const consumers = await syncAllTokensToApisix(state);
        sendOk(response, {routes, consumers});
        return;
      }

      if (request.method === "GET" && url.pathname === "/admin/tokens") {
        const state = await readState();
        sendOk(response, {tokens: state.tokens.map(publicToken)});
        return;
      }

      if (request.method === "POST" && url.pathname === "/admin/tokens") {
        await handleAdminTokenCreate(request, response);
        return;
      }

      const tokenDeleteMatch = url.pathname.match(/^\/admin\/tokens\/([^/]+)$/);
      if (request.method === "DELETE" && tokenDeleteMatch) {
        await handleAdminTokenDelete(response, decodeURIComponent(tokenDeleteMatch[1]));
        return;
      }
    }

    sendError(response, 404, "Not found");
  } catch (error) {
    sendError(response, error.status || 500, error.message || "Internal server error", "server_error");
  }
}

http.createServer(route).listen(port, () => {
  console.log(`u-ai token API listening on ${port}`);
  ensureGatewayRoutes()
    .then((result) => console.log(`APISIX routes synced at ${result.syncedAt}`))
    .catch((error) => console.warn(`APISIX route sync skipped: ${error.message}`));
});
