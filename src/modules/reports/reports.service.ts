import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma, SessionStatus } from '@prisma/client';

export interface GroupStatistics {
  totalClients: number;
  totalSessions: number;
  missedRate: number;
}

type SubscriptionPricing = { id: number; price: number; totalSessions: number | null };

type ReportSession = {
  type: string;
  status: SessionStatus;
  isPaid: boolean;
  price: number | null;
  subscriptionId: number | null;
  subscription: SubscriptionPricing | null;
  participants: Array<{ clientId: number | null }>;
};

export interface ReportSummaryResponse {
  totalIncome: number;
  incomeBreakdown: {
    individual: number;
    group: number;
  };
  statistics: {
    all: GroupStatistics;
    individual: GroupStatistics;
    group: GroupStatistics;
  };
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Public Methods ─────────────────────────────────────────────

  async getSummary(
    trainerId: number,
    startDate: string,
    endDate: string,
    locationId?: number,
    workoutTypes?: string[],
  ): Promise<ReportSummaryResponse> {
    const whereClause = this.buildWhereClause(
      trainerId,
      startDate,
      endDate,
      locationId,
      workoutTypes,
    );

    const sessions = await this.prisma.workoutSession.findMany({
      where: whereClause,
      include: {
        participants: true,
        subscription: { select: { id: true, price: true, totalSessions: true } },
      },
    });

    const linkedSessionsCount = await this.countSessionsOfOpenEndedSubscriptions(sessions);

    return this.calculateSummaryMetrics(sessions, linkedSessionsCount);
  }

  // ─── Private Helpers ────────────────────────────────────────────

  private buildWhereClause(
    trainerId: number,
    startDate: string,
    endDate: string,
    locationId?: number,
    workoutTypes?: string[],
  ): Prisma.WorkoutSessionWhereInput {
    const start = new Date(startDate);
    const end = new Date(endDate);
    end.setUTCHours(23, 59, 59, 999);

    const whereClause: Prisma.WorkoutSessionWhereInput = {
      trainerId,
      startTime: {
        gte: start,
        lte: end,
      },
    };

    if (locationId) {
      whereClause.locationId = locationId;
    }

    if (workoutTypes && workoutTypes.length > 0) {
      whereClause.workoutTypes = {
        hasSome: workoutTypes,
      };
    }

    return whereClause;
  }

  /**
   * Subscriptions without a session limit are split by how many sessions are linked to them,
   * across all time (not only the report period). Returns subscriptionId -> linked sessions.
   */
  private async countSessionsOfOpenEndedSubscriptions(
    sessions: ReportSession[],
  ): Promise<Map<number, number>> {
    const openEndedIds = [
      ...new Set(
        sessions
          .filter(
            (s) => s.subscription && s.subscription.price > 0 && !s.subscription.totalSessions,
          )
          .map((s) => s.subscription!.id),
      ),
    ];

    if (openEndedIds.length === 0) {
      return new Map();
    }

    const groups = await this.prisma.workoutSession.groupBy({
      by: ['subscriptionId'],
      where: { subscriptionId: { in: openEndedIds } },
      _count: { _all: true },
    });

    return new Map(
      groups
        .filter((g) => g.subscriptionId !== null)
        .map((g) => [g.subscriptionId as number, g._count._all]),
    );
  }

  /**
   * Income of one session. A session paid by a subscription brings its share of the
   * subscription price (subscription sessions are created with price 0, the money sits on
   * the subscription). Without a subscription price, the session's own price is used.
   */
  private getSessionIncome(
    session: ReportSession,
    linkedSessionsCount: Map<number, number>,
  ): number {
    const sub = session.subscription;
    if (sub && sub.price > 0) {
      const sessionsInSubscription =
        sub.totalSessions && sub.totalSessions > 0
          ? sub.totalSessions
          : (linkedSessionsCount.get(sub.id) ?? 1);
      return sub.price / sessionsInSubscription;
    }
    return session.price || 0;
  }

  private calculateSummaryMetrics(
    sessions: ReportSession[],
    linkedSessionsCount: Map<number, number> = new Map(),
  ): ReportSummaryResponse {
    let totalIncome = 0;
    let individualIncome = 0;
    let groupIncome = 0;

    const totalSessionsCount = sessions.length;
    let individualSessionsCount = 0;
    let groupSessionsCount = 0;

    let missedSessionsCount = 0;
    let individualMissedCount = 0;
    let groupMissedCount = 0;

    const clientIds = new Set<number>();
    const individualClientIds = new Set<number>();
    const groupClientIds = new Set<number>();

    for (const session of sessions) {
      const isIndividual = session.type === 'INDIVIDUAL';
      const isGroup = session.type === 'GROUP';

      if (isIndividual) individualSessionsCount++;
      if (isGroup) groupSessionsCount++;

      if (session.status === SessionStatus.MISSED) {
        missedSessionsCount++;
        if (isIndividual) individualMissedCount++;
        if (isGroup) groupMissedCount++;
      }

      for (const p of session.participants) {
        if (p.clientId) {
          clientIds.add(p.clientId);
          if (isIndividual) individualClientIds.add(p.clientId);
          if (isGroup) groupClientIds.add(p.clientId);
        }
      }

      const isCountedIncome = session.status === SessionStatus.COMPLETED || session.isPaid;
      if (isCountedIncome) {
        const sessionIncome = this.getSessionIncome(session, linkedSessionsCount);
        totalIncome += sessionIncome;

        if (isIndividual) {
          individualIncome += sessionIncome;
        } else if (isGroup) {
          groupIncome += sessionIncome;
        }
      }
    }

    // Subscription shares can be fractional (1000 / 3): round only the totals.
    return {
      totalIncome: Math.round(totalIncome),
      incomeBreakdown: {
        individual: Math.round(individualIncome),
        group: Math.round(groupIncome),
      },
      statistics: {
        all: {
          totalClients: clientIds.size,
          totalSessions: totalSessionsCount,
          missedRate: this.calculateMissedRate(missedSessionsCount, totalSessionsCount),
        },
        individual: {
          totalClients: individualClientIds.size,
          totalSessions: individualSessionsCount,
          missedRate: this.calculateMissedRate(individualMissedCount, individualSessionsCount),
        },
        group: {
          totalClients: groupClientIds.size,
          totalSessions: groupSessionsCount,
          missedRate: this.calculateMissedRate(groupMissedCount, groupSessionsCount),
        },
      },
    };
  }

  private calculateMissedRate(missed: number, total: number): number {
    return total > 0 ? Math.round((missed / total) * 100) : 0;
  }
}
