import { createHash, randomBytes, timingSafeEqual } from 'crypto';

export interface Pairing {
  cliDeviceHash: string;
  mobileDeviceHash: string;
  cliRelayToken: string;
  mobileRelayToken: string;
  pairId: string;
}

export function hashDeviceId(rawId: string): string {
  return createHash('sha256').update(rawId).digest('hex').slice(0, 32);
}

function sameToken(expected: string, presented: unknown): boolean {
  if (typeof presented !== 'string') return false;
  const [a, b] = [Buffer.from(expected), Buffer.from(presented)];
  return a.length === b.length && timingSafeEqual(a, b);
}

export class PairingRegistry {
  private byCli = new Map<string, Pairing>();

  load(pairings: Pairing[]): void {
    pairings.forEach((pairing) => this.byCli.set(pairing.cliDeviceHash, pairing));
  }

  create(cliDeviceId: string, mobileDeviceId: string, presentedMobileToken: unknown, pairId: string): Pairing {
    const existing = this.forMobile(mobileDeviceId, presentedMobileToken)[0];
    const pairing: Pairing = {
      cliDeviceHash: hashDeviceId(cliDeviceId),
      mobileDeviceHash: hashDeviceId(mobileDeviceId),
      cliRelayToken: randomBytes(32).toString('hex'),
      mobileRelayToken: existing?.mobileRelayToken ?? randomBytes(32).toString('hex'),
      pairId,
    };
    this.byCli.set(pairing.cliDeviceHash, pairing);
    return pairing;
  }

  has(cliDeviceId: string): boolean {
    return this.byCli.has(hashDeviceId(cliDeviceId));
  }

  forCli(cliDeviceId: string, token: unknown): Pairing | undefined {
    const pairing = this.byCli.get(hashDeviceId(cliDeviceId));
    return pairing && sameToken(pairing.cliRelayToken, token) ? pairing : undefined;
  }

  forMobile(mobileDeviceId: string, token: unknown): Pairing[] {
    const mobileHash = hashDeviceId(mobileDeviceId);
    return [...this.byCli.values()].filter((pairing) =>
      pairing.mobileDeviceHash === mobileHash && sameToken(pairing.mobileRelayToken, token));
  }

  arePaired(deviceIdA: string, deviceIdB: string): boolean {
    const [a, b] = [hashDeviceId(deviceIdA), hashDeviceId(deviceIdB)];
    return this.byCli.get(a)?.mobileDeviceHash === b || this.byCli.get(b)?.mobileDeviceHash === a;
  }

  remove(cliDeviceId: string, mobileDeviceHash: string): boolean {
    const cliHash = hashDeviceId(cliDeviceId);
    return this.byCli.get(cliHash)?.mobileDeviceHash === mobileDeviceHash && this.byCli.delete(cliHash);
  }
}
