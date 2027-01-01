import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import { AchievementCheckerService } from '../src/achievements/achievement-checker.service';
import { AnalyticsService } from '../src/analytics/analytics.service';
import { ClaudeSessionsService } from '../src/claude-sessions/claude-sessions.service';
import { DevicesService } from '../src/devices/devices.service';
import { HealthController } from '../src/health/health.controller';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { WebsocketGateway } from '../src/websocket/websocket.gateway';

interface PairingRow {
  cliDeviceHash: string;
  mobileDeviceHash: string;
  expoPushToken?: string | null;
}

export class RelayFixture {
  readonly rows: PairingRow[] = [];
  readonly pushes: Array<{ tokens: string[]; title: string; body: string; data: unknown }> = [];
  url = '';
  private app: INestApplication;

  async start(): Promise<void> {
    const forPhone = (hash: string) => this.rows.filter((row) => row.mobileDeviceHash === hash);
    const prisma = {
      device: { findUnique: async () => null, updateMany: async () => ({ count: 0 }) },
      cloudPairing: {
        findMany: async () => this.rows.map((row) => ({ ...row })),
        findFirst: async ({ where }: any) => forPhone(where.mobileDeviceHash).find((row) => row.expoPushToken) ?? null,
        upsert: async ({ where, create, update }: any) => {
          const row = this.rows.find((candidate) => candidate.cliDeviceHash === where.cliDeviceHash);
          if (row) Object.assign(row, update);
          else this.rows.push({ ...create });
        },
        deleteMany: async ({ where }: any) => {
          const index = this.rows.findIndex((row) => row.cliDeviceHash === where.cliDeviceHash && row.mobileDeviceHash === where.mobileDeviceHash);
          if (index >= 0) this.rows.splice(index, 1);
          return { count: index >= 0 ? 1 : 0 };
        },
        updateMany: async ({ where, data }: any) => {
          const rows = forPhone(where.mobileDeviceHash);
          rows.forEach((row) => Object.assign(row, data));
          return { count: rows.length };
        },
      },
    };
    const module = await Test.createTestingModule({
      providers: [
        WebsocketGateway,
        { provide: ConfigService, useValue: { get: (key: string) => (key.startsWith('SUPABASE') ? 'http://localhost' : null) } },
        { provide: DevicesService, useValue: { updateStatus: async () => { throw Object.assign(new Error('not registered'), { code: 'P2025' }); } } },
        { provide: ClaudeSessionsService, useValue: { onSessionNamed: () => undefined } },
        { provide: AnalyticsService, useValue: {} },
        { provide: AchievementCheckerService, useValue: {} },
        { provide: PrismaService, useValue: prisma },
        {
          provide: NotificationsService,
          useValue: { sendPush: async (tokens: string[], title: string, body: string, data: unknown) => { this.pushes.push({ tokens, title, body, data }); } },
        },
      ],
      controllers: [HealthController],
    }).setLogger(false as never).compile();
    this.app = module.createNestApplication({ logger: false });
    await this.app.listen(0, '127.0.0.1');
    this.url = `http://127.0.0.1:${(this.app.getHttpServer().address() as AddressInfo).port}`;
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  async stop(): Promise<void> {
    await this.app.close();
  }
}
