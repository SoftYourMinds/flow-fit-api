import { Test, TestingModule } from '@nestjs/testing';
import { SessionStatus } from '@prisma/client';
import { ReportsService } from './reports.service';
import { PrismaService } from '../../prisma/prisma.service';

type MockSession = {
  type: 'INDIVIDUAL' | 'GROUP';
  status: SessionStatus;
  isPaid: boolean;
  price: number;
  subscriptionId: number | null;
  subscription: { id: number; price: number; totalSessions: number | null } | null;
  participants: Array<{ clientId: number | null }>;
};

const session = (overrides: Partial<MockSession>): MockSession => ({
  type: 'INDIVIDUAL',
  status: SessionStatus.COMPLETED,
  isPaid: false,
  price: 0,
  subscriptionId: null,
  subscription: null,
  participants: [],
  ...overrides,
});

describe('ReportsService', () => {
  let service: ReportsService;
  const prisma = {
    workoutSession: {
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    prisma.workoutSession.groupBy.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [ReportsService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<ReportsService>(ReportsService);
  });

  const summarize = (sessions: MockSession[]) => {
    prisma.workoutSession.findMany.mockResolvedValue(sessions);
    return service.getSummary(1, '2026-11-01', '2026-11-30');
  };

  it('counts a plain session by its own price', async () => {
    const result = await summarize([session({ price: 300 })]);
    expect(result.totalIncome).toBe(300);
    expect(result.incomeBreakdown.individual).toBe(300);
  });

  it('counts each subscription session as its share of the subscription price', async () => {
    const sub = { id: 13, price: 1600, totalSessions: 4 };
    const result = await summarize([
      session({
        subscriptionId: 13,
        subscription: sub,
        isPaid: true,
        status: SessionStatus.UPCOMING,
      }),
      session({ subscriptionId: 13, subscription: sub, isPaid: true }),
    ]);

    expect(result.totalIncome).toBe(800);
  });

  it('does not double count a subscription session that also has its own price', async () => {
    const sub = { id: 13, price: 1600, totalSessions: 4 };
    const result = await summarize([
      session({ subscriptionId: 13, subscription: sub, isPaid: true, price: 300 }),
    ]);

    expect(result.totalIncome).toBe(400);
  });

  it('falls back to the session price when the subscription has no price', async () => {
    const sub = { id: 13, price: 0, totalSessions: 4 };
    const result = await summarize([
      session({ subscriptionId: 13, subscription: sub, isPaid: true, price: 350 }),
    ]);

    expect(result.totalIncome).toBe(350);
  });

  it('splits a subscription without a session limit by its linked sessions', async () => {
    const sub = { id: 7, price: 3000, totalSessions: null };
    prisma.workoutSession.groupBy.mockResolvedValue([{ subscriptionId: 7, _count: { _all: 10 } }]);

    const result = await summarize([
      session({ subscriptionId: 7, subscription: sub, isPaid: true }),
    ]);

    expect(result.totalIncome).toBe(300);
  });

  it('rounds shares to whole hryvnias', async () => {
    const sub = { id: 3, price: 1000, totalSessions: 3 };
    const result = await summarize([
      session({ subscriptionId: 3, subscription: sub, isPaid: true }),
    ]);

    expect(result.totalIncome).toBe(333);
  });
});
