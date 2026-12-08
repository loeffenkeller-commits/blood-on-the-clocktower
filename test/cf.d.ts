// Minimal Cloudflare Workers types so the source can be type-checked without installing packages.
declare module "cloudflare:workers" {
  export abstract class DurableObject<E = unknown> { ctx: DurableObjectState; env: E; constructor(ctx: DurableObjectState, env: E); }
}
interface DurableObjectStorage { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void>; deleteAll(): Promise<void>; setAlarm(t: number): Promise<void>; deleteAlarm(): Promise<void>; }
interface DurableObjectState { storage: DurableObjectStorage; blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T>; acceptWebSocket(ws: WebSocket): void; getWebSockets(): WebSocket[]; }
interface WebSocket { serializeAttachment(x: unknown): void; deserializeAttachment(): unknown; }
declare class WebSocketPair { 0: WebSocket; 1: WebSocket }
interface Fetcher { fetch(r: Request): Promise<Response> }
interface DurableObjectNamespace<T = unknown> { get(id: unknown): { fetch(r: Request): Promise<Response> }; idFromName(n: string): unknown }
interface ExportedHandler<E> { fetch?(r: Request, env: E): Promise<Response> }
interface ResponseInit { webSocket?: WebSocket }
