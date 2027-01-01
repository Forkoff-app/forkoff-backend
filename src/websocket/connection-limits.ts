import proxyAddr = require('proxy-addr');
import { Socket } from 'socket.io';

const MAX_WRONG_CODES = 10;
const WRONG_CODE_WINDOW_MS = 10 * 60 * 1000;
const MAX_UNPAIRED = 50;
const UNPAIRED_TIMEOUT_MS = 15 * 60 * 1000;

export const TRUSTED_PROXIES = ['loopback', 'linklocal', 'uniquelocal'];
const isProxy = proxyAddr.compile(TRUSTED_PROXIES);

export class ConnectionLimits {
  private wrongCodes = new Map<string, { count: number; resetAt: number }>();
  private unpaired = new Map<string, Map<string, NodeJS.Timeout>>();

  holdUnpaired(client: Socket): boolean {
    const address = this.addressOf(client);
    const waiting = this.unpaired.get(address) ?? new Map<string, NodeJS.Timeout>();
    if (waiting.size >= MAX_UNPAIRED) return false;
    waiting.set(client.id, setTimeout(() => client.disconnect(true), UNPAIRED_TIMEOUT_MS).unref());
    this.unpaired.set(address, waiting);
    return true;
  }

  release(client: Socket): void {
    const address = this.addressOf(client);
    const waiting = this.unpaired.get(address);
    if (!waiting?.has(client.id)) return;
    clearTimeout(waiting.get(client.id));
    waiting.delete(client.id);
    if (!waiting.size) this.unpaired.delete(address);
  }

  mayGuess(client: Socket): boolean {
    const now = Date.now();
    this.wrongCodes.forEach(({ resetAt }, address) => { if (resetAt <= now) this.wrongCodes.delete(address); });
    return (this.wrongCodes.get(this.addressOf(client))?.count ?? 0) < MAX_WRONG_CODES;
  }

  noteWrongCode(client: Socket): void {
    const address = this.addressOf(client);
    const entry = this.wrongCodes.get(address) ?? { count: 0, resetAt: Date.now() + WRONG_CODE_WINDOW_MS };
    entry.count++;
    this.wrongCodes.set(address, entry);
  }

  private addressOf(client: Socket): string {
    return ((client.data ??= {}).address ??= client.request?.socket ? proxyAddr(client.request, isProxy) : client.id);
  }
}
