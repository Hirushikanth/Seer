import type { ServerResponse } from 'node:http';

// Internal control-flow signal used by the idempotency layer to replay a stored response without
// going through Nest's normal return-value handling (which would overwrite a stored 2xx/4xx
// status with the route's default status). The global exception filter recognizes it and writes
// the prepared response directly; it is never logged and never becomes a SeerError.
export interface PreparedHttpResponse {
  readonly status: number;
  // Already-serialized JSON body, or null for a bodyless response (204/replay of 204).
  readonly body: string | null;
  readonly headers?: Readonly<Record<string, string>>;
}

export class PreparedHttpResponseSignal extends Error {
  readonly prepared: PreparedHttpResponse;

  constructor(prepared: PreparedHttpResponse) {
    super('Prepared HTTP response');
    this.name = 'PreparedHttpResponseSignal';
    this.prepared = prepared;
  }
}

export function sendPreparedResponse(res: ServerResponse, prepared: PreparedHttpResponse): void {
  if (res.writableEnded) return;
  res.statusCode = prepared.status;
  if (prepared.headers !== undefined) {
    for (const [name, value] of Object.entries(prepared.headers)) {
      res.setHeader(name, value);
    }
  }
  if (prepared.body === null) {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(prepared.body);
}
