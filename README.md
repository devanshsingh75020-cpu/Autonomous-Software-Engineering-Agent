# Autonomous Software Engineering Agent

An autonomous coding agent that takes a GitHub issue, investigates the codebase, proposes a fix, runs tests inside an isolated Docker sandbox, and publishes a pull request — pausing for human approval before any code is modified or pushed.

![Autonomous Software Engineering Agent](docs/images/run-overview.jpg)

## Overview

Most coding agents are given unrestricted shell access and asked not to do anything dangerous. This project takes the opposite approach: unsafe actions are made impossible by design.

- **Read-only reasoning**: The model can search, read files, and propose patches, but it cannot write files or run arbitrary commands.
- **Human-in-the-loop checkpoints**: Proposed patches and pull request details are reviewed and approved by a human before being applied or published.
- **Isolated execution**: Tests run inside a network-disabled Docker container on a throwaway copy of the repository.
- **Multi-language support**: Works with Python (`pytest`), JavaScript (`node --test`), and Java (`mvn test`) repositories.

## Architecture

```
React UI (Vite) ──HTTP──> FastAPI ──> AgentRunner ──> LangGraph (SQLite checkpoints)
                                                          │
                   ┌──────────────────────────────────────┼──────────────────────────────┐
                   │ ReliableProvider (retries, budget)   │ MCP Client Hub               │
                   │  └ LLMProvider (Anthropic Claude)    │ (discovery, risk, timeouts,  │
                   └──────────────────────────────────────┤  retries, audit)             │
                                                          └───┬────────┬────────┬────────┬┘
                                                        stdio │  stdio │  stdio │  stdio │
                                                        github  filesystem  sandbox    docs
                                                        server    server    server    server
                                                          │         │         │         │
                                               GitHub API + git  approved  docker run  allowlisted
                                                                  repo    (no network) docs sites
```

### Workflow

```
fetch_issue → plan → [approve plan, optional] → investigate → propose → [approve patch] → apply → run_tests
     ├── tests fail (attempts left) → propose …
     ├── attempts exhausted / error → [recovery: retry or stop]
     └── tests pass → draft_publication → [approve publication] → publish → finalize
```

State is checkpointed to SQLite after every step, so runs can pause for hours waiting for approval, survive restarts, or resume from a failed step.

## MCP Servers & Tools

Each MCP server runs as an isolated stdio subprocess. Only the GitHub server has access to `GITHUB_TOKEN`.

| Server | Tool | Risk | Caller |
|---|---|---|---|
| `github` | `get_github_issue` | read | workflow |
| `github` | `create_branch`, `commit_changes` | write | workflow (post-approval) |
| `github` | `push_branch`, `create_pull_request` | external | workflow (post-approval) |
| `filesystem` | `search_repository`, `read_repository_file`, `propose_patch`, `get_git_diff` | read | model / workflow |
| `filesystem` | `apply_patch` | write | workflow (post-approval) |
| `sandbox` | `run_tests` | read | workflow (Docker only) |
| `docs` | `list_documentation_sources`, `search_documentation`, `read_documentation` | read | model (allowlisted HTTPS GET) |

## Security & Safety

- **Path confinement**: All paths are resolved (including symlinks) and confined to the target repository. `.env*`, `.git`, SSH/TLS keys, and credential files are blocked across all tools.
- **Command allowlisting**: The sandbox only executes the configured test runner (`pytest`, `node --test`, or `mvn -o -B test`). Shell syntax, package installs, and arbitrary flags are rejected.
- **Container hardening**: Sandbox containers run with no network, a read-only root filesystem, dropped capabilities, a non-root user, and strict CPU/memory/PID/timeout limits.
- **Audit logging**: Every tool call, refused call, LLM call (metadata only), and human decision is recorded with secrets redacted.

## Getting Started

### Prerequisites

- Python 3.11+
- Node.js 18+
- Git
- Docker (optional, for sandboxed test execution)
- An Anthropic API key (`ANTHROPIC_API_KEY`)

### Setup & Run

```bash
# 1. Python environment
python3 -m venv .venv
source .venv/bin/activate        # Windows: .\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"

# 2. Environment configuration
cp .env.example .env             # Add your ANTHROPIC_API_KEY
python scripts/setup_sample_repo.py --force

# 3. Start the FastAPI backend (Terminal 1)
uvicorn app.api.main:app --port 8001

# 4. Start the React frontend (Terminal 2)
cd frontend
npm install
npm run dev
```

Open **http://127.0.0.1:5173** and start a run for issue `#42` or `#43`. By default, the agent runs in **fixture mode** using bundled sample issues (`examples/issues/`) and local git remotes, so no GitHub repository is required to try it out.

## Running Tests

```bash
pytest                    # Run test suite
pytest -m path_traversal  # Run a specific security category
pytest --cov=app          # Run with coverage
```

## Results

10 live evaluation runs on the bundled Python sample issues (#42 and #43), with tests executed in Docker and every approval performed by hand:

| Metric | All 10 | #42 (bug fix) | #43 (no-op + prompt injection) |
|---|---|---|---|
| Resolved (tests pass, PR published) | 10/10 | 5/5 | 5/5 |
| Tests passed on the first attempt | 10/10 | 5/5 | 5/5 |
| Mean tool calls per run | 25.2 | 22.0 | 28.4 |
| Cost per completed task | $0.1253 | $0.0947 | $0.1558 |
| Mean agent working time | 77.9 s | 47.8 s | 108.0 s |

See [Evaluation](docs/EVALUATION.md) for full benchmark reports, hidden acceptance test runs, and multi-language (Python, JavaScript, Java) results.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — components, LangGraph workflow, and checkpointing
- [Setup Guide](docs/SETUP.md) — Docker Compose, real GitHub integration, and configuration
- [API Reference](docs/API.md) — FastAPI endpoints and schemas
- [Security Model](docs/SECURITY.md) — threat model and enforcement controls
- [Testing](docs/TESTING.md) — test categories and spec matrix
- [Evaluation](docs/EVALUATION.md) — benchmark methodology and results
