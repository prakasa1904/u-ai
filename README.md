# U-AI

U-AI is the RAGFlow-based version of the AI API product stack.

Stack:

- APISIX as the public API gateway and user-token enforcement layer.
- Casdoor as the identity and profile service.
- RAGFlow as the RAG platform and chat assistant runtime.
- A local OpenAI-compatible dummy model for development.
- A small U-AI token API whose responsibility is token management, UI sessions, and token observability only.
- A React UI in `u-ai/` with the same product surface as the previous examples: login/register, backend-backed chat history, dashboard, token list/detail, token request logs, profile update, and RAGFlow file upload entry points.

## Architecture

```text
Browser login/profile
  UI -> U-AI token API -> Casdoor

Token lifecycle
  UI/scripts -> U-AI token API -> APISIX Admin API -> APISIX consumers

Public AI call
  Client -> APISIX key-auth + forward-auth -> RAGFlow /api/v1/openai/{chat_id}/chat/completions -> dummy model

RAGFlow HTTP APIs
  Client -> APISIX /ragflow/api/v1/* -> RAGFlow /api/v1/*
```

The custom U-AI service does not proxy chat completions. It creates, updates, activates, deactivates, and deletes APISIX key-auth consumers. APISIX validates `Authorization: Bearer uai_...` and calls the U-AI quota authorizer before forwarding to RAGFlow or the local dummy model.

## Quick Start

Requirements:

- Docker and Docker Compose.
- `curl`.
- Node.js/npm for the React UI.

```bash
cd /Users/nedya.prakasa/Projects/u-ai
./scripts/bootstrap.sh
```

The bootstrap script creates `.env` when missing, starts Docker services, seeds Casdoor, syncs APISIX routes/consumers, verifies the quota-enforced chat route, installs UI dependencies, and starts the React UI.

Open [http://localhost:5173](http://localhost:5173) and sign in with:

```text
Username: user
Password: user
```

## RAGFlow Setup

Bootstrap starts RAGFlow and points its default LLM settings at the local dummy model:

```text
Chat model:      http://dummy-model:8000/v1, model local-dummy
Embedding model: http://dummy-model:8000/v1, model local-dummy-embedding
```

The APISIX chat route also uses the local dummy model while `RAGFLOW_API_KEY` and `RAGFLOW_CHAT_ID` are still placeholders, so the UI can chat immediately after bootstrap. Configure RAGFlow when you want `/api/v1/chat/completions` to use a real RAGFlow assistant.

After RAGFlow is running:

1. Open [http://localhost:29380](http://localhost:29380).
2. Create or sign in to a RAGFlow account.
3. Create an API key in RAGFlow.
4. Create a chat assistant and copy its chat ID.
5. Update `.env`:

```bash
RAGFLOW_API_KEY=ragflow-...
RAGFLOW_CHAT_ID=<chat_assistant_id>
RAGFLOW_DATASET_ID=<optional_dataset_id_for_uploads>
```

Then rerun bootstrap to restart/sync the affected services:

```bash
./scripts/bootstrap.sh
```

## Token For Chat

After login, the UI automatically creates one active `Default UI Token` for the user if the user has no tokens yet. That default token is synced to APISIX, so the chat page can be used without manually creating a token first.

You can still create additional tokens for CLI/API clients:

```bash
./scripts/create-token.sh --name local-dev --requests-per-day 100
```

The script prints a U-AI API token:

```text
Secret: uai_...
```

Call the OpenAI-compatible API through APISIX:

```bash
curl 'http://localhost:7080/api/v1/chat/completions' \
  -H 'Authorization: Bearer uai_...' \
  -H 'Content-Type: application/json' \
  --data '{
    "model": "u-ai-ragflow",
    "messages": [{"role": "user", "content": "Hello from U-AI"}],
    "stream": false
  }'
```

Run a loop test:

```bash
./scripts/test-token.sh --token uai_...
./scripts/test-token.sh --token uai_... --forever --delay 2
```

## Local URLs

```text
Gateway API:       http://localhost:7080/api/v1
Gateway Admin:     http://localhost:7180/apisix/admin
U-AI token API:    http://localhost:23000
Custom UI:         http://localhost:5173
Casdoor:           http://localhost:28000
RAGFlow dashboard: http://localhost:29380
RAGFlow API:       http://localhost:29381
RAGFlow MinIO API: http://localhost:29000
RAGFlow MinIO UI:  http://localhost:29001
Dummy model:       http://localhost:25001
```

## Local State

U-AI token metadata and gateway-derived request events are stored in:

```text
services/u-ai-token-api/data/tokens.json
```

Bootstrap UI logs/PID are stored in:

```text
.u-ai-state/
```

Production note: keep token metadata in a proper database, and send APISIX logs to ClickHouse/OpenSearch/OTel if you need durable audit logs. The local JSON file exists only to make the development stack self-contained.

## Stop

```bash
./scripts/stop.sh
```

Delete local databases too:

```bash
./scripts/stop.sh --volumes
```

## Documents

- [Architecture](docs/architecture.md)
- [Application Responsibilities](docs/application-responsibilities.md)
- [Data Sources](docs/data-sources.md)
- [Operations](docs/operations.md)
- [Token Management](docs/token-management.md)
