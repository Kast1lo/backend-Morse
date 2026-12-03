import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TerminusModule } from '@nestjs/terminus';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.constants';
import { StorageService } from '../storage/storage.service';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const prisma = { ping: jest.fn<Promise<void>, []>() };
  const redis = { ping: jest.fn<Promise<string>, []>() };
  const storage = { ping: jest.fn<Promise<void>, []>() };
  let controller: HealthController;

  beforeEach(async () => {
    prisma.ping.mockResolvedValue(undefined);
    redis.ping.mockResolvedValue('PONG');
    storage.ping.mockResolvedValue(undefined);
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule.forRoot({ logger: false })],
      controllers: [HealthController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: REDIS, useValue: redis },
        { provide: StorageService, useValue: storage },
      ],
    }).compile();
    controller = moduleRef.get(HealthController);
  });

  afterEach(() => jest.useRealTimers());

  it('live is always ok and touches no dependency', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(prisma.ping).not.toHaveBeenCalled();
    expect(redis.ping).not.toHaveBeenCalled();
    expect(storage.ping).not.toHaveBeenCalled();
  });

  it('ready reports up when database and redis answer', async () => {
    const result = await controller.ready();
    expect(result.status).toBe('ok');
    expect(result.info).toEqual({
      database: { status: 'up' },
      redis: { status: 'up' },
      storage: { status: 'up' },
    });
  });

  it('ready fails with 503 when the database is down', async () => {
    prisma.ping.mockRejectedValue(new Error('down'));
    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('ready fails with 503 when redis is down', async () => {
    redis.ping.mockRejectedValue(new Error('down'));
    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('ready fails with 503 when storage is down', async () => {
    storage.ping.mockRejectedValue(new Error('down'));
    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('ready gives up on a hanging dependency after 2 seconds', async () => {
    jest.useFakeTimers();
    prisma.ping.mockReturnValue(new Promise(() => undefined));
    const pending = controller.ready();
    const assertion = expect(pending).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await jest.advanceTimersByTimeAsync(2001);
    await assertion;
  });

  describe('security', () => {
    it('does not reveal connection details when a dependency fails', async () => {
      prisma.ping.mockRejectedValue(
        new Error(
          'connect ECONNREFUSED 10.0.0.5:5432 user=morse password=secret-password',
        ),
      );
      const error = await controller.ready().then(
        () => {
          throw new Error('expected readiness to fail');
        },
        (e: ServiceUnavailableException) => e,
      );
      const body = JSON.stringify(error.getResponse());
      expect(body).toContain('"database":{"status":"down"}');
      expect(body).not.toMatch(
        /ECONNREFUSED|10\.0\.0\.5|secret-password|morse/,
      );
    });
  });
});
