# U-AI Architecture

U-AI is the APISIX + Casdoor + RAGFlow variant of the AI API product.

## Runtime Stack

```text
APISIX + etcd
Casdoor + MySQL
RAGFlow + MySQL + Elasticsearch + MinIO + Redis
OpenMeter + Kafka + ClickHouse + Redis + Postgres
U-AI token API
Local dummy OpenAI-compatible model
React UI
```

## Request Paths

| Flow | Path | Owner |
| --- | --- | --- |
| Login/register/profile | `UI -> U-AI token API -> Casdoor` | Casdoor identity |
| Token lifecycle | `UI/scripts -> U-AI token API -> APISIX Admin API` | U-AI token API |
| Custom UI chat | `UI -> U-AI token API -> APISIX -> RAGFlow or dummy-model` | U-AI chat history, APISIX enforcement/metering |
| Public chat API | `Client -> APISIX -> RAGFlow` when configured, otherwise `Client -> APISIX -> dummy-model` | APISIX token validation, RAGFlow or dummy chat |
| Usage metering | `APISIX http-logger -> U-AI /gateway/events -> OpenMeter` | OpenMeter aggregate usage |
| RAG/document APIs | `Client -> APISIX /ragflow/api/v1/* -> RAGFlow /api/v1/*` | RAGFlow |
| Local model execution | `RAGFlow -> dummy-model /v1/*` | Dummy model container |

## Token Model

U-AI tokens are APISIX key-auth consumer credentials.

See [Token Management](token-management.md) for the detailed token lifecycle, sync model, multi-token-manager strategy, and Kubernetes migration notes.

```text
U-AI token API
  -> APISIX Admin API
  -> consumer with key-auth key "Bearer uai_..."
  -> optional APISIX limit-count plugin
```

Clients use:

```text
Authorization: Bearer uai_...
```

APISIX validates the token and then replaces the upstream `Authorization` header. With a configured RAGFlow API key and chat ID, it forwards to RAGFlow. With placeholder RAGFlow config, it forwards `/api/v1/chat/completions` to the local dummy model so the development stack works immediately after bootstrap.

Before forwarding, APISIX also calls `U-AI token API /gateway/authorize` through `forward-auth`. That authorizer blocks requests when the token is inactive or the OpenMeter-backed observed token quota has already been exhausted. APISIX logs upstream response metadata back to U-AI, and U-AI writes those normalized events to OpenMeter. Curl/CLI clients and the custom UI chat path therefore share the same gateway-observed quota state.

APISIX enables the `request-id` plugin on synced routes. It preserves an incoming `X-Request-Id` when provided, otherwise generates one and includes it in the upstream request and client response for audit/log correlation.

## Chat History

Chat history in the custom UI is backend state owned by U-AI token API. The React UI reads it from `/ui/chats` and `/ui/chats/{chatName}/messages`.

For machine clients and CLI tools, use the normal OpenAI-compatible pattern: preserve your own conversation context and send the relevant messages each call.

RAGFlow owns its own chat assistant/session data internally. If you want server-side RAGFlow session history in the product UI later, add it by calling RAGFlow session APIs directly from the UI or a separate RAGFlow-facing service.

## File Uploads

RAGFlow owns the distributed object storage path. In development it uses the `ragflow-minio` service.

The UI upload control calls RAGFlow document APIs through APISIX:

```text
UI -> APISIX /ragflow/api/v1/datasets/{dataset_id}/documents -> RAGFlow -> RAGFlow MinIO
```

Set `RAGFLOW_DATASET_ID` in `.env` before using uploads.

## Quota Timing

Because exact token usage is known only after the upstream model response, quota enforcement is based on previously observed usage plus the current request estimate.

Hard-enforced today:

- Token active/inactive state.
- Token existence.
- Request limits configured through APISIX `limit-count`.
- Observed token quotas through APISIX `forward-auth`.

APISIX logs upstream response usage to U-AI after a call. U-AI mirrors that event into OpenMeter, and the next gateway request is blocked when the OpenMeter observed quota is exhausted. This avoids UI-only enforcement and keeps the gateway as the common observation point.

For stricter pre-request token reservation, add an APISIX custom plugin, use an AI gateway that can reserve usage before forwarding, or intentionally route chat calls through a quota-enforcing proxy.
