/** Standard paid-tier list prices, checked 2026-10-19. Estimates exclude taxes,
 * grounding, storage, free allowances and negotiated discounts. */
export const PRICING_CHECKED_AT = '2026-10-19';
export const STABLE_FAST_3D_USD = .10; // https://docs.stability.ai/pricing (10 credits)
export const GEMINI_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing';
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
type Detail = { modality: string; tokenCount: number };
function details(value: unknown, expected: number): Detail[] | undefined {
  if (expected === 0) return [];
  if (!Array.isArray(value)) return;
  const rows: Detail[] = [];
  for (const row of value) {
    if (!row || typeof row.modality !== 'string' || count(row.tokenCount) === undefined) return;
    rows.push({ modality: row.modality.toUpperCase(), tokenCount: row.tokenCount });
  }
  return rows.reduce((n, row) => n + row.tokenCount, 0) === expected ? rows : undefined;
}
function priced(rows: Detail[], rates: Record<string, number>) {
  let usd = 0;
  for (const row of rows) { if (rates[row.modality] === undefined) return; usd += row.tokenCount * rates[row.modality] / 1_000_000; }
  return usd;
}

export function geminiCost(model: string, value: unknown, live = false, at = new Date()): number | undefined {
  if (!value || typeof value !== 'object') return;
  const m = value as Record<string, unknown>;
  const input = count(m.promptTokenCount), output = count(m[live ? 'responseTokenCount' : 'candidatesTokenCount']);
  const thoughts = count(m.thoughtsTokenCount) ?? 0, cached = count(m.cachedContentTokenCount) ?? 0;
  if (input === undefined || output === undefined || cached > input) return;
  if (model === 'gemini-3.6-flash' && !live) {
    const multiplier = at.getTime() >= Date.parse('2027-01-01T00:00:00Z') ? 2 : 1;
    return ((input - cached) * .75 + cached * .075 + (output + thoughts) * 3.75) * multiplier / 1_000_000;
  }
  if (model === 'gemini-2.5-flash' && !live) {
    const inputs = details(m.promptTokensDetails, input) ?? (m.promptTokensDetails === undefined ? [{ modality: 'TEXT', tokenCount: input }] : undefined);
    if (!inputs) return;
    const audio = inputs.filter(row => row.modality === 'AUDIO').reduce((n, row) => n + row.tokenCount, 0);
    // Cached audio and text have different rates; do not guess the cache split.
    if (audio && cached) return;
    const inputUsd = priced(inputs, { TEXT: .30, IMAGE: .30, VIDEO: .30, AUDIO: 1 });
    if (inputUsd === undefined) return;
    return inputUsd - cached * .27 / 1_000_000 + (output + thoughts) * 2.50 / 1_000_000;
  }
  if (cached) return; // No cache allocation for mixed image/live modalities.
  if (model === 'gemini-3.1-flash-image' && !live) {
    const outputs = details(m.candidatesTokensDetails, output);
    if (!outputs) return;
    const outputUsd = priced(outputs, { TEXT: 3, IMAGE: 60 });
    return outputUsd === undefined ? undefined : input * .50 / 1_000_000 + outputUsd + thoughts * 3 / 1_000_000;
  }
  if (['gemini-3.8-live', 'gemini-3.8-live-extended-thinking', 'gemini-3.1-flash-live-preview'].includes(model) && live) {
    const inputs = details(m.promptTokensDetails, input), outputs = details(m.responseTokensDetails, output);
    if (!inputs || !outputs) return;
    const inputUsd = priced(inputs, { TEXT: .75, AUDIO: 3, IMAGE: 1, VIDEO: 1 }), outputUsd = priced(outputs, { TEXT: 4.50, AUDIO: 12 });
    return inputUsd === undefined || outputUsd === undefined ? undefined : inputUsd + outputUsd + thoughts * 4.50 / 1_000_000;
  }
}
