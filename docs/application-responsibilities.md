# Application Responsibilities

This document is the boundary map for U-AI.

## APISIX

APISIX is the public gateway.

APISIX owns:

- Validating U-AI bearer tokens with `key-auth`.
- Calling the U-AI quota authorizer with `forward-auth` before upstream chat/RAGFlow requests.
- Forwarding `/api/v1/chat/completions` to RAGFlow OpenAI-compatible chat when RAGFlow is configured.
- Forwarding `/api/v1/chat/completions` to the local dummy model while RAGFlow API key/chat ID are placeholders.
- Forwarding `/ragflow/api/v1/*` to RAGFlow HTTP APIs.
- Enforcing request-count limits with `limit-count` when configured.
- Emitting request events to the U-AI token API so they can be normalized and written to OpenMeter.

APISIX does not own user profile data, RAGFlow assistant configuration, or U-AI UI chat history.

## OpenMeter

OpenMeter is the aggregate usage and quota counter.

OpenMeter owns:

- Token usage counters.
- Prompt/completion/total token timeseries.
- Request success/failure counters.
- Failed request series grouped by HTTP status and failure type.
- The aggregate usage source used by token management pages.

OpenMeter does not own U-AI token metadata, raw token secrets, UI chat history, or raw long-term audit logs.

## Casdoor

Casdoor is the identity provider.

Casdoor owns:

- Users.
- Password login.
- Registration.
- Profile data.
- Application and organization setup.

U-AI seeds an `ifm` organization, a `u-ai` application, and a default `user/user` account for local development.

## RAGFlow

RAGFlow is the RAG platform.

RAGFlow owns:

- Chat assistants.
- Datasets and document indexing.
- RAGFlow API keys.
- Its own internal chat/session data.
- Object storage usage through its MinIO/S3 configuration.
- Calling the local dummy model in development.

RAGFlow does not own U-AI product tokens. APISIX owns public token validation.

## Dummy Model

The dummy model is an OpenAI-compatible local model service.

It owns:

- `/v1/chat/completions` for development responses.
- `/v1/embeddings` for development embeddings.
- `/v1/models` for local model discovery.

No OpenAI API key is required.

## U-AI Token API

The U-AI token API is intentionally small.

It owns:

- UI session cookie after Casdoor login.
- Calling Casdoor login/register/profile APIs.
- Creating APISIX consumers for tokens.
- Auto-provisioning the first default UI token for a newly bootstrapped/logged-in user.
- Updating APISIX token limits.
- Authorizing gateway requests against OpenMeter observed token quota and tokens-per-day quota.
- Deleting/deactivating APISIX consumers.
- Storing UI chat history and messages for the custom frontend.
- Sending UI chat prompts through APISIX so UI chat is validated and metered like public API traffic.
- Normalizing APISIX request events and writing aggregate usage events to OpenMeter.
- Merging asynchronous APISIX event writes without overwriting newer session, chat, message, or token state.
- Returning token state, OpenMeter-backed token statistics, and APISIX-derived request logs to the UI.

It does not own:

- RAG retrieval.
- LLM routing.
- RAGFlow datasets.
- Long-term production audit storage.

## React UI

The UI owns the product screens:

- Login/register.
- Chat surface.
- Dashboard.
- Token management and token detail pages.
- Profile edit.

The UI reads and writes product data through backend endpoints. It calls APISIX for RAGFlow file upload paths, while chat messages are saved through U-AI token API.

## Production Storage Recommendation

Development uses:

```text
services/u-ai-token-api/data/tokens.json
```

Production should move:

- Token metadata to Postgres/MySQL.
- UI chats and messages to Postgres/MySQL.
- Request/audit logs to ClickHouse, OpenSearch, or an OpenTelemetry pipeline.
- Aggregate usage and quota counters to OpenMeter.
- Secrets to a secrets manager.
