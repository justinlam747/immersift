import { z } from 'zod';
import { directorResponseSchema } from '../src/core/director';

// Keep the model's structural contract compact. The complete Zod schema and
// project validator still enforce every bound before execution.
const applicationOnly = new Set(['$schema', 'additionalProperties', 'minItems', 'maxItems', 'minimum', 'maximum', 'pattern', 'minLength', 'maxLength']);
const numericBounds = new Set(['minItems', 'maxItems', 'minimum', 'maximum']);
export function compactDirectorSchema(value: unknown, options: { preserveBounds?: boolean } = {}): unknown {
  if (Array.isArray(value)) return value.map(item => compactDirectorSchema(item, options));
  if (!value || typeof value !== 'object') return value;
  let schema = value as Record<string, unknown>;
  // Gemini decodes properties in schema order. Keep the union discriminator
  // ahead of payload fields, including schemas composed with Zod.extend().
  if (schema.properties && typeof schema.properties === 'object' && 'kind' in schema.properties) {
    const { kind, ...fields } = schema.properties as Record<string, unknown>;
    schema = { ...schema, properties: { kind, ...fields } };
  }
  // Gemini rejects these nested prefixItems tuples. All Director vectors are
  // numeric; positional bounds (including floor Y=0) remain enforced by Zod.
  if (schema.type === 'array' && Array.isArray(schema.prefixItems) && schema.prefixItems.length && schema.prefixItems.every(item => item?.type === 'number')) {
    const first = schema.prefixItems[0], uniform = schema.prefixItems.every(item => JSON.stringify(item) === JSON.stringify(first));
    return { type: 'array', items: options.preserveBounds && uniform ? compactDirectorSchema(first, options) : { type: 'number' }, minItems: schema.prefixItems.length, maxItems: schema.prefixItems.length };
  }
  return Object.fromEntries(Object.entries(schema).filter(([key]) => !applicationOnly.has(key) || (options.preserveBounds && numericBounds.has(key))).map(([key, item]) => key === 'const' ? ['enum', [item]] : [key, compactDirectorSchema(item, options)]));
}
export const directorProviderSchema = compactDirectorSchema(z.toJSONSchema(directorResponseSchema)) as Record<string, unknown>;

export function parseDirectorResponse(text: string) {
  const value = JSON.parse(text);
  // A bare six-digit color has exactly the same meaning as its CSS spelling.
  // Normalize only this representation; all commands and numbers remain strict.
  for (const action of Array.isArray(value?.actions) ? value.actions : []) {
    const geometry = action?.kind === 'create_object' ? action.spec?.geometry : action?.kind === 'update_object' ? action.geometry : undefined;
    for (const part of Array.isArray(geometry?.parts) ? geometry.parts : []) if (typeof part?.color === 'string' && /^[0-9a-fA-F]{6}$/.test(part.color)) part.color = `#${part.color}`;
  }
  return directorResponseSchema.parse(value);
}
