import http from "node:http";

const port = Number(process.env.PORT || 8000);
const modelId = process.env.DUMMY_MODEL_ID || "local-dummy";
const embeddingModelId = process.env.DUMMY_EMBEDDING_MODEL_ID || "local-dummy-embedding";

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function randomId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("error", reject);
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function sendJson(response, status, payload) {
  response.writeHead(status, {"Content-Type": "application/json"});
  response.end(JSON.stringify(payload));
}

function messageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content.map((part) => {
    if (part?.type === "text") return part.text || "";
    if (part?.type === "image_url") return "[image]";
    return "";
  }).filter(Boolean).join(" ");
}

function estimateTokens(text) {
  const value = String(text || "").trim();
  if (!value) return 0;
  return Math.max(1, Math.ceil(value.length / 4));
}

function embeddingFor(text, dimensions = 128) {
  const hash = cryptoHash(String(text || ""));
  return Array.from({length: dimensions}, (_, index) => {
    const code = hash.charCodeAt(index % hash.length);
    return Number(((code % 31) / 31).toFixed(6));
  });
}

function cryptoHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash).toString(36).padEnd(32, "0");
}

function completionFor(messages) {
  const userMessages = messages.filter((message) => message.role === "user");
  const lastUserText = messageText(userMessages.at(-1) || {});
  const imageCount = messages.reduce((total, message) => {
    const content = message?.content;
    if (!Array.isArray(content)) return total;
    return total + content.filter((part) => part?.type === "image_url").length;
  }, 0);

  const prompt = lastUserText || "Hello";
  const imageNote = imageCount > 0
    ? ` I received ${imageCount} image attachment${imageCount === 1 ? "" : "s"} and can see that the upload path is wired.`
    : "";

  return [
    "U-AI local dummy model response.",
    `You said: ${prompt.slice(0, 500)}`,
    imageNote,
    "This response is generated locally for development, so no OpenAI API key is required.",
  ].filter(Boolean).join("\n");
}

function streamCompletion(response, payload) {
  const id = randomId("chatcmpl");
  const model = payload.model || modelId;
  const answer = completionFor(payload.messages || []);
  const chunks = answer.match(/[\s\S]{1,32}/g) || [answer];

  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  response.write(`data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: nowSeconds(),
    model,
    choices: [{index: 0, delta: {role: "assistant"}, finish_reason: null}],
  })}\n\n`);

  let index = 0;
  const timer = setInterval(() => {
    const chunk = chunks[index];
    index += 1;

    if (!chunk) {
      clearInterval(timer);
      response.write(`data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created: nowSeconds(),
        model,
        choices: [{index: 0, delta: {}, finish_reason: "stop"}],
      })}\n\n`);
      response.write("data: [DONE]\n\n");
      response.end();
      return;
    }

    response.write(`data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: nowSeconds(),
      model,
      choices: [{index: 0, delta: {content: chunk}, finish_reason: null}],
    })}\n\n`);
  }, 10);
}

async function handleChatCompletions(request, response) {
  const payload = await readJson(request);
  const model = payload.model || modelId;
  const answer = completionFor(payload.messages || []);
  const promptTokens = estimateTokens((payload.messages || []).map(messageText).join(" "));
  const completionTokens = estimateTokens(answer);

  if (payload.stream) {
    streamCompletion(response, payload);
    return;
  }

  sendJson(response, 200, {
    id: randomId("chatcmpl"),
    object: "chat.completion",
    created: nowSeconds(),
    model,
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: answer,
      },
      finish_reason: "stop",
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  });
}

async function handleEmbeddings(request, response) {
  const payload = await readJson(request);
  const inputs = Array.isArray(payload.input) ? payload.input : [payload.input || ""];
  const dimensions = Math.max(8, Math.min(1536, Number(payload.dimensions || 128)));

  sendJson(response, 200, {
    object: "list",
    model: payload.model || embeddingModelId,
    data: inputs.map((input, index) => ({
      object: "embedding",
      index,
      embedding: embeddingFor(typeof input === "string" ? input : JSON.stringify(input), dimensions),
    })),
    usage: {
      prompt_tokens: estimateTokens(inputs.join(" ")),
      total_tokens: estimateTokens(inputs.join(" ")),
    },
  });
}

async function route(request, response) {
  const url = new URL(request.url || "/", "http://localhost");

  try {
    if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/v1/health")) {
      sendJson(response, 200, {status: "ok", service: "u-ai-dummy-model", model: modelId});
      return;
    }

    if (request.method === "GET" && url.pathname === "/v1/models") {
      sendJson(response, 200, {
        object: "list",
        data: [{
        id: modelId,
        object: "model",
        created: nowSeconds(),
        owned_by: "u-ai-local",
      }, {
        id: embeddingModelId,
        object: "model",
        created: nowSeconds(),
        owned_by: "u-ai-local",
      }],
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      await handleChatCompletions(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/embeddings") {
      await handleEmbeddings(request, response);
      return;
    }

    sendJson(response, 404, {error: {message: "Not found", type: "invalid_request_error"}});
  } catch (error) {
    sendJson(response, 500, {error: {message: error.message || "Internal server error", type: "server_error"}});
  }
}

http.createServer(route).listen(port, () => {
  console.log(`u-ai dummy model listening on ${port}`);
});
