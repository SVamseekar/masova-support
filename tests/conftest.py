"""
Pytest configuration for masova-support tests.
"""

import os
import sys
from pathlib import Path

# Fixture values only (never real secrets). setdefault so CI/job env wins.
# Needed because main.py runs check_environment() at import time; tests that
# import the app cannot rely on per-test monkeypatch if collection/import
# happens first. Matches CI's JWT_SECRET / AGENT_TRIGGER_API_KEY / BACKEND_URL.
os.environ.setdefault(
    "JWT_SECRET",
    "test-secret-at-least-64-characters-long-for-hs512-aaaaaaaaaaaaaaaaaaaaaa",
)
os.environ.setdefault("AGENT_TRIGGER_API_KEY", "test-trigger-key")
os.environ.setdefault("BACKEND_URL", "http://127.0.0.1:9")

_src = str(Path(__file__).parent.parent / "src")
# Insert at position 0 AND remove any path entry pointing at the legacy
# top-level masova_agent/ package so src/masova_agent/ always wins.
_root = str(Path(__file__).parent.parent)
if _root not in sys.path:
    sys.path.append(_root)  # Demo seed helper lives under scripts/.
if _src not in sys.path:
    sys.path.insert(0, _src)

collect_ignore = ["test_scenarios.py"]

import pytest


@pytest.fixture(autouse=True)
def _isolate_jsonl_stores(tmp_path, monkeypatch):
    """
    Redirect proposal/run JSONL stores to a per-test tmp dir by default.

    Without this, any test exercising an agent's rule-fallback path (which
    writes proposals/runs unconditionally, not just through mocked HTTP calls)
    falls through to the real repo-relative data/proposals/ and data/runs/
    directories and pollutes live demo data with mock store ids like "s1" /
    "store-1". A test that needs a specific PROPOSAL_DATA_DIR/RUN_DATA_DIR can
    still monkeypatch.setenv(...) after this fixture runs to override it.
    """
    monkeypatch.setenv("PROPOSAL_DATA_DIR", str(tmp_path / "proposals"))
    monkeypatch.setenv("RUN_DATA_DIR", str(tmp_path / "runs"))
    monkeypatch.setenv("OPS_PREFER_LLM", "false")
    monkeypatch.delenv("DURABLE_STORE", raising=False)
    monkeypatch.delenv("RUN_STORE_PATH", raising=False)
    monkeypatch.setenv("DEMO_MODE", "false")
    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)

    # These modules cache a module-level "_loaded" flag plus in-memory state
    # from whichever directory loaded first in this process — reset both so
    # the new tmp-dir env vars actually take effect for this test.
    from masova_agent.runtime import proposal_store, run_store, store_registry

    from masova_agent.runtime import circuit, rate_limit

    circuit._reset_for_tests()
    rate_limit._reset_for_tests()
    monkeypatch.setattr(run_store, "_RUNS_PATH", None)
    proposal_store.clear_for_tests()
    run_store.clear_for_tests()
    store_registry.clear_for_tests()
    yield
    proposal_store.clear_for_tests()
    run_store.clear_for_tests()
    store_registry.clear_for_tests()
