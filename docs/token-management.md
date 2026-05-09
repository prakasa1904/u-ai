# Token Management

U-AI product tokens are APISIX consumer keys, not Casdoor tokens and not RAGFlow API keys.

## Why APISIX Tokens

Casdoor tokens identify a user to an application. They are not a good customer-facing API product token because they are tied to identity login flows and are not designed for per-token gateway limits.

RAGFlow API keys grant access to RAGFlow. They should remain internal to the platform when exposing a custom API product.

APISIX tokens are a better fit here because APISIX is the public API boundary.

## Lifecycle

| U-AI action | APISIX action |
| --- | --- |
| First UI token-state load with no tokens | Create `Default UI Token` and sync APISIX consumer |
| Create token | Create APISIX consumer with `key-auth` |
| Copy token | Show `uai_...` secret |
| Activate token | Recreate/sync active APISIX consumer |
| Deactivate token | Delete APISIX consumer but keep U-AI metadata |
| Delete token | Delete APISIX consumer and local token metadata |
| Set request limit | Update consumer `limit-count` plugin |
| Set observed token quota | Enforce through APISIX `forward-auth` calling the U-AI quota authorizer |

## Token Format

Development tokens use:

```text
uai_<random_secret>
```

Clients send:

```text
Authorization: Bearer uai_...
```

APISIX stores the full expected header value as the key-auth key:

```text
Bearer uai_...
```

This keeps the external API shape compatible with common OpenAI-style clients.

## Default UI Token

`U_AI_AUTO_PROVISION_DEFAULT_TOKEN=true` makes the token API create one active `Default UI Token` the first time a logged-in user loads token state and has no tokens yet.

The default token is only created when the user has zero tokens. If the user later deactivates or deletes tokens intentionally, U-AI does not keep recreating tokens on every request.

## Quotas

Hard-enforced by APISIX:

- Token exists.
- Token active.
- Request-count limit selected for the token.
- Observed total token quota after prior successful requests.
- Observed tokens-per-day quota after prior successful requests.

Tracked but not precomputed exactly before a request:

- Display-only budget.

Reason: exact token usage is only known after the upstream model/RAGFlow response. APISIX logs the upstream response usage to U-AI; the next request is blocked by APISIX `forward-auth` if the observed quota is already exhausted.

## Metrics

Token pages read:

- APISIX gateway request events for attempts, success/failure, status code, and latency.
- U-AI token API UI-chat events when the custom chat page receives usage data from RAGFlow/dummy model.

See [Data Sources](data-sources.md) for the full source map behind chat history, tokens, request logs, success rate, failed requests, token usage, and quota tracking.

For production, send APISIX logs to durable storage and have the token API query that store instead of reading local JSON.
