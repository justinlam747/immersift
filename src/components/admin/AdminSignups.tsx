import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, Users } from 'lucide-react';
import type { SignupPage } from '../../core/admin';
import { adminRequest, AdminRequestError, number, timestamp } from './adminApi';

export default function AdminSignups({ token, refresh, onUnauthorized }: { token: string; refresh: number; onUnauthorized: () => void }) {
  const [input, setInput] = useState(''), [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const [result, setResult] = useState<SignupPage | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setResult(null);
    void adminRequest<SignupPage>(`/api/admin/signups?${new URLSearchParams({ page: String(page), search })}`, token, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof AdminRequestError && cause.status === 401) onUnauthorized();
        else setError(cause instanceof Error ? cause.message : 'Could not load signups.');
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, refresh, search, page, onUnauthorized]);

  return <section className="admin-panel admin-signups" id="signups" aria-labelledby="signup-heading" aria-busy={loading}>
    <div className="admin-section-heading"><div><span className="admin-eyebrow">AUDIENCE</span><h2 id="signup-heading">People signed up {result && <span className="admin-count">{number(result.total)}</span>}</h2><p>Demo requests from the live waitlist. All registration dates.</p></div>
      <form className="admin-search" role="search" onSubmit={event => { event.preventDefault(); setPage(1); setSearch(input.trim()); }}><Search size={16} aria-hidden="true" /><input type="search" maxLength={254} aria-label="Search signup emails" placeholder="Search emails…" value={input} onChange={event => setInput(event.target.value)} /><button type="submit">Search</button></form>
    </div>
    {error ? <div className="admin-empty" role="alert"><Users size={25} /><h3>Signups unavailable</h3><p>{error}</p></div>
      : loading ? <p className="admin-empty" role="status">Loading signups…</p>
      : !result?.data.length ? <div className="admin-empty"><Users size={26} /><h3>{search ? 'No matching emails' : 'No signups yet'}</h3><p>{search ? 'Try another email address or clear your search.' : 'New demo requests will appear here.'}</p>{search && <button className="admin-button" onClick={() => { setInput(''); setSearch(''); setPage(1); }}>Clear search</button>}{page > 1 && <button className="admin-button" onClick={() => setPage(page - 1)}>Previous page</button>}</div>
      : <><div className="admin-table-scroll"><table><thead><tr><th scope="col">Email address</th><th scope="col">Name</th><th scope="col">Signed up</th><th scope="col">Email verification</th><th scope="col">Consent version</th></tr></thead><tbody>{result.data.map(person => <tr key={person.id}><td className="admin-email">{person.user_email}</td><td>{person.display_name || '—'}</td><td><time dateTime={person.user_registered} title={new Date(person.user_registered).toLocaleString()}>{timestamp(person.user_registered)}</time></td><td><span className={`admin-badge ${person.verified_at ? 'is-active' : ''}`}>{person.verified_at ? 'Verified' : 'Unverified'}</span></td><td className="admin-consent">{person.consent_version}</td></tr>)}</tbody></table></div>
        <div className="admin-pagination"><span>{number((page - 1) * result.pageSize + 1)}–{number((page - 1) * result.pageSize + result.data.length)} of {number(result.total)}{search ? ' matching signups' : ' signups'}</span><div><button className="admin-button admin-square" aria-label="Previous signup page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><span>Page {page}</span><button className="admin-button admin-square" aria-label="Next signup page" disabled={page * result.pageSize >= result.total} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div></div></>}
  </section>;
}
