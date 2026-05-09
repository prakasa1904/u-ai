# Operations

## Bootstrap

```bash
cd /Users/nedya.prakasa/Projects/u-ai
./scripts/bootstrap.sh
```

`bootstrap.sh` creates `.env` when missing, starts/recreates APISIX with the current plugin config, starts OpenMeter, seeds Casdoor, syncs and verifies the APISIX quota route, and starts the React UI at [http://localhost:5173](http://localhost:5173).

Skip `/etc/hosts` changes:

```bash
./scripts/bootstrap.sh --skip-hosts
```

Start without waiting:

```bash
./scripts/bootstrap.sh --no-wait
```

## UI

Bootstrap starts the UI automatically. Use `./scripts/bootstrap.sh --no-ui` only when you want backend services without the React dev server.

Default login:

```text
user / user
```

## Configure RAGFlow

Open the RAGFlow dashboard at [http://localhost:29380](http://localhost:29380), create a RAGFlow API key and chat assistant, then update `.env`:

```bash
RAGFLOW_API_KEY=ragflow-...
RAGFLOW_CHAT_ID=<chat_assistant_id>
RAGFLOW_DATASET_ID=<optional_dataset_id>
```

After changing `.env`, rerun bootstrap so APISIX and the token API are restarted/synced consistently:

```bash
./scripts/bootstrap.sh
```

## Create Token

The UI auto-provisions one active `Default UI Token` for a logged-in user with no tokens. Use these commands when you need additional API/CLI tokens.

```bash
./scripts/create-token.sh --name local-dev
./scripts/create-token.sh --name limited --requests-per-day 100
```

## Test Token

```bash
./scripts/test-token.sh --token uai_...
./scripts/test-token.sh --token uai_... --count 20 --delay 0.5
./scripts/test-token.sh --token uai_... --forever --delay 2
```

## Curl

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

## Health Checks

```bash
curl http://localhost:7080/health
curl http://localhost:23000/health
curl http://localhost:25001/health
curl http://localhost:29380
curl http://localhost:29381
curl http://localhost:48890/api/v1/debug/metrics
```

If [http://localhost:29380](http://localhost:29380) still shows the old nginx welcome page after an update, hard-refresh the tab. The RAGFlow dashboard shell is served by nginx and may require a fresh page load after configuration changes.

## Stop

```bash
./scripts/stop.sh
```

Delete local databases and object storage:

```bash
./scripts/stop.sh --volumes
```
