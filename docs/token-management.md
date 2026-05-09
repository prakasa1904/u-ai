# Token Management

This document describes how U-AI manages product API tokens, how those tokens are validated by APISIX, how the design changes in Kubernetes, and how the architecture can support multiple token manager services later.

## Summary

U-AI has two different authentication concerns:

| Concern | Credential | Owner | Used for |
| --- | --- | --- | --- |
| User login | `u_ai_session` cookie | U-AI token API after Casdoor login | React UI pages and user-owned admin actions |
| Product API access | `Authorization: Bearer uai_...` | U-AI token API, synced to APISIX | Public OpenAI-compatible/RAG API access |

Casdoor tokens identify a signed-in user. U-AI product tokens identify an API client calling the product API.

## Current Development Implementation

Current flow:

```text
React UI
  -> U-AI token API /ui/login
  -> Casdoor /api/login
  -> Casdoor OAuth token exchange
  -> U-AI token API creates HttpOnly u_ai_session cookie
```

After login, U-AI UI endpoints are protected by the `u_ai_session` cookie:

```text
/ui/account
/ui/profile
/ui/token-state
/ui/token-action
/ui/chats
/ui/token-metrics
/ui/token-request-logs
```

APISIX is not connected to Casdoor for the UI login flow in the current implementation. APISIX validates only product API tokens:

```text
Authorization: Bearer uai_...
```

## Token Source Of Truth

In local development, the U-AI token API state file is the source of truth for token metadata:

```text
services/u-ai-token-api/data/tokens.json
```

That file contains:

- Token ID.
- Token owner/user.
- Token display name.
- Token status.
- Token value in development.
- Token hash.
- APISIX consumer name.
- Limits.
- Last-used metadata.

APISIX stores a synced runtime copy as a `key-auth` consumer credential. APISIX validates the token at request time, but APISIX is not the business source of truth.

Production recommendation:

| Data | Production store |
| --- | --- |
| Token metadata | Postgres/MySQL |
| Raw token secret | Show once, then store only hash or secret reference |
| Gateway credential | APISIX consumer, Kubernetes Secret, or ExternalSecret |
| Request logs | ClickHouse/OpenSearch/OpenTelemetry pipeline |
| Usage/quota state | OpenMeter meter queries and customer/token quota policy |

## Token Format

Development tokens use:

```text
uai_<random_secret>
```

Clients send:

```text
Authorization: Bearer uai_...
```

APISIX stores the full expected header value:

```text
Bearer uai_...
```

This keeps the public API compatible with common OpenAI-style clients.

For multiple token managers, use a clear token namespace:

```text
uai_<secret>       U-AI token manager
dai_<secret>       D-AI token manager
zai_<secret>       Z-AI token manager
partner_<secret>   Partner token manager
```

The prefix is not the security control. It is only a routing hint. The secret/hash validation must still happen server-side.

## Lifecycle

| User action | U-AI token API action | APISIX action |
| --- | --- | --- |
| First token-state load with no tokens | Create `Default UI Token` | Create APISIX consumer |
| Create token | Persist token metadata | Create APISIX consumer with `key-auth` |
| Copy token | Return development token value | No gateway change |
| Activate token | Mark token `Active` | Recreate/sync APISIX consumer |
| Deactivate token | Mark token `Inactive` | Delete APISIX consumer |
| Delete token | Delete token metadata | Delete APISIX consumer |
| Set request limit | Save limits | Update APISIX consumer `limit-count` plugin |
| Set observed token quota | Save limits | Enforce through U-AI `forward-auth` checks backed by OpenMeter usage counters |

`U_AI_AUTO_PROVISION_DEFAULT_TOKEN=true` makes U-AI create one active `Default UI Token` when a logged-in user loads token state and has no tokens. This is for development ergonomics and first-run bootstrap.

When several active tokens exist, the chat UI prefers an active token without request/token limits. Limited tokens remain selectable so quota behavior can be tested intentionally.

## Request Validation Flow

Public API request:

```text
Client
  -> APISIX
  -> request-id plugin adds/preserves X-Request-Id
  -> key-auth validates Authorization: Bearer uai_...
  -> forward-auth calls U-AI token API /gateway/authorize
  -> APISIX forwards to RAGFlow or dummy model
  -> http-logger posts request/response metadata to /gateway/events
```

Responsibilities:

| Step | Owner |
| --- | --- |
| Request ID/correlation | APISIX `request-id` plugin |
| Token exists at gateway | APISIX `key-auth` |
| Token active according to U-AI | U-AI `/gateway/authorize` |
| Observed quota check | U-AI `/gateway/authorize` querying OpenMeter |
| Request count limit | APISIX `limit-count` where configured |
| Usage extraction after response | APISIX `http-logger` plus U-AI normalization into OpenMeter |

The React chat UI writes chat history through U-AI backend endpoints, but the model request is sent from U-AI token API through APISIX with the selected token. This keeps UI chat, curl, and CLI requests on the same gateway validation and OpenMeter metering path.

## Request ID

U-AI APISIX routes enable the `request-id` plugin:

```yaml
request-id:
  header_name: X-Request-Id
  include_in_response: true
  algorithm: uuid
```

Behavior:

- If the client sends `X-Request-Id`, APISIX preserves it.
- If the client does not send one, APISIX generates one.
- APISIX forwards the header upstream.
- APISIX includes it in the response.

Use the same value in:

- APISIX access logs.
- U-AI `/gateway/authorize` decisions.
- RAGFlow/model logs.
- OpenMeter/APIMeter events.
- ClickHouse/audit logs.

U-AI stores two different correlation fields in normalized request logs:

| Field | Meaning |
| --- | --- |
| `gatewayRequestId` | APISIX `X-Request-Id`, useful for tracing the gateway request across APISIX, upstreams, OpenMeter events, and audit logs |
| `upstreamResponseId` | OpenAI-compatible model response `id`, such as `chatcmpl-...`, useful for matching the API response body to token request logs |

Do not group OpenMeter meters by these IDs. They are high-cardinality log/event metadata, not aggregate metric dimensions.

## Quota Timing

Some limits are known before forwarding:

- Token exists.
- Token status.
- Request-per-minute/hour/day limits.
- Previously observed token usage.

Exact token usage is known only after the upstream model responds. That means an observed token quota can be exceeded by one in-flight request unless you add reservation logic.

Current practical behavior:

```text
Request N succeeds
  -> APISIX logs response usage
  -> U-AI writes observed usage to OpenMeter

Request N+1
  -> U-AI /gateway/authorize queries OpenMeter and blocks if quota is exhausted
```

For strict zero-overrun quota, use one of these:

- Route all model calls through a quota-enforcing U-AI proxy.
- Add a custom APISIX plugin that reserves quota before forwarding.
- Use an AI gateway/billing product that supports reservation/commit semantics.
- Apply conservative pre-request estimates and reconcile after response.

## Metrics And Logs

Token pages read metrics from U-AI token API:

```text
/ui/token-metrics
/ui/token-request-logs
```

Current development sources:

- APISIX gateway events posted to `/gateway/events`.
- U-AI normalization of those APISIX events into OpenMeter CloudEvents.
- OpenMeter meter queries for aggregate usage, request attempts, success/failure rates, failed-status series, and quota checks.
- A short local APISIX event cache for the Recent Token Requests and Token Request Log tables.

APISIX posts gateway events asynchronously after the upstream response. U-AI merges those gateway event writes into the state file and preserves newer sessions, chats, messages, and token metadata. This keeps the local request log fresh without making it the source of truth for aggregate usage.

Production recommendation:

```text
APISIX http-logger
  -> U-AI metering collector or dedicated collector
  -> OpenMeter for aggregate usage/quota
  -> ClickHouse/OpenSearch/OTel for detailed request logs
```

Keep U-AI token API responsible for token management. Do not make the React UI or browser storage a metrics source of truth.

## Multiple Token Managers

If there are multiple token manager services, do not make APISIX know every manager directly.

Avoid:

```text
APISIX -> token-manager-a
APISIX -> token-manager-b
APISIX -> token-manager-c
```

Prefer:

```text
APISIX
  -> Token Resolver / AuthZ service
      -> U-AI token manager
      -> D-AI token manager
      -> Z-AI token manager
      -> Partner token manager
```

The resolver gives APISIX one stable auth contract.

Resolver response shape:

```json
{
  "allowed": true,
  "tokenId": "tok_123",
  "tokenManager": "u-ai",
  "tenantId": "ifm",
  "userId": "user",
  "scopes": ["chat:write"],
  "quotaAllowed": true
}
```

Routing options:

| Method | Recommendation |
| --- | --- |
| Token prefix, such as `uai_` or `partner_` | Good simple router hint |
| Token issuer metadata in DB | Good for internal lookup |
| JWT issuer claim | Useful if tokens become JWTs |
| Separate hostnames/routes per product | Good for strong product isolation |
| APISIX directly calling many managers | Avoid unless the manager count is fixed and very small |

If multiple managers sync APISIX consumers, enforce globally unique names:

```text
consumer name = <manager>-<tokenId>
token prefix = <manager>_<random>
labels.manager = <manager>
```

Still, one resolver/control-plane is cleaner.

## Kubernetes And APISIX Gateway

The current local stack calls APISIX Admin API directly.

Kubernetes production options:

| Option | How it works | When to use |
| --- | --- | --- |
| Direct APISIX Admin API | U-AI mutates APISIX consumers directly | Simple internal deployment |
| APISIX CRDs | U-AI/reconciler writes `ApisixConsumer`, route, plugin resources | Kubernetes-native GitOps/operator model |
| External reconciler | Reconciler watches U-AI DB and writes APISIX/Kubernetes desired state | Best for multi-cluster and multi-manager |

Migration-safe rule:

```text
U-AI DB = desired state
APISIX = runtime projection
```

Do not make APISIX etcd the only place where product tokens live.

Cluster migration flow:

```text
1. Deploy APISIX and APISIX Ingress/Gateway controller.
2. Deploy U-AI token API or token reconciler.
3. Point it to the existing token database.
4. Reconcile desired tokens into APISIX consumers.
5. Verify sync status before routing production traffic.
```

## Sync Delay

Async sync can create a small delay:

```text
Create token
  -> U-AI DB updated
  -> reconciler/APISIX sync runs
  -> token becomes usable
```

```text
Delete token
  -> U-AI DB marks token inactive/deleted
  -> reconciler/APISIX sync removes consumer
  -> APISIX stops accepting token
```

Use a hybrid approach:

- On create/update, show `Provisioning` until APISIX confirms the consumer exists.
- On deactivate/delete, immediately mark token inactive in U-AI DB.
- Make APISIX `forward-auth` ask U-AI/Token Resolver before allowing the request.

That means deletion is safe even if APISIX consumer deletion is delayed.

## Sync Status

Each token should expose gateway sync status:

```json
{
  "tokenId": "tok_123",
  "gateway": "apisix",
  "state": "Synced",
  "desiredState": "Active",
  "actualState": "Active",
  "desiredGeneration": 7,
  "observedGeneration": 7,
  "consumer": "u-ai-tok_123",
  "lastSyncedAt": "2026-05-09T12:00:00Z",
  "lastCheckedAt": "2026-05-09T12:01:00Z",
  "error": ""
}
```

Recommended states:

| State | Meaning |
| --- | --- |
| `Pending` | U-AI DB changed, sync not attempted yet |
| `Syncing` | Reconciler is applying APISIX/Kubernetes state |
| `Synced` | Gateway observed state matches U-AI desired state |
| `OutOfSync` | Gateway observed state differs from U-AI desired state |
| `Failed` | Last sync attempt failed |
| `Deleting` | Delete/deactivate is being propagated |
| `Deleted` | Gateway consumer no longer exists |

Recommended UI fields for token detail:

- Gateway sync status.
- Desired generation.
- Observed generation.
- Last synced time.
- Last checked time.
- APISIX consumer name.
- Last sync error.

Recommended endpoint:

```text
GET /ui/tokens/{tokenId}/sync-status
```

## Security Notes

Recommended production practices:

- Show token secrets only once on creation.
- Store only token hash or a secret reference in the U-AI database.
- Keep raw gateway credentials in Kubernetes Secret, External Secrets, Vault, or APISIX-managed secret storage.
- Never store product token state in browser storage.
- Scope tokens by tenant, user, model, route, and allowed operation.
- Use `X-Request-Id` for correlation, not authentication.
- Treat APISIX runtime config as disposable and reconstructable from U-AI desired state.

## Current vs Target

| Area | Current development | Production target |
| --- | --- | --- |
| User login | U-AI token API calls Casdoor and stores `u_ai_session` | Same, or APISIX OIDC if you want gateway-level UI auth |
| Token metadata | Local JSON file | Postgres/MySQL |
| Token validation | APISIX `key-auth` plus U-AI `forward-auth` | Same pattern |
| APISIX sync | U-AI token API calls Admin API | Reconciler or APISIX CRDs |
| Request logs | Short local normalized APISIX event cache | ClickHouse/OpenSearch/OTel |
| Usage/quota | OpenMeter from APISIX events | OpenMeter customer/token entitlements or equivalent production plan |
| Multi-token-manager | Not implemented | Token Resolver in front of managers |
