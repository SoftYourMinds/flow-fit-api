import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma, SessionParticipant, SessionType, WorkoutSession } from '@prisma/client';

import { CreateSessionDto } from './dto/create-session.dto';
import { UpdateSessionDto } from './dto/update-session.dto';
import { SessionQueryDto } from './dto/session-query.dto';
import { AddParticipantDto } from './dto/add-participant.dto';
import { CreateRecurringSessionsDto } from './dto/create-recurring-sessions.dto';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramService } from '../modules/telegram/telegram.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import {
  buildUtcSessionTimes,
  generateRecurringCalendarDates,
} from '../shared/utils/date-time.util';

type SessionWithDetails = Prisma.WorkoutSessionGetPayload<{
  include: {
    location: true;
    participants: { include: { client: true } };
  };
}>;

interface NormalizedParticipantInput {
  clientId?: number;
  customName?: string;
}

@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly telegramService: TelegramService,
    private readonly subscriptionsService: SubscriptionsService,
  ) {}

  // ─── Public Methods ─────────────────────────────────────────────

  async create(trainerId: number, dto: CreateSessionDto): Promise<WorkoutSession> {
    const startTime = new Date(dto.startTime);
    const endTime = new Date(dto.endTime);
    const sessionType = dto.type ?? SessionType.INDIVIDUAL;
    const anonymousCount = dto.anonymousParticipantsCount ?? 0;
    const participants = this.normalizeParticipants(dto.participants);

    this.validateParticipantsConstraint(sessionType, participants.length, anonymousCount);

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await this.validateTimeSlot(trainerId, startTime, endTime, undefined, tx);

          return tx.workoutSession.create({
            data: {
              trainerId,
              locationId: dto.locationId,
              type: sessionType,
              startTime,
              endTime,
              price: dto.price,
              status: dto.status,
              isPaid: dto.status === 'COMPLETED' ? true : dto.isPaid || false,
              workoutTypes: dto.workoutTypes || [],
              anonymousParticipantsCount: anonymousCount,
              enableNotification: dto.enableNotification ?? false,
              reminderMode: this.normalizeReminderMode(dto.reminderMode) ?? 'auto',
              isCritical: dto.isCritical ?? false,
              ...(participants.length > 0 ? { participants: { create: participants } } : {}),
            },
            include: {
              location: true,
              participants: { include: { client: true } },
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error: unknown) {
      if (this.isSerializationConflict(error)) {
        throw new ConflictException('На цей час вже створено інше тренування');
      }
      throw error;
    }
  }

  async findAll(trainerId: number, query: SessionQueryDto): Promise<WorkoutSession[]> {
    const where = this.buildFindAllWhereClause(trainerId, query);

    return this.prisma.workoutSession.findMany({
      where,
      include: {
        location: true,
        participants: { include: { client: true } },
      },
      orderBy: { startTime: 'asc' },
    });
  }

  async findOne(trainerId: number, id: number): Promise<SessionWithDetails> {
    const session = await this.prisma.workoutSession.findUnique({
      where: { id },
      include: {
        location: true,
        participants: { include: { client: true } },
      },
    });

    if (!session || session.trainerId !== trainerId) {
      throw new NotFoundException('Workout session not found');
    }

    return session;
  }

  async update(trainerId: number, id: number, dto: UpdateSessionDto): Promise<WorkoutSession> {
    const existing = await this.findOne(trainerId, id); // Verify ownership

    const startTime = dto.startTime ? new Date(dto.startTime) : existing.startTime;
    const endTime = dto.endTime ? new Date(dto.endTime) : existing.endTime;

    if (dto.startTime || dto.endTime) {
      await this.validateTimeSlot(trainerId, startTime, endTime, id);
    }

    const hasParticipantsUpdate = dto.participants !== undefined;
    const nextParticipants = hasParticipantsUpdate
      ? this.normalizeParticipants(dto.participants)
      : undefined;
    const nextType = dto.type ?? existing.type;
    const nextAnonymousCount =
      dto.anonymousParticipantsCount ?? existing.anonymousParticipantsCount;
    const nextParticipantsCount = nextParticipants
      ? nextParticipants.length
      : existing.participants.length;

    this.validateParticipantsConstraint(nextType, nextParticipantsCount, nextAnonymousCount);

    const data: Prisma.WorkoutSessionUpdateInput = {
      location: dto.locationId !== undefined ? { connect: { id: dto.locationId } } : undefined,
      type: dto.type,
      price: dto.price,
      status: dto.status,
      workoutTypes: dto.workoutTypes,
      anonymousParticipantsCount: dto.anonymousParticipantsCount,
      enableNotification: dto.enableNotification,
      reminderMode: this.normalizeReminderMode(dto.reminderMode),
      isCritical: dto.isCritical,
      reminderSentAt:
        dto.enableNotification === true ||
        dto.startTime !== undefined ||
        dto.reminderMode !== undefined
          ? null
          : undefined,
    };

    if (dto.startTime) {
      data.startTime = startTime;
    }
    if (dto.endTime) {
      data.endTime = endTime;
    }

    // Auto mark as paid if completed
    if (dto.status === 'COMPLETED') {
      data.isPaid = true;
    } else if (dto.isPaid !== undefined) {
      data.isPaid = dto.isPaid;
    }

    const updatedSession = hasParticipantsUpdate
      ? await this.prisma.$transaction(async (tx) => {
          await tx.sessionParticipant.deleteMany({ where: { sessionId: id } });

          if (nextParticipants && nextParticipants.length > 0) {
            await tx.sessionParticipant.createMany({
              data: nextParticipants.map((p) => ({
                sessionId: id,
                clientId: p.clientId,
                customName: p.customName,
              })),
            });
          }

          return tx.workoutSession.update({
            where: { id },
            data,
            include: {
              location: true,
              participants: { include: { client: true } },
              trainer: true,
            },
          });
        })
      : await this.prisma.workoutSession.update({
          where: { id },
          data,
          include: {
            location: true,
            participants: { include: { client: true } },
            trainer: true,
          },
        });

    // Telegram Notification logic
    const shouldNotifyTrainer = dto.status === 'COMPLETED' && updatedSession.trainer?.tgChatId;
    if (shouldNotifyTrainer && updatedSession.trainer?.tgChatId) {
      await this.telegramService.sendMessage(
        updatedSession.trainer.tgChatId,
        `💪 <b>Супер!</b> Ще одне тренування завершено! Ти тиснеш на максимум!`,
      );
    }

    return updatedSession;
  }

  async remove(trainerId: number, id: number): Promise<WorkoutSession> {
    const session = await this.findOne(trainerId, id); // Verify ownership

    if (session.subscriptionId) {
      return this.prisma.$transaction(async (tx) => {
        const deleted = await tx.workoutSession.delete({
          where: { id },
        });

        await this.subscriptionsService.recalculateSubscriptionUsage(
          trainerId,
          session.subscriptionId!,
          tx,
        );

        return deleted;
      });
    }

    return this.prisma.workoutSession.delete({
      where: { id },
    });
  }

  async addParticipant(
    trainerId: number,
    sessionId: number,
    dto: AddParticipantDto,
  ): Promise<SessionParticipant> {
    const session = await this.findOne(trainerId, sessionId); // Verify ownership
    const normalized = this.normalizeParticipants([dto]);
    if (normalized.length === 0) {
      throw new BadRequestException('Вкажіть клієнта або імʼя учасника');
    }

    this.validateParticipantsConstraint(
      session.type,
      session.participants.length + 1,
      session.anonymousParticipantsCount,
    );

    return this.prisma.sessionParticipant.create({
      data: {
        sessionId,
        clientId: normalized[0].clientId,
        customName: normalized[0].customName,
      },
      include: { client: true },
    });
  }

  async removeParticipant(
    trainerId: number,
    sessionId: number,
    participantId: number,
  ): Promise<SessionParticipant> {
    await this.findOne(trainerId, sessionId); // Verify ownership

    return this.prisma.sessionParticipant.delete({
      where: { id: participantId },
    });
  }

  async duplicateWeek(
    trainerId: number,
    sourceStart: string,
    targetStart: string,
  ): Promise<WorkoutSession[]> {
    const sourceStartDate = new Date(sourceStart);
    const sourceEndDate = new Date(sourceStartDate);
    sourceEndDate.setDate(sourceEndDate.getDate() + 7);

    const targetStartDate = new Date(targetStart);
    const diffMs = targetStartDate.getTime() - sourceStartDate.getTime();

    const sessions = await this.prisma.workoutSession.findMany({
      where: {
        trainerId,
        startTime: {
          gte: sourceStartDate,
          lt: sourceEndDate,
        },
      },
      include: { participants: true },
    });

    const createdSessions: WorkoutSession[] = [];

    for (const session of sessions) {
      const newStartTime = new Date(session.startTime.getTime() + diffMs);
      const newEndTime = new Date(session.endTime.getTime() + diffMs);

      const newSession = await this.prisma.workoutSession.create({
        data: {
          trainerId: session.trainerId,
          locationId: session.locationId,
          type: session.type,
          price: session.price,
          status: 'UPCOMING',
          workoutTypes: session.workoutTypes || [],
          anonymousParticipantsCount: session.anonymousParticipantsCount,
          startTime: newStartTime,
          endTime: newEndTime,
          participants: {
            create: session.participants.map((p) => ({
              clientId: p.clientId,
              customName: p.customName,
            })),
          },
        },
        include: { participants: true },
      });
      createdSessions.push(newSession);
    }

    return createdSessions;
  }

  async previewRecurringSessions(
    trainerId: number,
    dto: CreateRecurringSessionsDto,
  ): Promise<
    { date: string; dayOfWeek: number; startTime: string; endTime: string; hasConflict: boolean }[]
  > {
    const dates = generateRecurringCalendarDates(dto.dateFrom, dto.dateTo, dto.daysOfWeek);
    if (dates.length === 0) {
      return [];
    }

    const candidateSlots = dates.map((dateItem) => ({
      dateStr: dateItem.dateStr,
      dayOfWeek: new Date(Date.UTC(dateItem.year, dateItem.month - 1, dateItem.day)).getUTCDay(),
      ...buildUtcSessionTimes(dateItem, dto.startTime, dto.endTime, dto.timezoneOffset),
    }));

    const rangeStart = new Date(Math.min(...candidateSlots.map((s) => s.startTime.getTime())));
    const rangeEnd = new Date(Math.max(...candidateSlots.map((s) => s.endTime.getTime())));

    const existingSessions = await this.prisma.workoutSession.findMany({
      where: {
        trainerId,
        startTime: { lt: rangeEnd },
        endTime: { gt: rangeStart },
      },
      select: {
        startTime: true,
        endTime: true,
      },
    });

    return candidateSlots.map((slot) => {
      const hasConflict = existingSessions.some(
        (existing) => existing.startTime < slot.endTime && existing.endTime > slot.startTime,
      );

      return {
        date: slot.dateStr,
        dayOfWeek: slot.dayOfWeek,
        startTime: slot.startTime.toISOString(),
        endTime: slot.endTime.toISOString(),
        hasConflict,
      };
    });
  }

  async createRecurringSessions(
    trainerId: number,
    dto: CreateRecurringSessionsDto,
  ): Promise<WorkoutSession[]> {
    const sessionType = dto.type ?? SessionType.INDIVIDUAL;
    const anonymousCount = dto.anonymousParticipantsCount ?? 0;
    const participants = dto.participants
      ? this.normalizeParticipants(dto.participants)
      : dto.clientId
        ? [{ clientId: Number(dto.clientId) }]
        : [];

    this.validateParticipantsConstraint(sessionType, participants.length, anonymousCount);

    const dates = generateRecurringCalendarDates(dto.dateFrom, dto.dateTo, dto.daysOfWeek);
    if (dates.length === 0) {
      return [];
    }

    const candidateSlots = dates.map((dateItem) =>
      buildUtcSessionTimes(dateItem, dto.startTime, dto.endTime, dto.timezoneOffset),
    );

    const normalizedReminderMode = this.normalizeReminderMode(dto.reminderMode) ?? 'auto';

    return this.prisma.$transaction(
      async (tx) => {
        const validSlots = await this.filterNonConflictingSlots(trainerId, candidateSlots, tx);
        if (validSlots.length === 0) {
          return [];
        }

        const sessionsData = validSlots.map((slot) => ({
          trainerId,
          locationId: dto.locationId,
          type: sessionType,
          startTime: slot.startTime,
          endTime: slot.endTime,
          price: dto.price ?? 0,
          status: 'UPCOMING' as const,
          isPaid: Boolean(dto.subscriptionId),
          workoutTypes: dto.workoutTypes || [],
          anonymousParticipantsCount: anonymousCount,
          enableNotification: dto.enableNotification ?? false,
          reminderMode: normalizedReminderMode,
          isCritical: dto.isCritical ?? false,
          subscriptionId: dto.subscriptionId,
        }));

        const createdSessions = await tx.workoutSession.createManyAndReturn({
          data: sessionsData,
          select: { id: true },
        });

        if (participants.length > 0) {
          const participantsData = createdSessions.flatMap((session) =>
            participants.map((p) => ({
              sessionId: session.id,
              clientId: p.clientId,
              customName: p.customName,
            })),
          );

          await tx.sessionParticipant.createMany({
            data: participantsData,
          });
        }

        if (dto.subscriptionId) {
          await this.subscriptionsService.recalculateSubscriptionUsage(
            trainerId,
            dto.subscriptionId,
            tx,
          );
        }

        const sessionIds = createdSessions.map((s) => s.id);
        return tx.workoutSession.findMany({
          where: { id: { in: sessionIds } },
          include: {
            location: true,
            participants: { include: { client: true } },
          },
          orderBy: { startTime: 'asc' },
        });
      },
      { maxWait: 10000, timeout: 30000 },
    );
  }

  // ─── Private Helpers ────────────────────────────────────────────

  private normalizeParticipants(participants?: AddParticipantDto[]): NormalizedParticipantInput[] {
    if (!participants || participants.length === 0) {
      return [];
    }

    const seenClientIds = new Set<number>();
    const normalized: NormalizedParticipantInput[] = [];

    for (const participant of participants) {
      if (participant.clientId !== undefined && participant.clientId !== null) {
        const clientId = Number(participant.clientId);
        if (!Number.isInteger(clientId) || clientId <= 0 || seenClientIds.has(clientId)) {
          continue;
        }
        seenClientIds.add(clientId);
        normalized.push({ clientId });
        continue;
      }

      const trimmedName = participant.customName?.trim();
      if (trimmedName) {
        normalized.push({ customName: trimmedName });
      }
    }

    return normalized;
  }

  private validateParticipantsConstraint(
    type: SessionType,
    participantsCount: number,
    anonymousCount: number,
  ): void {
    if (anonymousCount < 0) {
      throw new BadRequestException('Кількість учасників без імені не може бути відʼємною');
    }

    const totalParticipants = participantsCount + anonymousCount;
    const exceedsIndividualLimit = type === SessionType.INDIVIDUAL && totalParticipants > 1;
    if (exceedsIndividualLimit) {
      throw new BadRequestException(
        'Для індивідуального тренування може бути не більше 1 учасника',
      );
    }
  }

  private normalizeReminderMode(mode?: string | number | null): string | undefined {
    if (mode === undefined || mode === null) {
      return undefined;
    }
    const normalized = String(mode).trim();
    return normalized.length > 0 ? normalized : undefined;
  }

  private buildFindAllWhereClause(
    trainerId: number,
    query: SessionQueryDto,
  ): Prisma.WorkoutSessionWhereInput {
    const where: Prisma.WorkoutSessionWhereInput = { trainerId };

    if (query.start && query.end) {
      where.startTime = {
        gte: new Date(query.start),
        lte: new Date(query.end),
      };
    } else if (query.start) {
      where.startTime = { gte: new Date(query.start) };
    } else if (query.end) {
      where.startTime = { lte: new Date(query.end) };
    }

    if (query.locationId) {
      where.locationId = Number(query.locationId);
    }
    if (query.type) {
      where.type = query.type;
    }
    if (query.status) {
      where.status = query.status;
    }

    if (query.clientId) {
      where.participants = {
        some: { clientId: Number(query.clientId) },
      };
    }

    return where;
  }

  private isSerializationConflict(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2034'
    );
  }

  private async validateTimeSlot(
    trainerId: number,
    startTime: Date,
    endTime: Date,
    excludeSessionId?: number,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (startTime >= endTime) {
      throw new BadRequestException('Час завершення тренування має бути пізніше часу початку');
    }

    const prismaClient = tx ?? this.prisma;
    const conflictingSession = await prismaClient.workoutSession.findFirst({
      where: {
        trainerId,
        ...(excludeSessionId ? { id: { not: excludeSessionId } } : {}),
        startTime: {
          lt: endTime,
        },
        endTime: {
          gt: startTime,
        },
      },
    });

    if (conflictingSession) {
      throw new ConflictException('На цей час вже створено інше тренування');
    }
  }

  private async filterNonConflictingSlots(
    trainerId: number,
    candidateSlots: { startTime: Date; endTime: Date }[],
    tx?: Prisma.TransactionClient,
  ): Promise<{ startTime: Date; endTime: Date }[]> {
    if (candidateSlots.length === 0) {
      return [];
    }

    const rangeStart = new Date(Math.min(...candidateSlots.map((s) => s.startTime.getTime())));
    const rangeEnd = new Date(Math.max(...candidateSlots.map((s) => s.endTime.getTime())));

    const prismaClient = tx ?? this.prisma;
    const existingSessions = await prismaClient.workoutSession.findMany({
      where: {
        trainerId,
        startTime: { lt: rangeEnd },
        endTime: { gt: rangeStart },
      },
      select: {
        startTime: true,
        endTime: true,
      },
    });

    const validSlots: { startTime: Date; endTime: Date }[] = [];
    for (const slot of candidateSlots) {
      const hasDbConflict = existingSessions.some(
        (existing) => existing.startTime < slot.endTime && existing.endTime > slot.startTime,
      );
      const hasBatchConflict = validSlots.some(
        (prev) => prev.startTime < slot.endTime && prev.endTime > slot.startTime,
      );

      if (hasDbConflict || hasBatchConflict) {
        continue;
      }

      validSlots.push(slot);
    }

    return validSlots;
  }
}
