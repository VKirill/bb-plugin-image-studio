import type { PluginRpcCallArgs, PluginRpcClient, PluginRpcContract, PluginRpcResult } from "@get-bb/plugin-sdk/app";

export type RpcApi<Contract extends PluginRpcContract> = {
  [Method in Extract<keyof Contract, string>]: (
    ...args: PluginRpcCallArgs<Contract[Method]>
  ) => Promise<PluginRpcResult<Contract[Method]>>;
};

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.filter((item) => item !== undefined).map(stripUndefined);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      const cleaned = stripUndefined(v);
      if (cleaned === undefined) continue;
      out[k] = cleaned;
    }
    return out;
  }
  return value;
}

/**
 * `api.method(input)` in place of `rpc.call("method", input)`. A member call names the method the way
 * the server registers its handler (`{ method }`), so GitNexus links each call site to that handler.
 * Strips explicit `undefined` object properties because BB's RPC transport rejects non-JSON values.
 */
export function rpcApi<Contract extends PluginRpcContract>(rpc: PluginRpcClient<Contract>): RpcApi<Contract> {
  const call = rpc.call as (method: string, ...args: unknown[]) => Promise<unknown>;
  return new Proxy({} as RpcApi<Contract>, {
    // Not a thenable and no symbol members, so awaiting or inspecting the object stays harmless.
    get: (_target, method) =>
      typeof method === "string" && method !== "then"
        ? (...args: unknown[]) => call(method, ...args.map(stripUndefined))
        : undefined,
  });
}
