# U-AI Data Sources

This document maps each visible product feature to the data source that currently backs it.

The U-AI React UI reads backend-origin data from U-AI token API, Casdoor, APISIX, and RAGFlow. Product data is not cached as a frontend source of truth.

## Storage Summary

| Storage | Used for | Development location | Production recommendation |
| --- | --- | --- | --- |
| U-AI token API state file | Sessions, token metadata, token limits, UI chats, UI messages, and a short normalized APISIX request-event cache | `services/u-ai-token-api/data/tokens.json` mounted as `/data/tokens.json` | Move token metadata, sessions, chats, and messages to Postgres/MySQL; move durable request/audit logs to ClickHouse/OpenSearch/OTel |
| APISIX etcd | Gateway routes and APISIX consumers | Docker volume `apisix_etcd_data` | Managed APISIX control-plane storage |
| OpenMeter | Aggregate token usage, request counts, success/failure series, quota counters | Docker volumes `openmeter_kafka_data`, `openmeter_clickhouse_data`, `openmeter_redis_data`, `openmeter_postgres_data` | Managed OpenMeter deployment backed by production Kafka/ClickHouse/Redis/Postgres |
| Casdoor MySQL | Users, passwords, registration, profile fields, organizations, applications | Docker volume `casdoor_db_data` | Managed Casdoor database |
| RAGFlow storage | RAG assistants, datasets, indexing, document metadata, internal sessions | RAGFlow MySQL, Elasticsearch, MinIO, Redis volumes | Managed RAGFlow databases and S3-compatible object storage |
| RAGFlow MinIO | Uploaded document/file objects | Docker volume `ragflow_minio_data` | S3 or another S3-compatible object store |

## UI Data Map

| UI data | Screen/component | API endpoint or client function | Source of truth | How it is calculated |
| --- | --- | --- | --- | --- |
| Chat history list | Chat sidebar | `/ui/chats` | `chats` in U-AI token API state | Filtered by logged-in user and sorted by `updatedTime` or `createdTime` |
| Chat messages | Chat page | `/ui/chats/{chatName}/messages` | `messages` in U-AI token API state | U-AI token API stores user and assistant messages after the APISIX-routed model call returns |
| Chat dashboard totals | `/dashboard` | `/ui/chats` plus `/ui/chats/{chatName}/messages` | U-AI token API chat/message state | UI counts backend-returned chats, messages, prompts, answers, words, and activity in the selected period |
| Store / assistant option | Chat page | `getStores()` and `/ui/runtime` | U-AI runtime config and `.env` | Exposes the configured RAGFlow assistant/dataset as the single store option |
| File uploads | Chat page upload control | `POST /ragflow/api/v1/datasets/{datasetId}/documents` through APISIX | RAGFlow dataset and RAGFlow MinIO | RAGFlow owns document storage and indexing; attachment references are saved in U-AI backend chat messages when a prompt is sent |
| Profile | `/profile` | `/ui/profile`, `/ui/profile` `PATCH` | Casdoor | U-AI token API proxies profile read/update to Casdoor |
| Tokens list | `/tokens` | `/ui/token-state` | U-AI token API state file, synced to APISIX consumers | Returns only tokens owned by the logged-in user |
| Token details | `/tokens/{tokenId}` | `/ui/token-state`, `/ui/token-metrics`, `/ui/token-request-logs` | U-AI token API state file, OpenMeter, and APISIX gateway events | Combines token metadata, OpenMeter usage summaries, and APISIX-derived request logs |
| Token secret | Token list/detail | `/ui/token-state` | U-AI token API token metadata | Development keeps `value` for copy support; production should store secrets more carefully |
| Token active/inactive | Token list/detail | `/ui/token-action` action `toggle-token` | U-AI token metadata plus APISIX consumer state | Active tokens are synced as APISIX consumers; inactive tokens are removed from APISIX |
| Token limits | Create/edit token | `/ui/token-action` actions `create-token`, `update-token-limits` | `tokens[].limits` in U-AI state | Request limits are synced to APISIX where supported; observed token quotas are enforced by U-AI `forward-auth` |
| Rate limit tracker | Token detail | `/ui/token-metrics` field `limitByToken` | `tokens[].limits` plus OpenMeter meter queries | U-AI compares configured limits with OpenMeter observed usage |
| Recent token requests | `/tokens` | `/ui/token-request-logs?periodDays=...&tokenId=all` | Normalized APISIX event cache in U-AI token API | Latest APISIX request events in the selected period; this is a log table, not the aggregate metrics source |
| Token Request Log | `/tokens/{tokenId}` | `/ui/token-request-logs?periodDays=...&tokenId=<id>` | Normalized APISIX event cache in U-AI token API | Same APISIX event source, filtered to the selected token |
| Attempts | Token list/detail stats | `/ui/token-metrics` | OpenMeter `requests_total` meter | Count of gateway-observed APISIX request events in the selected period |
| Success rate | Token list/detail stats and line chart | `/ui/token-metrics` | OpenMeter `requests_total` meter grouped by `status` | `success / total * 100`; success means the OpenMeter event status is `success` |
| Failed requests | Token list/detail stats and line chart | `/ui/token-metrics` | OpenMeter `requests_total` meter grouped by `status` | Failed gateway-observed events grouped by period bucket |
| Failed requests by status code | Token monitoring chart | `/ui/token-metrics.failedStatusChart` | OpenMeter `requests_total` meter grouped by `http_status` | Failed events grouped by HTTP status code, then bucketed by selected period |
| Failure breakdown | Token list/detail | `/ui/token-metrics.failureBreakdown` | OpenMeter `requests_total` meter grouped by `error_type` or `failure_stage` | Top failure reasons in the selected period |
| Token usage over time | Token list/detail | `/ui/token-metrics.usageSeries` | OpenMeter `prompt_tokens_total`, `completion_tokens_total`, and `tokens_total` meters | Usage summed into hourly buckets for 1 day, daily buckets for longer periods |
| Total token usage | Token list/detail cards | `/ui/token-metrics.totals`, `selectedTotals`, `byToken` | OpenMeter meter queries | Sum of prompt, response, and total tokens in the selected period |
| Cost | Token list/detail cards | `/ui/token-metrics` | OpenMeter `cost_total` meter | Optional upstream/UI value; the current dummy/gateway path normally records `0` |
| Public API base URL | Token API reference | `apiReferenceDefaults()` and runtime config | Vite env plus `/ui/runtime` | Shows the APISIX OpenAI-compatible base URL clients should call |

## Request Event Flow

The token monitoring pages are based on normalized request events.

```text
Custom UI chat
  -> U-AI token API /ui/chats/{chatName}/messages
  -> U-AI token API stores the user message and calls APISIX internally with the selected token
  -> APISIX key-auth and forward-auth validate quota
  -> RAGFlow or dummy model responds through APISIX
  -> APISIX http-logger posts request/response metadata to /gateway/events
  -> U-AI token API normalizes the APISIX event and writes it to OpenMeter
  -> UI reads /ui/chats, /ui/chats/{chatName}/messages, /ui/token-metrics, and /ui/token-request-logs

CLI/API client
  -> APISIX /api/v1/chat/completions
  -> APISIX key-auth validates Bearer uai_...
  -> APISIX forward-auth calls U-AI token API /gateway/authorize
  -> RAGFlow or dummy model responds
  -> APISIX http-logger posts request/response metadata to /gateway/events
  -> U-AI token API normalizes it into the APISIX event cache and writes it to OpenMeter
  -> UI reads /ui/token-metrics and /ui/token-request-logs
```

Normalized events contain fields such as:

```text
tokenId
createdAt
source
status
httpStatus
gatewayRequestId
upstreamResponseId
errorType
errorMessage
failureStage
promptTokens
responseTokens
totalTokens
price
model
modelProvider
latencyMs
historyKey
endpoint
method
```

APISIX response-body logging is enabled so U-AI can parse OpenAI-compatible `usage` fields:

```json
{
  "usage": {
    "prompt_tokens": 10,
    "completion_tokens": 20,
    "total_tokens": 30
  }
}
```

U-AI also parses the OpenAI-compatible response `id`, such as `chatcmpl-...`, into `upstreamResponseId`. APISIX `X-Request-Id` is stored separately as `gatewayRequestId` when it is present in the APISIX logger payload.

The custom UI chat writes messages through U-AI token API, but the model request still goes through APISIX. The React UI does not create usage records. Curl/CLI requests and UI chat requests both arrive as APISIX gateway events.

APISIX gateway events arrive asynchronously after the model response. U-AI merges those event writes into the state file so the request-event cache can update without overwriting newer sessions, chats, messages, or token metadata.

## Quota Data

Quota configuration and quota enforcement use different data:

| Quota item | Configuration source | Enforcement source |
| --- | --- | --- |
| Token active/inactive | `tokens[].status` | APISIX consumer exists or does not exist |
| Requests per minute/hour/day | `tokens[].limits` | APISIX consumer plugin where configured and OpenMeter-backed U-AI limit checks |
| Total observed token quota | `tokens[].limits.totalTokens` | U-AI token API compares limits with OpenMeter `tokens_total` in `/gateway/authorize` |
| Observed tokens per day | `tokens[].limits.tokensPerDay` | U-AI token API compares limits with today's OpenMeter `tokens_total` in `/gateway/authorize` |
| Budget note | `tokens[].limits.maxBudgetUsd` | Display-only in this stack unless a billing system is added |

Exact token usage is known only after the upstream response. That means the gateway blocks the next request after the observed quota is exhausted.

## What Is Not Stored By U-AI

U-AI does not store RAGFlow datasets, document vectors, object files, or assistant configuration. RAGFlow owns those.

U-AI does not store Casdoor passwords or identity records. Casdoor owns those.

U-AI does not store frontend cache as a source of truth. Chat history, token metadata, OpenMeter-backed summaries, and APISIX-derived request logs are returned by backend endpoints.
