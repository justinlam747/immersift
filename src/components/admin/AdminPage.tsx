import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Activity, ArrowLeft, ArrowUpRight, BarChart3, Check, ChevronRight, Clock3, DollarSign, KeyRound, LayoutDashboard, LockKeyhole, RefreshCw, Server, Users, Zap } from 'lucide-react';
import type { AdminOverview } from '../../core/admin';
import AdminSignups from './AdminSignups';
import AdminHistory from './AdminHistory';
import AdminCosts from './AdminCosts';
import AdminModelCost from './AdminModelCost';
import TrafficChart from './AdminTrafficChart';
import { adminRequest, AdminRequestError, latency, number, timestamp, usd } from './adminApi';
import './admin.css';

function Kpi({ label, value, detail, icon }: { label: string; value: string; detail: string; icon: ReactNode }) {
  return <article className="admin-kpi"><div><span>{label}</span>{icon}</div><strong className={value === 'Unavailable' ? 'admin-value-missing' : undefined}>{value}</strong><p>{detail}</p></article>;
}
export default function AdminPage() {
  const [days, setDays] = useState(30), [refresh, setRefresh] = useState(0);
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
  const costs = data?.costs;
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
          <Kpi label="API requests" value={metric(totals?.requests)} detail={`Observed HTTP activity · ${usd(costs?.usd)} known period cost`} icon={<Zap size={17} />} />
          <Kpi label="Known API cost · USD" value={usd(costs?.usd)} detail="Partial total · billed amounts + estimates" icon={<DollarSign size={17} />} />
          <Kpi label="Avg. generation cost · USD" value={usd(costs?.averageGenerationUsd)} detail={`${number(costs?.pricedRequests ?? 0)} priced generations only`} icon={<DollarSign size={17} />} />
          <Kpi label="HTTP success rate" value={totals?.requests ? `${((totals.requests - totals.failures) / totals.requests * 100).toFixed(1)}%` : '—'} detail={totals ? `${number(totals.failures)} failed HTTP requests · failure costs unavailable` : 'Waiting for usage data'} icon={<Check size={17} />} />
          <Kpi label="Gemini tokens" value={totals?.tokenReports ? number(totals.totalTokens) : '—'} detail={`${totals?.pricedTokenReports ? `${usd(totals.estimatedCostUsd)} estimated` : 'Cost unavailable'} · ${number(totals?.pricedTokenReports ?? 0)} / ${number(totals?.tokenReports ?? 0)} reports priced`} icon={<BarChart3 size={17} />} />
        </div>
        {costs && data && <AdminCosts costs={costs} providers={data.providers} />}
        {data?.history && <AdminHistory history={data.history} providers={data.providers} costs={costs} />}
        {data?.signups.status === 'unavailable' && <p className="admin-notice" role="status">{data.signups.message}</p>}
        {data?.usage.persistence === 'degraded' && <p className="admin-notice" role="alert">Usage is visible for this session, but could not be saved. Check disk permissions before restarting.</p>}
        <div className="admin-overview-grid"><section className="admin-panel"><div className="admin-section-heading"><div><h2>API activity</h2><p>Request volume by day · UTC</p></div><span className="admin-badge">{days === 1 ? 'Today' : `${days} days`}</span></div>{data ? <TrafficChart daily={data.usage.daily} /> : <p className="admin-empty" role="status">{loading ? 'Loading API activity…' : 'API activity unavailable'}</p>}<div className="admin-chart-footer"><span><i />Requests</span><span><i />Failed</span><small>Includes status checks and transfers</small></div></section>
          <section className="admin-panel admin-at-a-glance"><div className="admin-section-heading"><div><h2>At a glance</h2><p>Operational signals for this period</p></div><Server size={18} /></div><dl><div><dt>Providers configured</dt><dd>{data ? `${data.providers.filter(provider => provider.configured).length} / ${data.providers.length}` : '—'}</dd></div><div><dt>Average response time</dt><dd>{totals?.requests ? latency(totals.durationMs / totals.requests) : '—'}</dd></div><div><dt>Generation submissions</dt><dd>{data ? number(data.usage.models.filter(model => model.operation === 'generation').reduce((n, model) => n + model.requests, 0)) : '—'}</dd></div><div><dt>Verified signup emails</dt><dd>{metric(signups?.verified)}</dd></div></dl><p className="admin-fineprint">An HTTP success confirms the request was accepted. Generation outcomes and billing are available in each provider console.</p></section></div>
        <section className="admin-panel" id="api-usage" aria-labelledby="api-heading"><div className="admin-section-heading"><div><span className="admin-eyebrow">INFRASTRUCTURE</span><h2 id="api-heading">API usage</h2><p>Every connected provider, with the models and operations you use.</p></div><span className="admin-badge">{data?.providers.length ?? 6} providers</span></div>
          <div className="admin-providers">{data?.providers.map(provider => { const usage = providerTotals(provider.id), cost = costs?.providers.find(row => row.provider === provider.id); return <article key={provider.id} className="admin-provider"><div className="admin-provider-title"><h3>{provider.name}</h3><a href={provider.consoleUrl} target="_blank" rel="noreferrer" aria-label={`Open ${provider.name} usage console`}><ArrowUpRight size={16} /></a></div><p>{provider.description}</p><strong>{number(usage.requests)}<small> observed HTTP requests</small></strong><section className="admin-provider-cost"><strong>{usd(cost?.usd)}</strong><span>USD · {cost?.usd == null ? provider.id === 'supabase' ? 'plan costs unallocated' : 'cost unavailable' : cost.estimatedUsd !== null ? 'estimated / partial' : 'imported billed cost'}</span></section><div><span className={`admin-connection ${provider.configured ? 'is-active' : ''}`}><i />{provider.configured ? 'Configured' : 'Not configured'}</span><small>{usage.failures ? `${number(usage.failures)} failed` : 'No errors recorded'}</small></div></article>; }) ?? <p className="admin-empty">{loading ? 'Loading providers…' : 'Providers unavailable'}</p>}</div>
          <div className="admin-model-heading"><h3>Model & operation breakdown</h3><select aria-label="Filter API provider" value={providerFilter} onChange={event => setProviderFilter(event.target.value)}><option value="all">All providers</option>{data?.providers.map(provider => <option value={provider.id} key={provider.id}>{provider.name}</option>)}</select></div>
          {models.length ? <div className="admin-table-scroll"><table><thead><tr><th scope="col">Provider / model</th><th scope="col">Operation</th><th scope="col" className="admin-numeric">Requests</th><th scope="col" className="admin-numeric">Failed</th><th scope="col" className="admin-numeric">Avg. response</th><th scope="col" className="admin-numeric">Tokens</th><th scope="col" className="admin-numeric">Period cost · USD</th></tr></thead><tbody>{models.map(model => <tr key={`${model.provider}:${model.model}:${model.operation}`}><td><strong>{model.model}</strong><small className="admin-table-subtitle">{data?.providers.find(provider => provider.id === model.provider)?.name}</small></td><td><span className="admin-badge">{model.operation === 'status' ? 'Status check' : model.operation === 'session' ? 'Voice connection' : model.operation}</span></td><td className="admin-numeric">{number(model.requests)}</td><td className="admin-numeric">{number(model.failures)}</td><td className="admin-numeric">{model.requests ? latency(model.durationMs / model.requests) : '—'}</td><td className="admin-numeric">{model.tokenReports ? number(model.totalTokens) : '—'}</td><td className="admin-numeric"><AdminModelCost costs={costs} model={model} /></td></tr>)}</tbody></table></div> : <div className="admin-empty"><Activity size={25} /><h3>{loading ? 'Loading usage…' : 'No API activity recorded yet'}</h3><p>Requests will appear as you use the studio’s connected services.</p></div>}
        </section>
        <AdminSignups token={token} refresh={refresh} onUnauthorized={onUnauthorized} />
        {data && <footer className="admin-footer"><p>Tracking since {timestamp(data.usage.startedAt)} · 90-day retention · UTC reporting days</p><p>Last refreshed {timestamp(data.generatedAt)}</p><p>Measured HTTP usage covers this studio server, including dashboard database reads. Imported fal analytics and billing cover selected model endpoints across the fal account and may include other apps or keys. Provider consoles show full account usage and costs.</p></footer>}
      </>}
    </main>
  </div>;
}
