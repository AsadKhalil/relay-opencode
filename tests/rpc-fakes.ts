/** What the real host does with a handler: it supplies the typed-error factory, and the client sees a returned error as a rejected call (a thrown one only as "RPC call failed"). */
export class HostError extends Error { constructor(readonly type: string, message: string, readonly data: unknown) { super(message); } }
export function asClient(handlers: unknown): any {
  const call = { signal: new AbortController().signal, error: (type: string, message: string, data: unknown) => new HostError(type, message, data) };
  return Object.fromEntries(Object.entries(handlers as Record<string, (input: unknown, call: unknown) => Promise<unknown>>).map(([name, handler]) => [name, async (input: unknown) => {
    const result = await handler(input, call); if (result instanceof HostError) throw result; return result;
  }]));
}

/** The real host refuses an output that does not fit the method's declared schema. This checks the shape keywords the contract uses and lists what does not fit. */
export function fits(schema: any, value: unknown, path = 'output'): string[] {
  if (schema.anyOf) return schema.anyOf.some((option: unknown) => fits(option, value, path).length === 0) ? [] : [`${path}: fits no option`];
  if (schema.enum && !schema.enum.includes(value)) return [`${path}: not one of ${schema.enum.join(', ')}`];
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : schema.type === 'integer' && Number.isInteger(value) ? 'integer' : typeof value;
  if (schema.type && type !== schema.type) return [`${path}: ${type}, not ${schema.type}`];
  if (type === 'array') return (value as unknown[]).flatMap((item, index) => fits(schema.items ?? {}, item, `${path}[${index}]`));
  if (type !== 'object') return [];
  const properties = schema.properties ?? {}, object = value as Record<string, unknown>;
  return [
    ...(schema.required ?? []).filter((key: string) => !(key in object)).map((key: string) => `${path}.${key}: missing`),
    ...Object.keys(object).filter(key => schema.additionalProperties === false && !(key in properties)).map(key => `${path}.${key}: not declared`),
    ...Object.entries(object).flatMap(([key, item]) => properties[key] ? fits(properties[key], item, `${path}.${key}`) : []),
  ];
}
