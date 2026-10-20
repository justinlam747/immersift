import type { UsageCosts, UsageModel } from '../../core/admin';
import { number, usd } from './adminApi';

export default function AdminModelCost({ costs, model }: { costs?: UsageCosts; model: UsageModel }) {
  if (model.operation === 'status') return <>In generation cost<small className="admin-table-subtitle">No extra inference estimate</small></>;
  if (model.operation === 'transfer' || model.operation === 'read') return <>Unallocated<small className="admin-table-subtitle">Storage / plan dependent</small></>;
  const rows = costs?.rows.filter(row => row.provider === model.provider && row.model === model.model) ?? [];
  const total = rows.length ? rows.reduce((n, row) => n + row.usd, 0) : null;
  const count = rows.reduce((n, row) => n + row.requests, 0);
  return <>{usd(total)}<small className="admin-table-subtitle">{rows.length ? `${number(count)} priced ${model.provider === 'gemini' ? 'token reports' : 'generations'} · ${rows.some(row => row.basis === 'estimated') ? 'estimated / partial' : 'billed'}` : 'No priced activity'}</small></>;
}
