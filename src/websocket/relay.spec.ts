import { Logger } from '@nestjs/common';
import { io, Socket } from 'socket.io-client';
import { RelayFixture } from '../../test/relay-fixture';

jest.setTimeout(20_000);

interface Peer {
  socket: Socket;
  id: string;
  token?: string;
}

describe('cloud relay', () => {
  const relay = new RelayFixture();
  const sockets: Socket[] = [];
  let sequence = 0;

  const connect = async (auth: Record<string, unknown>, address = '198.51.100.1'): Promise<Socket> => {
    const socket = io(relay.url, { auth, extraHeaders: { 'x-forwarded-for': address }, transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(socket);
    await next(socket, 'connect');
    return socket;
  };
  const next = (socket: Socket, event: string, timeout = 5_000) =>
    new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No ${event}`)), timeout);
      socket.once(event, (data) => { clearTimeout(timer); resolve(data); });
    });
  const silent = (socket: Socket, event: string) => next(socket, event, 300).then(() => false, () => true);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  const connectCli = async (id = `cli-${++sequence}`, token?: string): Promise<Peer> =>
    ({ id, token, socket: await connect({ clientType: 'cli', deviceId: id, relayToken: token }) });
  const connectPhone = async (id = `phone-${++sequence}`, token?: string): Promise<Peer> =>
    ({ id, token, socket: await connect({ clientType: 'mobile', mobileDeviceId: id, relayToken: token }) });

  const pair = async (cli: Peer, phone: Peer): Promise<void> => {
    const code = `CODE${++sequence}XY`;
    cli.socket.emit('register_pairing_code', { code, deviceId: cli.id, deviceName: cli.id, platform: 'linux' });
    await settle();
    cli.socket.once('pair_device', (data) => {
      cli.token = data.cliRelayToken;
      cli.socket.emit('pair_device_ack', { deviceId: cli.id });
    });
    const acknowledged = next(phone.socket, 'pair_device_ack');
    const connected = next(cli.socket, 'mobile_connected');
    phone.socket.emit('pair_device', { pairingCode: code, mobileDeviceId: phone.id });
    phone.token = (await acknowledged).mobileRelayToken;
    expect((await connected).deviceId).toBe(phone.id);
  };
  const message = (from: Peer, to: Peer, text: string) => ({
    senderDeviceId: from.id, recipientDeviceId: to.id, sessionId: 's', payload: { ciphertext: text, nonce: 'n' }, messageCounter: 1, timestamp: '',
  });
  const expectDelivery = async (from: Peer, to: Peer) => {
    const received = next(to.socket, 'encrypted_message');
    from.socket.emit('encrypted_message', message(from, to, `${from.id}>${to.id}`));
    expect((await received).payload.ciphertext).toBe(`${from.id}>${to.id}`);
  };

  beforeAll(() => relay.start());
  afterEach(() => { sockets.splice(0).forEach((socket) => socket.disconnect()); });
  afterAll(() => relay.stop());

  it('accepts status updates from machines without an account and logs no errors', async () => {
    const errors = jest.spyOn(Logger.prototype, 'error');
    const cli = await connectCli();
    expect(await cli.socket.timeout(2_000).emitWithAck('device_heartbeat', { status: 'online' })).toEqual({ success: true });
    expect(await cli.socket.timeout(2_000).emitWithAck('device_syncing', { syncing: true })).toEqual({ success: true });
    await settle();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it.each(['session-scoped', 'machine-scoped', undefined])('turns away %s connections without a verified login', async (clientType) => {
    const cli = await connectCli();
    const phone = await connectPhone();
    await pair(cli, phone);
    const intruder = await connect({ clientType, sessionId: 's', userId: 'victim', deviceId: cli.id });
    if (intruder.connected) await next(intruder, 'disconnect');
    await expectDelivery(phone, cli);
  });

  it('passes pairing proofs on and ignores senders posing as a paired device', async () => {
    const [cli, phone, stranger] = [await connectCli(), await connectPhone(), await connectPhone()];
    await pair(cli, phone);
    const init = { senderDeviceId: cli.id, recipientDeviceId: phone.id, ephemeralPublicKey: 'e', pairingProof: 'proof' };
    const received = next(phone.socket, 'encrypted_key_exchange_init');
    cli.socket.emit('encrypted_key_exchange_init', init);
    expect((await received).pairingProof).toBe('proof');
    const quiet = Promise.all([silent(phone.socket, 'encrypted_key_exchange_init'), silent(phone.socket, 'encrypted_message')]);
    stranger.socket.emit('encrypted_key_exchange_init', init);
    stranger.socket.emit('encrypted_message', message(cli, phone, 'forged'));
    expect(await quiet).toEqual([true, true]);
  });

  it('limits wrong pairing codes per address', async () => {
    const guess = async (address: string) => {
      const socket = await connect({ clientType: 'mobile', mobileDeviceId: `guesser-${address}` }, address);
      const rejected = next(socket, 'pair_device_reject');
      socket.emit('pair_device', { pairingCode: 'WRONGONE' });
      return (await rejected).reason;
    };
    for (let attempt = 0; attempt < 10; attempt++) expect(await guess('203.0.113.7')).toBe('Invalid pairing code');
    expect(await guess('203.0.113.7')).toContain('Too many wrong codes');
    expect(await guess('10.9.9.9, 203.0.113.7')).toContain('Too many wrong codes');
    expect(await guess('203.0.113.8')).toBe('Invalid pairing code');
  });

  it('limits unpaired connections per address without touching paired ones', async () => {
    const address = '203.0.113.9';
    const waiting = await Promise.all(Array.from({ length: 50 }, (_, index) => connect({ clientType: 'mobile', mobileDeviceId: `waiting-${index}` }, address)));
    const extra = await connect({ clientType: 'cli', deviceId: 'one-too-many' }, address);
    if (extra.connected) await next(extra, 'disconnect');
    waiting[0].disconnect();
    await settle();
    const allowed = await connect({ clientType: 'cli', deviceId: 'next-in-line' }, address);
    await settle();
    expect(allowed.connected).toBe(true);
  });

  it('answers health checks on the test relay', async () => {
    expect((await fetch(`${relay.url}/health`)).status).toBe(200);
  });

  it('keeps a working pairing when a code is entered after its CLI has gone', async () => {
    const [cli, phone] = [await connectCli(), await connectPhone()];
    await pair(cli, phone);
    const second = await connectCli(cli.id, cli.token);
    second.socket.emit('register_pairing_code', { code: 'ABANDON1', deviceId: cli.id, deviceName: 'x', platform: 'linux' });
    await settle();
    second.socket.disconnect();
    await settle();
    const rejected = next(phone.socket, 'pair_device_reject');
    phone.socket.emit('pair_device', { pairingCode: 'ABANDON1', mobileDeviceId: phone.id });
    await rejected;
    const back = await connectCli(cli.id, cli.token);
    await settle();
    await expectDelivery(phone, back);
  });

  it('ignores session updates from a connection that only claims to be a computer', async () => {
    const [cli, phone] = [await connectCli(), await connectPhone()];
    await pair(cli, phone);
    for (const impostor of [await connectPhone(), await connectCli(cli.id, 'wrong')]) {
      const quiet = silent(phone.socket, 'claude_session_update');
      const update = { sessionKey: 's', deviceId: cli.id, directory: '/x', state: 'active' };
      impostor.socket.emit('claude_session_update', update);
      impostor.socket.emit('claude_session_batch_update', { sessions: [update] });
      expect(await quiet).toBe(true);
    }
  });

  it('tells a computer that its pairing is gone', async () => {
    const [cli, phone] = [await connectCli(), await connectPhone()];
    await pair(cli, phone);
    phone.socket.emit('unpair_device', { deviceId: cli.id });
    await settle();
    const socket = io(relay.url, { auth: { clientType: 'cli', deviceId: cli.id, relayToken: cli.token }, transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(socket);
    await next(socket, 'not_paired');
  });

  it('serves several machines on one phone', async () => {
    const [laptop, desktop] = [await connectCli(), await connectCli()];
    let phone = await connectPhone();
    await pair(laptop, phone);
    phone.socket.disconnect();
    phone = await connectPhone(phone.id, phone.token);
    await pair(desktop, phone);

    for (const machine of [laptop, desktop]) {
      await expectDelivery(machine, phone);
      await expectDelivery(phone, machine);
    }

    phone.socket.disconnect();
    const back = Promise.all([laptop, desktop].map((machine) => next(machine.socket, 'mobile_connected')));
    phone = await connectPhone(phone.id, phone.token);
    await back;
    await expectDelivery(laptop, phone);
    await expectDelivery(desktop, phone);
  });

  it('tells each side when the other comes and goes', async () => {
    const cli = await connectCli();
    let phone = await connectPhone();
    await pair(cli, phone);

    const left = next(cli.socket, 'mobile_disconnected');
    phone.socket.disconnect();
    expect((await left).deviceId).toBe(phone.id);

    phone = await connectPhone(phone.id, phone.token);
    await settle();
    const gone = next(phone.socket, 'device_status');
    cli.socket.disconnect();
    expect(await gone).toMatchObject({ deviceId: cli.id, status: 'OFFLINE' });
  });

  it('remembers a machine that was paired again after a restart', async () => {
    const cli = await connectCli();
    const phone = await connectPhone();
    await pair(cli, phone);
    await pair(cli, phone);
    await relay.restart();
    const returned = await connectCli(cli.id, cli.token);
    const connected = next(returned.socket, 'mobile_connected');
    await connectPhone(phone.id, phone.token);
    expect((await connected).deviceId).toBe(phone.id);
  });

  it('ignores an impostor that knows the device IDs', async () => {
    const cli = await connectCli();
    const phone = await connectPhone();
    await pair(cli, phone);

    const fakePhone = await connectPhone(phone.id, 'wrong-token');
    const fakeCli = await connectCli(cli.id);
    await settle();
    await expectDelivery(cli, phone);
    await expectDelivery(phone, cli);

    const stranger = await connectPhone();
    const fromStranger = silent(cli.socket, 'encrypted_message');
    stranger.socket.emit('encrypted_message', message(stranger, cli, 'hello'));
    expect(await fromStranger).toBe(true);

    const toFakePhone = silent(fakePhone.socket, 'encrypted_message');
    const toFakeCli = silent(fakeCli.socket, 'encrypted_message');
    cli.socket.emit('encrypted_message', message(cli, phone, 'private'));
    phone.socket.emit('encrypted_message', message(phone, cli, 'private'));
    expect([await toFakePhone, await toFakeCli]).toEqual([true, true]);

    fakeCli.socket.disconnect();
    fakePhone.socket.disconnect();
    await settle();
    await expectDelivery(phone, cli);
    await expectDelivery(cli, phone);
  });

  it('does not hand an existing phone token to someone pairing under its ID', async () => {
    const cli = await connectCli();
    const phone = await connectPhone();
    await pair(cli, phone);
    const attackerCli = await connectCli();
    const attacker = await connectPhone(phone.id);
    await pair(attackerCli, attacker);
    expect(attacker.token).not.toBe(phone.token);
  });

  it('unpairs one machine and keeps the other, even after a restart', async () => {
    const [kept, removed] = [await connectCli(), await connectCli()];
    let phone = await connectPhone();
    await pair(kept, phone);
    phone.socket.disconnect();
    phone = await connectPhone(phone.id, phone.token);
    await pair(removed, phone);

    const stranger = await connectPhone();
    stranger.socket.emit('unpair_device', { deviceId: kept.id, mobileDeviceId: phone.id });
    const told = next(removed.socket, 'mobile_disconnected');
    phone.socket.emit('unpair_device', { deviceId: removed.id, mobileDeviceId: phone.id });
    expect((await told).reason).toBe('unpaired');
    await expectDelivery(kept, phone);
    const received = silent(phone.socket, 'encrypted_message');
    removed.socket.emit('encrypted_message', message(removed, phone, 'after'));
    expect(await received).toBe(true);

    await relay.restart();
    const back = await connectCli(kept.id, kept.token);
    const gone = await connectCli(removed.id, removed.token);
    const connected = next(back.socket, 'mobile_connected');
    const forgotten = silent(gone.socket, 'mobile_connected');
    await connectPhone(phone.id, phone.token);
    await connected;
    expect(await forgotten).toBe(true);
  });

  it('pushes a contentless alert at once, then one more for the rest of a burst', async () => {
    const cli = await connectCli();
    const phone = await connectPhone();
    await pair(cli, phone);
    phone.socket.emit('register_push_token', { token: 'ExponentPushToken[test]', platform: 'ios' });
    await settle();
    phone.socket.disconnect();

    relay.pushes.length = 0;
    cli.socket.emit('attention', { secret: 'do not forward' });
    cli.socket.emit('attention');
    cli.socket.emit('attention');
    (await connectCli(cli.id)).socket.emit('attention');
    await settle();
    expect(relay.pushes).toEqual([{
      tokens: ['ExponentPushToken[test]'], title: 'Claude needs you', body: 'Open ForkOff to respond.', data: { type: 'attention' },
    }]);
    await new Promise((resolve) => setTimeout(resolve, 3_200));
    expect(relay.pushes).toHaveLength(2);
  });
});
