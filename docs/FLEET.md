# Customer support and store operations

Run one FastAPI app from the repository root. Use one worker and one active instance. Each process starts the scheduler, consumes review events and owns an in-memory audit chain. Running Enterprise Fleet alongside this service against the same backend could duplicate jobs.

```sh
python -m pip install -r requirements.txt
python -m pip install -e . --no-deps
python -m uvicorn src.masova_agent.main:app --host 127.0.0.1 --port 8000 --workers 1
```

Set the existing Support environment variables before startup. The customer endpoint still verifies a customer JWT and forwards it to the platform. Store tools use the separate outbound `AGENT_TOKEN` and `BACKEND_URL`. The console and Copilot use `X-Agent-Api-Key`.

## Interface compatibility

| Endpoint | Contract |
| --- | --- |
| `POST /agent/chat` | Customer message and optional `sessionId` |
| `POST /agent/manager/chat` | Accepts `session_id` or `sessionId` and `store_id` or `storeId`. Returns both session spellings. Send `message` or `audioBase64` and `mimeType`. Voice requests can return a transcript and audio. |
| `GET /agents` and `GET /agent/runs` | Support list responses |
| `GET /agent/registry` and `GET /agent/history` | Console catalog and filtered history with chain verification |
| `GET /agent/stores` | Store IDs and names from the platform |
| `GET /agent/runs/{run_id}` | One audit record with tool trace |
| `GET /agent/proposals` | Approval queue, optionally filtered by store, agent, type or status |
| `POST /agent/proposals/{proposal_id}/resolve` | Records approval or rejection of a pending proposal. Final production actions remain with the platform. |

Use the existing RMS manager drawer through the gateway or open `/console` over HTTPS or localhost. For the standalone console, enter a dedicated scoped operator key and press Enter. Use a trusted browser profile. The console stores thread history locally, including proposal details. Keep the master key server-side. The console does not issue production triggers on page load.

Use `AGENT_API_KEYS` for scoped credentials. Read access uses `read:registry`, `read:runs` and `read:proposals`. Give managers `chat:manager` for Copilot. Grant `trigger:<agent_id>` for each allowed specialist and `resolve:proposals` only to reviewers. API keys are service-level credentials. A store selection filters operations and does not confer tenant authorization. Restrict access at the gateway. The legacy trigger key has all scopes when scoped keys are absent.

## Storage and rollout

- Keep `DURABLE_STORE=jsonl` for existing Support history. Preserve the original data directories and `RUN_STORE_PATH` if configured. Existing Support records can be read and extended in place. Back up both logs before rollout. Confirm chain verification before and after the first run.
- Optional `DURABLE_STORE=firestore` uses application default credentials and `FIRESTORE_PROJECT` or the configured cloud project. It writes `fleet_runs` and `fleet_proposals`. Switching backends does not copy old records. Use an isolated project for staging. Monitor fallback warnings because local JSONL on ephemeral instances can be lost and is not replayed automatically.
- Production manuals come from `data/knowledge` or `OPS_KNOWLEDGE_DIR`. Set the directory explicitly for a wheel-only install. The synthetic Paris manuals are isolated in the demo package. Configure `GEMINI_TTS_MODEL` separately from the conversation model.
- Before deploying, exercise the RMS gateway, real store catalog, customer JWT, voice and persistence against a staging environment. Keep production approval execution with the restaurant platform. For rollback, stop the service first, restore the prior release and matching log backup, and reconcile subsequent decisions before restarting.

## Isolated demo

Use a separate local environment with test credentials, `DEMO_MODE=true`, `OPS_PREFER_LLM=false`, local JSONL and no shared Redis or production URLs. Leave storage overrides unset. The service seeds synthetic SQLite data on first startup. Demo runs and proposals default to `data/demo/`. Demo approvals can change synthetic data. Demo inspection routes return 404 outside demo mode. Never point a demo at production storage.

Run `python -m pytest tests -q` for offline regression tests. The integration marker selects separate live tests.
