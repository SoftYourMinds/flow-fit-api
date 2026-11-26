import { Test, TestingModule } from '@nestjs/testing';
import { ClientsService } from './clients.service';
import { PrismaService } from '../prisma/prisma.service';

describe('ClientsService', () => {
  let service: ClientsService;
  let prisma: {
    client: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
  };

  beforeEach(async () => {
    prisma = {
      client: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [ClientsService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<ClientsService>(ClientsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should query active non-deleted clients with optional search', async () => {
    prisma.client.findMany.mockResolvedValue([]);

    await service.findAll(1, { search: 'Анна', archived: false });

    expect(prisma.client.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          trainerId: 1,
          isActive: true,
          deletedAt: null,
          OR: [
            { fullName: { contains: 'Анна', mode: 'insensitive' } },
            { phone: { contains: 'Анна', mode: 'insensitive' } },
          ],
        }),
      }),
    );
  });

  it('should query archived non-deleted clients when archived=true', async () => {
    prisma.client.findMany.mockResolvedValue([]);

    await service.findAll(1, { archived: true });

    expect(prisma.client.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          trainerId: 1,
          isActive: false,
          deletedAt: null,
        },
      }),
    );
  });

  it('should archive and restore client', async () => {
    prisma.client.findFirst.mockResolvedValue({ id: 5, trainerId: 1, isActive: true });
    prisma.client.update.mockResolvedValue({ id: 5, isActive: false });

    await service.archive(5, 1);
    expect(prisma.client.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { isActive: false },
    });

    await service.restore(5, 1);
    expect(prisma.client.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { isActive: true },
    });
  });

  it('should soft-delete client by setting isActive=false and deletedAt', async () => {
    prisma.client.findFirst.mockResolvedValue({ id: 5, trainerId: 1, isActive: true });
    prisma.client.update.mockResolvedValue({ id: 5, isActive: false, deletedAt: new Date() });

    await service.softDelete(5, 1);

    expect(prisma.client.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: {
        isActive: false,
        deletedAt: expect.any(Date),
      },
    });
  });
});
