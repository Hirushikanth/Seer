import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { getResponseRequestId, type RequestWithContext } from '../common/index.js';
import type { DeviceContext, RequestMeta, SessionContext } from './auth.types.js';

export interface SessionHttpRequest extends RequestWithContext {
  auth?: SessionContext;
  deviceAuth?: DeviceContext;
  headers: IncomingHttpHeaders;
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf('=');
    if (separator <= 0) continue;
    if (trimmed.slice(0, separator) === name) {
      return trimmed.slice(separator + 1);
    }
  }
  return undefined;
}

export function getClientAddress(req: SessionHttpRequest): string {
  const raw = req.socket?.remoteAddress ?? '';
  if (raw.startsWith('::ffff:')) return raw.slice(7);
  return raw === '' ? 'unknown' : raw;
}

export function requestMeta(req: SessionHttpRequest, res: ServerResponse): RequestMeta {
  return {
    requestId: req.requestId ?? getResponseRequestId(res),
    address: getClientAddress(req),
  };
}

export function requireAuthContext(req: SessionHttpRequest): SessionContext {
  if (req.auth === undefined) {
    throw new Error('SessionGuard did not attach an authentication context');
  }
  return req.auth;
}

export function requireDeviceContext(req: SessionHttpRequest): DeviceContext {
  if (req.deviceAuth === undefined) {
    throw new Error('DeviceAuthGuard did not attach a device context');
  }
  return req.deviceAuth;
}
