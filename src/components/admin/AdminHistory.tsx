import type { AdminProvider, UsageCosts, UsageHistory } from '../../core/admin';
import TrafficChart from './AdminTrafficChart';
import { number, timestamp, usd } from './adminApi';

export default function AdminHistory({ history, providers, costs }: { history: UsageHistory; providers: AdminProvider[]; costs?: UsageCosts }) {
  return <section className="admin-panel admin-history" aria-labelledby="history-heading">
    <div className="admin-section-heading"><div><span className="admin-eyebrow">PAST ACTIVITY</span><h2 id="history-heading">Historical generation requests</h2><p>Provider analytics and confirmed saved jobs · UTC</p></div><div className="admin-history-total"><strong>{number(history.requests)}</strong><span>minimum confirmed</span></div></div>
    <TrafficChart daily={history.daily} historical />
    <p className="admin-fineprint">History through {timestamp(history.until)}. Saved jobs provide a minimum count and use their recorded job dates. Older queue polls, transfers, retries and unsaved calls cannot be recovered. These counts are separate from tracked HTTP requests below. Known cost for the selected period: {usd(costs?.usd)} USD (partial). See API costs above for pricing coverage; spend also includes activity recorded after this history import.</p>
    <div className="admin-table-scroll"><table><thead><tr><th scope="col">Provider</th><th scope="col" className="admin-numeric">Requests</th><th scope="col">Source</th><th scope="col">Coverage</th></tr></thead><tbody>{history.sources.map(source => <tr key={source.provider}><td><strong>{providers.find(provider => provider.id === source.provider)?.name ?? source.provider}</strong></td><td className="admin-numeric">{source.source === 'unavailable' ? '—' : number(history.rows.filter(row => row.provider === source.provider).reduce((n, row) => n + row.requests, 0))}</td><td><span className="admin-badge">{source.source === 'provider' ? 'Provider analytics' : source.source === 'saved-jobs' ? 'Saved jobs · minimum' : 'Unavailable'}</span></td><td>{source.note}</td></tr>)}</tbody></table></div>
  </section>;
}
