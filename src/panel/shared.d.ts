// Names that the files shared with the server use and the app's types lack. The panel runs none of them: tests/panel-package.test.ts looks for them in the bundle.
declare function structuredClone<T>(value: T): T;
declare function fetch(url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: string }): Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;
declare module '@opencode/plugin' {
  namespace Plugin {
    type Model = { providerID: string; id: string; name: string; enabled: boolean; status: string; variants: { id: string }[]; capabilities: { input: string[]; output: string[]; tools: boolean }; limit: { context: number; output: number }; cost: unknown; settings?: { cache?: { ttl?: unknown } } };
    type Context = { location: { directory: string }; model: { list(input: object): Promise<{ data: Model[] }> } };
  }
}
