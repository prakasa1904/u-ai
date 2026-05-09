import {
  uAiApiBase,
  uAiGatewayBaseUrl,
  uAiModel,
  uAiRagflowApiBaseUrl,
  uAiRagflowChatId,
  uAiRagflowDatasetId,
} from "./config";

const jsonHeaders = {
  Accept: "application/json",
  "Content-Type": "application/json",
};

function randomName() {
  return Math.random().toString(36).slice(2, 8);
}

function now() {
  return new Date().toISOString();
}

async function readJson(response) {
  const text = await response.text();
  let payload = null;

  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Expected JSON from ${response.url}, got: ${text.slice(0, 160)}`);
  }

  if (!response.ok || payload?.status === "error") {
    throw new Error(payload?.msg || payload?.error?.message || `${response.status} ${response.statusText}`);
  }

  return payload;
}

async function apiGet(path) {
  const response = await fetch(`${uAiApiBase}${path}`, {
    credentials: "include",
    headers: {Accept: "application/json"},
  });
  return readJson(response);
}

async function apiPost(path, body) {
  const response = await fetch(`${uAiApiBase}${path}`, {
    method: "POST",
    credentials: "include",
    headers: jsonHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readJson(response);
}

async function apiPatch(path, body) {
  const response = await fetch(`${uAiApiBase}${path}`, {
    method: "PATCH",
    credentials: "include",
    headers: jsonHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readJson(response);
}

async function apiDelete(path) {
  const response = await fetch(`${uAiApiBase}${path}`, {
    method: "DELETE",
    credentials: "include",
    headers: {Accept: "application/json"},
  });
  return readJson(response);
}

function assertOk(payload, fallback) {
  if (payload?.status !== "ok") {
    throw new Error(payload?.msg || fallback);
  }
  return payload;
}

export function hasProfileAccess() {
  return true;
}

export async function refreshProfileAccess() {
  return true;
}

export async function loginWithPassword(username, password) {
  return assertOk(await apiPost("/ui/login", {username, password}), "Login failed").data;
}

export async function registerWithPassword({username, displayName, password}) {
  return assertOk(await apiPost("/ui/register", {username, displayName, password}), "Registration failed").data;
}

export async function getAccount() {
  return assertOk(await apiGet("/ui/account"), "Please sign in first").data;
}

export async function getUserProfile() {
  return assertOk(await apiGet("/ui/profile"), "Failed to load user profile").data;
}

export async function updateUserProfile(profile, updates) {
  return assertOk(await apiPatch("/ui/profile", updates), "Failed to update user profile").data || profile;
}

export async function signOut() {
  await apiPost("/ui/logout").catch(() => null);
}

export async function getServerTokenState() {
  return assertOk(await apiGet("/ui/token-state"), "Failed to load token state").data;
}

export async function mutateTokenState(action, payload = {}) {
  return assertOk(await apiPost("/ui/token-action", {action, ...payload}), "Failed to update token state").data;
}

export async function checkTokenLimit({tokenId, promptText, pendingTokens}) {
  return assertOk(await apiPost("/ui/token-limit-check", {tokenId, promptText, pendingTokens}), "Token limit exceeded").data;
}

export async function getTokenMetrics({periodDays = 7, tokenId = "all"} = {}) {
  const query = new URLSearchParams({
    periodDays: String(periodDays),
    tokenId: tokenId || "all",
  });
  return assertOk(await apiGet(`/ui/token-metrics?${query.toString()}`), "Failed to load token metrics").data;
}

export async function getTokenRequestLogs({periodDays = 7, tokenId = "all", limit = 500} = {}) {
  const query = new URLSearchParams({
    periodDays: String(periodDays),
    tokenId: tokenId || "all",
    limit: String(limit),
  });
  return assertOk(await apiGet(`/ui/token-request-logs?${query.toString()}`), "Failed to load token request logs").data;
}

export async function getStores() {
  return [{
    owner: "u-ai",
    name: "ragflow-default",
    displayName: "RAGFlow Assistant",
    isDefault: true,
    type: "RAG",
    provider: "RAGFlow",
    modelProvider: uAiModel,
    chatId: uAiRagflowChatId,
    datasetId: uAiRagflowDatasetId,
  }];
}

export function chooseStore(stores) {
  return stores.find((store) => store.isDefault) || stores[0] || null;
}

export async function uploadStoreFile({store, file, key = "", token}) {
  if (!store?.datasetId) {
    throw new Error("Set RAGFLOW_DATASET_ID in .env before uploading files into RAGFlow.");
  }

  if (!token?.value) {
    throw new Error("Choose an active U-AI token before uploading files.");
  }

  const formData = new FormData();
  formData.append("file", file, file.name);

  const response = await fetch(`${uAiRagflowApiBaseUrl}/datasets/${encodeURIComponent(store.datasetId)}/documents`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token.value}`,
    },
    body: formData,
  });
  const payload = await readJson(response);

  return {
    filename: file.name,
    objectKey: `${key}/${file.name}`.replace(/^\/+/, ""),
    size: file.size,
    type: file.type || "",
    record: payload?.data || payload,
  };
}

export async function getChats(account) {
  return assertOk(await apiGet("/ui/chats"), "Failed to load chat history").data || [];
}

export async function createChat({account, store}) {
  return assertOk(await apiPost("/ui/chats", {store}), "Failed to create chat").data;
}

export async function deleteChat(chat) {
  await assertOk(await apiDelete(`/ui/chats/${encodeURIComponent(chat.name)}`), "Failed to delete chat");
}

export async function updateChat(chat) {
  return assertOk(
    await apiPatch(`/ui/chats/${encodeURIComponent(chat.name)}`, {
      displayName: chat.displayName,
      store: chat.store,
      modelProvider: chat.modelProvider,
    }),
    "Failed to update chat",
  ).data;
}

export async function updateMessage(message) {
  return assertOk(
    await apiPatch(`/ui/messages/${encodeURIComponent(message.name)}`, {
      text: message.text,
      reasonText: message.reasonText,
      errorText: message.errorText,
    }),
    "Failed to update message",
  ).data;
}

export async function getMessages(chat) {
  if (!chat?.name) {
    return [];
  }

  return assertOk(await apiGet(`/ui/chats/${encodeURIComponent(chat.name)}/messages`), "Failed to load messages").data || [];
}

export async function sendChatMessage({account, chat, store, text, attachments = [], token}) {
  if (!token?.value) {
    throw new Error("Create or select an active U-AI token before chatting.");
  }

  return assertOk(
    await apiPost(`/ui/chats/${encodeURIComponent(chat.name)}/messages`, {
      text,
      attachments,
      tokenId: token.id || "",
      store,
      model: store?.modelProvider || uAiModel,
    }),
    "Failed to send message",
  ).data;
}

export function openAnswerStream({message, onText, onEnd, onError}) {
  let isClosed = false;
  const text = message?.text || "";
  const chunks = text ? text.match(/[\s\S]{1,36}/g) || [] : [];

  async function emit() {
    try {
      for (const chunk of chunks) {
        if (isClosed) return;
        await new Promise((resolve) => setTimeout(resolve, 12));
        onText(chunk);
      }
      if (!isClosed) onEnd();
    } catch (error) {
      if (!isClosed) onError(error);
    }
  }

  queueMicrotask(emit);
  return () => {
    isClosed = true;
  };
}

export function apiReferenceDefaults() {
  const chatId = uAiRagflowChatId || "<RAGFLOW_CHAT_ID>";
  return {
    baseUrl: uAiGatewayBaseUrl,
    chatUrl: `${uAiGatewayBaseUrl}/chat/completions`,
    ragflowOpenAiUrl: `${uAiGatewayBaseUrl}/openai/${chatId}/chat/completions`,
    model: uAiModel,
    chatId,
  };
}

export function localChatName() {
  return `chat_uai_${randomName()}_${Date.now()}`;
}
