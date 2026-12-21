import { useEffect, useState } from 'react'
import './App.css'

const API_BASE = '/api'

function ofLimit(used, limit, money = false) {
  const shown = money ? `$${Number(used).toFixed(2)}` : String(used)
  if (limit == null) return shown
  return `${shown} of ${money ? `$${Number(limit).toFixed(2)}` : limit}`
}

function limitLabel(name, limit, money = false) {
  if (limit == null) return name
  return `${name} (limit ${money ? `$${Number(limit).toFixed(2)}` : limit})`
}

export default function App() {
  const [issueNumber, setIssueNumber] = useState(42)
  const [instructions, setInstructions] = useState('')
  const [runs, setRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState(null)
  const [view, setView] = useState(null)
  const [audit, setAudit] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState('')

  async function fetchRuns() {
    try {
      const res = await fetch(`${API_BASE}/runs`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const list = Array.isArray(data) ? data : []
      setRuns(list)
      if (!selectedRunId && list.length > 0) {
        setSelectedRunId(list[0].id)
      }
    } catch (err) {
      setError(`Cannot reach the API: ${err.message}`)
    }
  }

  async function fetchRunDetail(runId) {
    if (!runId) return
    try {
      const [detailRes, auditRes] = await Promise.all([
        fetch(`${API_BASE}/runs/${runId}`),
        fetch(`${API_BASE}/runs/${runId}/audit`),
      ])
      if (detailRes.ok) setView(await detailRes.json())
      if (auditRes.ok) setAudit(await auditRes.json())
    } catch (err) {
      setError(`Failed to load run ${runId}: ${err.message}`)
    }
  }

  useEffect(() => {
    fetchRuns()
  }, [])

  useEffect(() => {
    fetchRunDetail(selectedRunId)
  }, [selectedRunId])

  useEffect(() => {
    const status = view?.run?.status
    if (!status || !['queued', 'running', 'resuming'].includes(status)) return
    const timer = setInterval(() => {
      fetchRunDetail(selectedRunId)
      fetchRuns()
    }, 3000)
    return () => clearInterval(timer)
  }, [view, selectedRunId])

  async function startRun(e) {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await fetch(`${API_BASE}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issue_number: Number(issueNumber),
          instructions,
        }),
      })
      const text = await res.text()
      const data = text ? JSON.parse(text) : null
      if (!res.ok) {
        throw new Error(`API error ${res.status}: ${text}`)
      }
      await fetchRuns()
      setSelectedRunId(data.run_id)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  async function retryRun() {
    if (!selectedRunId) return
    setError('')
    const res = await fetch(`${API_BASE}/runs/${selectedRunId}/retry`, { method: 'POST' })
    if (!res.ok) {
      const text = await res.text()
      setError(`API error ${res.status}: ${text}`)
      return
    }
    fetchRunDetail(selectedRunId)
  }

  async function sendApproval(approved, extra = {}) {
    if (!selectedRunId) return
    setError('')
    const res = await fetch(`${API_BASE}/runs/${selectedRunId}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved, feedback, ...extra }),
    })
    if (!res.ok) {
      const text = await res.text()
      setError(`API error ${res.status}: ${text}`)
      return
    }
    setFeedback('')
    fetchRunDetail(selectedRunId)
  }

  const run = view?.run
  const state = view?.state || {}
  const pending = view?.pending_approval
  const usage = view?.usage || {}
  const failure = view?.failure
  const retry = view?.retry || {}
  const limits = usage.limits || {}

  return (
    <div className="layout">
      <aside className="sidebar">
        <form onSubmit={startRun} className="field">
          <h2>Start a run</h2>
          <div className="field">
            <label htmlFor="issue-num">GitHub issue number</label>
            <input
              id="issue-num"
              type="number"
              value={issueNumber}
              onChange={(e) => setIssueNumber(e.target.value)}
              min={1}
              step={1}
            />
          </div>
          <div className="field">
            <label htmlFor="extra-inst">Extra instructions (optional)</label>
            <textarea
              id="extra-inst"
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </div>
          <button className="btn" type="submit" disabled={loading}>
            Start
          </button>
        </form>

        {error && <div className="banner error">{error}</div>}

        <hr style={{ borderColor: 'var(--border)', width: '100%', margin: '0.25rem 0' }} />

        <div className="field">
          <h2>Runs</h2>
          <div className="runs-list">
            {runs.map((r) => (
              <label key={r.id} className={`run-item ${r.id === selectedRunId ? 'active' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <input
                  type="radio"
                  name="run_select"
                  checked={r.id === selectedRunId}
                  onChange={() => setSelectedRunId(r.id)}
                />
                <span>#{r.issue_number}: {r.status} ({r.id})</span>
              </label>
            ))}
          </div>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => {
              fetchRuns()
              fetchRunDetail(selectedRunId)
            }}
          >
            Refresh
          </button>
        </div>
      </aside>

      <main className="main">
        <h1>Autonomous Software Engineering Agent</h1>

        {!run ? (
          <div className="banner info">Start a run from the sidebar.</div>
        ) : (
          <>
            <h2>
              Run {run.id}: issue #{run.issue_number}
            </h2>

            <div className="metrics">
              <div className="metric">
                <div className="metric-label">Status</div>
                <div className="metric-value">{run.status}</div>
              </div>
              <div className="metric">
                <div className="metric-label">Phase</div>
                <div className="metric-value">{state.phase || '-'}</div>
              </div>
              <div className="metric">
                <div className="metric-label">Fix attempts</div>
                <div className="metric-value">{state.fix_attempts ?? 0}</div>
              </div>
              <div className="metric">
                <div className="metric-label">{limitLabel('Cost', limits.max_cost_usd, true)}</div>
                <div className="metric-value">
                  {usage.pricing ? `$${Number(usage.cost_usd || 0).toFixed(2)}` : 'unknown'}
                </div>
              </div>
              <div className="metric">
                <div className="metric-label">{limitLabel('Tool calls', limits.max_tool_calls)}</div>
                <div className="metric-value">{usage.tool_calls ?? 0}</div>
              </div>
            </div>

            <div className="subtext">
              Model calls: {ofLimit(usage.llm_calls ?? 0, limits.max_llm_calls)}
              {usage.failed_llm_calls ? ` plus ${usage.failed_llm_calls} failed attempt(s), not billed` : ''}
              {' · '}tokens in/out: {(usage.input_tokens ?? 0).toLocaleString()} / {(usage.output_tokens ?? 0).toLocaleString()}
              {' · '}cache read/write: {(usage.cache_read_tokens ?? 0).toLocaleString()} / {(usage.cache_write_tokens ?? 0).toLocaleString()}
            </div>

            {failure ? (
              <>
                <div className="banner error">
                  <strong>{failure.code}</strong> during <code>{failure.step}</code>: {failure.message}
                </div>
                <div className="banner info">What to do: {failure.hint}</div>
                {retry.available ? (
                  <div className="actions">
                    <button className="btn" onClick={retryRun}>
                      {retry.from_step ? `Retry from '${retry.from_step}'` : 'Retry the run'} ({retry.max_retries - retry.retries_used} retries left)
                    </button>
                  </div>
                ) : (
                  retry.reason && <div className="subtext">Retry not available: {retry.reason}.</div>
                )}
              </>
            ) : (
              (run.error || state.error) && <div className="banner error">{run.error || state.error}</div>
            )}

            {['queued', 'running', 'resuming'].includes(run.status) && (
              <div className="banner info">The agent is working. Press Refresh to update.</div>
            )}

            {state.issue && (
              <details>
                <summary>Issue</summary>
                <pre>{state.issue}</pre>
              </details>
            )}

            {state.plan && (
              <div style={{ marginTop: '1.25rem' }}>
                <h3>Plan</h3>
                <p>{state.plan.summary}</p>
                <ol>
                  {(state.plan.steps || []).map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
                {state.plan.acceptance_criteria && (
                  <div className="subtext">Acceptance criteria: {state.plan.acceptance_criteria.join('; ')}</div>
                )}
                {state.plan.files_to_change && (
                  <div className="subtext">Files expected to change: {state.plan.files_to_change.join(', ')}</div>
                )}
              </div>
            )}

            {(state.searches?.length > 0 || state.files_examined?.length > 0) && (
              <details>
                <summary>Investigation</summary>
                {(state.searches || []).map((s, i) => (
                  <div key={i} style={{ marginTop: '0.5rem' }}>
                    <strong>search</strong> <code>{s.query}</code> ({s.by})
                    <pre>{(s.result || '').slice(0, 1500)}</pre>
                  </div>
                ))}
                {state.files_examined?.length > 0 && (
                  <p><strong>Files examined:</strong> {state.files_examined.join(', ')}</p>
                )}
                {state.findings && (
                  <div>
                    <strong>Findings</strong>
                    <p>{state.findings}</p>
                  </div>
                )}
              </details>
            )}

            {state.docs_consulted?.length > 0 && (
              <details>
                <summary>
                  Documentation consulted ({state.docs_consulted.filter((d) => d.tool === 'read').length} page(s) read)
                </summary>
                <div className="subtext">Recorded from the documentation tool calls. Pages that were read are cited in the pull request.</div>
                <ul>
                  {state.docs_consulted.map((d, i) =>
                    d.tool === 'read' ? (
                      <li key={i}>
                        <strong>read</strong> {d.title || '(untitled)'}: {d.url} · source <code>{d.source || '-'}</code> · during {d.node}
                      </li>
                    ) : (
                      <li key={i}>
                        <strong>search</strong> <code>{d.query}</code> in <code>{d.source}</code> ({d.ok ? 'ok' : 'failed'}) · during {d.node}
                      </li>
                    )
                  )}
                </ul>
              </details>
            )}

            {pending && pending.kind === 'plan_approval' && (
              <div className="banner info">
                <h3>Approval needed: plan ({pending.reason})</h3>
                <p className="subtext">Nothing has been investigated or changed yet. Approve the plan, or reject it with feedback to get a revised one.</p>
                <div className="field">
                  <label>Feedback (needed for a revised plan)</label>
                  <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                </div>
                <div className="actions">
                  <button className="btn" onClick={() => sendApproval(true)}>Approve plan</button>
                  <button className="btn btn-secondary" onClick={() => sendApproval(false)}>Reject plan</button>
                </div>
              </div>
            )}

            {pending && pending.kind === 'recovery' && (
              <div className="banner info">
                <h3>Decision needed: {pending.reason === 'tests_could_not_run' ? 'tests could not run' : 'tests still fail'}</h3>
                <p>{pending.message}</p>
                {pending.last_test_run?.failing_tests?.length > 0 && (
                  <p><strong>Failing tests:</strong> {pending.last_test_run.failing_tests.join(', ')}</p>
                )}
                <div className="subtext">
                  Fix attempts used: {pending.fix_attempts} of {pending.max_fix_attempts} · changed files: {(pending.applied_files || []).join(', ') || 'none'}
                </div>
                {pending.reason !== 'tests_could_not_run' && (
                  <div className="field">
                    <label>Guidance for the next attempt (optional)</label>
                    <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                  </div>
                )}
                <div className="actions">
                  <button className="btn" onClick={() => sendApproval(true)}>
                    {pending.reason === 'tests_could_not_run' ? 'Re-run the tests' : 'Try another fix'}
                  </button>
                  <button className="btn btn-secondary" onClick={() => sendApproval(false)}>Stop the run</button>
                </div>
              </div>
            )}

            {pending && pending.kind === 'publish_approval' && (
              <div className="banner info">
                <h3>Approval needed: publish to GitHub</h3>
                <div className="subtext">
                  Push target: {pending.push_target} · base branch: {pending.base} · files: {(pending.files || []).join(', ')}
                </div>
                <div className="field">
                  <label>Feedback (to have the agent redraft instead)</label>
                  <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                </div>
                <div className="actions">
                  <button className="btn" onClick={() => sendApproval(true, { publish_up_to: 'pull_request' })}>Approve and publish</button>
                  <button className="btn btn-secondary" onClick={() => sendApproval(false)}>Reject</button>
                </div>
              </div>
            )}

            {pending && pending.kind === 'patch_approval' && (
              <div className="banner info">
                <h3>Approval needed ({pending.reason})</h3>
                {pending.rationale && <p>{pending.rationale}</p>}
                {(pending.proposals || []).map((p, i) => (
                  <div key={i} style={{ marginBottom: '0.75rem' }}>
                    <strong>{p.path}</strong> (+{p.added} / -{p.removed}){p.is_new_file ? ' (new file)' : ''}
                    <pre>{p.diff}</pre>
                  </div>
                ))}
                <div className="field">
                  <label>Feedback (needed if you reject and want a revision)</label>
                  <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                </div>
                <div className="actions">
                  <button className="btn" onClick={() => sendApproval(true)}>Approve and apply</button>
                  <button className="btn btn-secondary" onClick={() => sendApproval(false)}>Reject</button>
                </div>
              </div>
            )}

            {state.applied_changes && state.applied_changes.length > 0 && (
              <div style={{ marginTop: '1.25rem' }}>
                <h3>Applied changes</h3>
                {state.applied_changes.map((c, i) => (
                  <div key={i}>
                    <strong>{c.path}</strong> (attempt {c.attempt})
                    <pre>{c.diff}</pre>
                  </div>
                ))}
              </div>
            )}

            {state.repo_diff && (
              <details open>
                <summary>Full repository diff (git diff)</summary>
                <pre>{state.repo_diff}</pre>
              </details>
            )}

            {state.test_runs?.length > 0 && (
              <div style={{ marginTop: '1.25rem' }}>
                <h3>Test runs (Docker sandbox)</h3>
                {state.test_runs.map((t, i) => (
                  <details key={i}>
                    <summary>Attempt {t.attempt ?? i + 1}: {t.passed ? 'PASSED' : 'FAILED'}</summary>
                    <pre>{t.output || JSON.stringify(t, null, 2)}</pre>
                  </details>
                ))}
              </div>
            )}

            {state.publication && (
              <div style={{ marginTop: '1.25rem' }}>
                <h3>Publication</h3>
                {state.publication.branch && <p>Branch: <code>{state.publication.branch}</code></p>}
                {state.publication.pull_request?.url && (
                  <p>Pull request #{state.publication.pull_request.number}: {state.publication.pull_request.url}</p>
                )}
              </div>
            )}

            {state.summary && (
              <div style={{ marginTop: '1.25rem' }}>
                <h3>Summary</h3>
                <p>{state.summary}</p>
              </div>
            )}

            {state.timeline && state.timeline.length > 0 && (
              <details>
                <summary>Timeline (time, model calls, tool calls and cost per step)</summary>
                <div style={{ overflowX: 'auto', marginTop: '0.5rem' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--muted)' }}>
                        <th style={{ padding: '0.4rem' }}>step</th>
                        <th style={{ padding: '0.4rem' }}>outcome</th>
                        <th style={{ padding: '0.4rem' }}>started (UTC)</th>
                        <th style={{ padding: '0.4rem' }}>seconds</th>
                        <th style={{ padding: '0.4rem' }}>model calls</th>
                        <th style={{ padding: '0.4rem' }}>tool calls</th>
                        <th style={{ padding: '0.4rem' }}>cost (USD)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.timeline.map((e, i) => (
                        <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '0.4rem' }}>{e.step}</td>
                          <td style={{ padding: '0.4rem' }}>{e.outcome}</td>
                          <td style={{ padding: '0.4rem' }}>{(e.started_at || '').slice(11, 19)}</td>
                          <td style={{ padding: '0.4rem' }}>{(e.duration_ms / 1000).toFixed(2)}</td>
                          <td style={{ padding: '0.4rem' }}>{e.llm_calls ?? '-'}</td>
                          <td style={{ padding: '0.4rem' }}>{e.tool_calls ?? '-'}</td>
                          <td style={{ padding: '0.4rem' }}>{Number(e.cost_usd || 0).toFixed(4)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}

            {audit && (
              <details>
                <summary>Audit log</summary>
                <pre>{JSON.stringify(audit, null, 2)}</pre>
              </details>
            )}
          </>
        )}
      </main>
    </div>
  )
}
