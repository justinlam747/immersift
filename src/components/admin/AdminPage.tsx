import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Activity, ArrowLeft, ArrowUpRight, BarChart3, Check, ChevronRight, Clock3, KeyRound, LayoutDashboard, LockKeyhole, RefreshCw, Server, Users, Zap } from 'lucide-react';
import type { AdminOverview } from '../../core/admin';
import AdminSignups from './AdminSignups';
import { adminRequest, AdminRequestError, latency, number, timestamp } from './adminApi';
import './admin.css';

function Kpi({ label, value, detail, icon }: { label: string; value: string; detail: string; icon: ReactNode }) {
  return <article className="admin-kpi"><div><span>{label}</span>{icon}</div><strong>{value}</strong><p>{detail}</p></article>;
}
function TrafficChart({ daily }: { daily: AdminOverview['usage']['daily'] }) {
  const max = Math.max(1, ...daily.map(day => day.requests));
  const width = 700, plot = 640, slot = plot / daily.length, bar = Math.min(27, slot * .6);
  return <div className="admin-traffic-chart"><svg viewBox={`0 0 ${width} 200`} role="img" aria-label={`Daily API requests in UTC: ${daily.map(day => `${day.date}: ${day.requests} requests, ${day.failures} failed`).join('; ')}`}>
    {[0, .5, 1].map(fraction => <g key={fraction}><line x1="40" x2="688" y1={160 - fraction * 140} y2={160 - fraction * 140} className="admin-chart-grid" /><text x="0" y={164 - fraction * 140}>{Math.round(max * fraction)}</text></g>)}
    {daily.map((day, index) => { const x = 40 + slot * index + (slot - bar) / 2; return <g key={day.date}><title>{day.date}: {day.requests} requests · {day.failures} failed</title><rect x={x} y={160 - day.requests / max * 140} width={bar} height={day.requests / max * 140} rx="3" className="admin-chart-requests" /><rect x={x} y={160 - day.failures / max * 140} width={bar} height={day.failures / max * 140} rx="3" className="admin-chart-errors" />{(daily.length <= 7 || index % 5 === 0 || index === daily.length - 1) && <text x={x + bar / 2} y="185" textAnchor="middle">{new Date(`${day.date}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</text>}</g>; })}
  </svg>{!daily.some(day => day.requests) && <p className="admin-chart-empty">Your first API request will appear here.</p>}</div>;
}

export default function AdminPage() {
  const [days, setDays] = useState(7), [refresh, setRefresh] = useState(0);
  const [overview, setOverview] = useState<AdminOverview | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [token, setToken] = useState(''), [draftToken, setDraftToken] = useState(''), [locked, setLocked] = useState(false);
  const [providerFilter, setProviderFilter] = useState('all');
  const onUnauthorized = useCallback(() => { setLocked(true); setOverview(null); }, []);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    void adminRequest<AdminOverview>(`/api/admin/overview?days=${days}`, token, controller.signal)
      .then(data => { if (!controller.signal.aborted) { setOverview(data); setLocked(false); } })
      .catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof AdminRequestError && cause.status === 401) { onUnauthorized(); if (token) setError('That access token was not accepted.'); }
        else setError(cause instanceof Error ? cause.message : 'Could not load the dashboard.');
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [days, refresh, token, onUnauthorized]);
  const data = overview?.days === days ? overview : null;
  const totals = data?.usage.totals;
  const signups = data?.signups.status === 'ok' ? data.signups : null;
  const models = data?.usage.models.filter(model => providerFilter === 'all' || model.provider === providerFilter) ?? [];
  const providerTotals = (id: string) => (data?.usage.models ?? []).filter(model => model.provider === id).reduce((total, row) => ({ ...total, requests: total.requests + row.requests, failures: total.failures + row.failures }), { requests: 0, failures: 0 });
  const metric = (value?: number) => value === undefined ? '—' : number(value);

  return <div className="admin-shell">
    <aside className="admin-sidebar"><a href="/" className="admin-wordmark">immersift<span>ADMIN</span></a><div className="admin-workspace"><span className="admin-workspace-icon"><LockKeyhole size={17} /></span><div><strong>Workspace overview</strong><span>Private administration</span></div></div><nav aria-label="Admin navigation"><span className="admin-eyebrow">WORKSPACE</span><a href="#overview" aria-current="page"><LayoutDashboard size={17} />Overview</a><a href="#api-usage"><Activity size={17} />API usage</a><a href="#signups"><Users size={17} />People signed up</a></nav><a href="/" className="admin-back"><ArrowLeft size={16} />Back to studio</a><div className="admin-private"><LockKeyhole size={14} /><span>Local access only<br />Credentials stay on the server</span></div></aside>
    <main className="admin-main" id="overview"><div className="admin-breadcrumb"><a href="/">Workspace</a><ChevronRight size={13} /><span>Admin overview</span><span className="admin-local"><span />Local workspace</span></div>
      <header className="admin-header"><div><span className="admin-eyebrow">THE BIG PICTURE</span><h1>Overview</h1><p>Your audience and API activity, in one place.</p></div><div className="admin-toolbar"><label className="admin-period"><Clock3 size={15} /><span className="sr-only">Reporting period</span><select aria-label="Reporting period" value={days} onChange={event => setDays(Number(event.target.value))}><option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select></label><button className="admin-button" onClick={() => setRefresh(value => value + 1)} disabled={loading}><RefreshCw size={15} />{loading ? 'Refreshing…' : 'Refresh'}</button></div></header>
      {locked ? <section className="admin-panel admin-login"><KeyRound size={27} /><h2>Admin access</h2><p>Enter the access token configured for this studio.</p><form onSubmit={event => { event.preventDefault(); setToken(draftToken); setDraftToken(''); setRefresh(value => value + 1); }}><label htmlFor="admin-token">Access token</label><input id="admin-token" type="password" autoComplete="off" required value={draftToken} onChange={event => setDraftToken(event.target.value)} /><button className="admin-button admin-primary" type="submit" disabled={loading}>Open dashboard<ArrowUpRight size={15} /></button></form>{error && <p role="alert">{error}</p>}</section>
      : <>{error && <div className="admin-notice" role="alert">{error} {data && 'Showing the last successful refresh.'}<button onClick={() => setRefresh(value => value + 1)}>Try again</button></div>}
        <div className="admin-kpis" aria-busy={loading}>
          <Kpi label="Total signups" value={metric(signups?.total)} detail={signups ? `${number(signups.inPeriod)} new in this period` : loading ? 'Loading live waitlist…' : 'Waitlist unavailable'} icon={<Users size={17} />} />
          <Kpi label="API requests" value={metric(totals?.requests)} detail="Observed requests in this period" icon={<Zap size={17} />} />
          <Kpi label="HTTP success rate" value={totals?.requests ? `${((totals.requests - totals.failures) / totals.requests * 100).toFixed(1)}%` : '—'} detail={totals ? `${number(totals.failures)} failed requests` : 'Waiting for usage data'} icon={<Check size={17} />} />
          <Kpi label="Gemini tokens" value={totals?.tokenReports ? number(totals.totalTokens) : '—'} detail={totals?.tokenReports ? `${number(totals.tokenReports)} API usage reports` : 'Shown when the API reports tokens'} icon={<BarChart3 size={17} />} />
        </div>
        {data?.signups.status === 'unavailable' && <p className="admin-notice" role="status">{data.signups.message}</p>}
        {data?.usage.persistence === 'degraded' && <p className="admin-notice" role="alert">Usage is visible for this session, but could not be saved. Check disk permissions before restarting.</p>}
        <div className="admin-overview-grid"><section className="admin-panel"><div className="admin-section-heading"><div><h2>API activity</h2><p>Request volume by day · UTC</p></div><span className="admin-badge">{days === 1 ? 'Today' : `${days} days`}</span></div>{data ? <TrafficChart daily={data.usage.daily} /> : <p className="admin-empty" role="status">{loading ? 'Loading API activity…' : 'API activity unavailable'}</p>}<div className="admin-chart-footer"><span><i />Requests</span><span><i />Failed</span><small>Includes status checks and transfers</small></div></section>
          <section className="admin-panel admin-at-a-glance"><div className="admin-section-heading"><div><h2>At a glance</h2><p>Operational signals for this period</p></div><Server size={18} /></div><dl><div><dt>Providers configured</dt><dd>{data ? `${data.providers.filter(provider => provider.configured).length} / ${data.providers.length}` : '—'}</dd></div><div><dt>Average response time</dt><dd>{totals?.requests ? latency(totals.durationMs / totals.requests) : '—'}</dd></div><div><dt>Generation submissions</dt><dd>{data ? number(data.usage.models.filter(model => model.operation === 'generation').reduce((n, model) => n + model.requests, 0)) : '—'}</dd></div><div><dt>Verified signup emails</dt><dd>{metric(signups?.verified)}</dd></div></dl><p className="admin-fineprint">An HTTP success confirms the request was accepted. Generation outcomes and billing are available in each provider console.</p></section></div>
        <section className="admin-panel" id="api-usage" aria-labelledby="api-heading"><div className="admin-section-heading"><div><span className="admin-eyebrow">INFRASTRUCTURE</span><h2 id="api-heading">API usage</h2><p>Every connected provider, with the models and operations you use.</p></div><span className="admin-badge">{data?.providers.length ?? 6} providers</span></div>
          <div className="admin-providers">{data?.providers.map(provider => { const usage = providerTotals(provider.id); return <article key={provider.id} className="admin-provider"><div className="admin-provider-title"><h3>{provider.name}</h3><a href={provider.consoleUrl} target="_blank" rel="noreferrer" aria-label={`Open ${provider.name} usage console`}><ArrowUpRight size={16} /></a></div><p>{provider.description}</p><strong>{number(usage.requests)}<small> requests</small></strong><div><span className={`admin-connection ${provider.configured ? 'is-active' : ''}`}><i />{provider.configured ? 'Configured' : 'Not configured'}</span><small>{usage.failures ? `${number(usage.failures)} failed` : 'No errors recorded'}</small></div></article>; }) ?? <p className="admin-empty">{loading ? 'Loading providers…' : 'Providers unavailable'}</p>}</div>
          <div className="admin-model-heading"><h3>Model & operation breakdown</h3><select aria-label="Filter API provider" value={providerFilter} onChange={event => setProviderFilter(event.target.value)}><option value="all">All providers</option>{data?.providers.map(provider => <option value={provider.id} key={provider.id}>{provider.name}</option>)}</select></div>
          {models.length ? <div className="admin-table-scroll"><table><thead><tr><th scope="col">Provider / model</th><th scope="col">Operation</th><th scope="col" className="admin-numeric">Requests</th><th scope="col" className="admin-numeric">Failed</th><th scope="col" className="admin-numeric">Avg. response</th><th scope="col" className="admin-numeric">Tokens</th></tr></thead><tbody>{models.map(model => <tr key={`${model.provider}:${model.model}:${model.operation}`}><td><strong>{model.model}</strong><small className="admin-table-subtitle">{data?.providers.find(provider => provider.id === model.provider)?.name}</small></td><td><span className="admin-badge">{model.operation === 'status' ? 'Status check' : model.operation === 'session' ? 'Voice connection' : model.operation}</span></td><td className="admin-numeric">{number(model.requests)}</td><td className="admin-numeric">{number(model.failures)}</td><td className="admin-numeric">{model.requests ? latency(model.durationMs / model.requests) : '—'}</td><td className="admin-numeric">{model.tokenReports ? number(model.totalTokens) : '—'}</td></tr>)}</tbody></table></div> : <div className="admin-empty"><Activity size={25} /><h3>{loading ? 'Loading usage…' : 'No API activity recorded yet'}</h3><p>Requests will appear as you use the studio’s connected services.</p></div>}
        </section>
        <AdminSignups token={token} refresh={refresh} onUnauthorized={onUnauthorized} />
        {data && <footer className="admin-footer"><p>Tracking since {timestamp(data.usage.startedAt)} · 90-day retention · UTC reporting days</p><p>Last refreshed {timestamp(data.generatedAt)}</p><p>Usage covers this studio server, including dashboard database reads. Hosted landing-page traffic and other apps using these keys are outside this view. Provider consoles show account-wide usage and costs.</p></footer>}
      </>}
    </main>
  </div>;
}
