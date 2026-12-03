import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { registerUser } from './auth';

export type TestUser = Awaited<ReturnType<typeof registerUser>>;

const DAY = 24 * 60 * 60 * 1000;
export const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);

/** Pro is set by billing only: tests write it straight to the database. */
export async function setPro(
  prisma: PrismaClient,
  user: TestUser,
  days: number | null,
) {
  await prisma.user.update({
    where: { id: user.user.id },
    data: { proUntil: days === null ? null : daysFromNow(days) },
  });
}

export function roomsApi(app: NestExpressApplication) {
  const http = () => request(app.getHttpServer());
  const api = {
    create: (u: TestUser, title = 'Room') =>
      http().post('/api/rooms').set('Cookie', u.cookie).send({ title }),
    get: (u: TestUser, id: string) =>
      http().get(`/api/rooms/${id}`).set('Cookie', u.cookie),
    invite: (u: TestUser, id: string, who: TestUser) =>
      http()
        .post(`/api/rooms/${id}/invites`)
        .set('Cookie', u.cookie)
        .send({ username: who.credentials.username }),
    accept: (u: TestUser, inviteId: string) =>
      http()
        .post(`/api/rooms/invites/${inviteId}/accept`)
        .set('Cookie', u.cookie),
    leave: (u: TestUser, id: string) =>
      http().post(`/api/rooms/${id}/leave`).set('Cookie', u.cookie),
    join: (u: TestUser, id: string) =>
      http().post(`/api/rooms/${id}/join`).set('Cookie', u.cookie),
    remove: (u: TestUser, id: string, who: TestUser) =>
      http()
        .delete(`/api/rooms/${id}/members/${who.user.id}`)
        .set('Cookie', u.cookie),
    setRole: (u: TestUser, id: string, who: TestUser, role: string) =>
      http()
        .put(`/api/rooms/${id}/members/${who.user.id}/role`)
        .set('Cookie', u.cookie)
        .send({ role }),
    support: (u: TestUser, id: string) =>
      http().post(`/api/rooms/${id}/support`).set('Cookie', u.cookie),
    stopSupport: (u: TestUser, id: string) =>
      http().delete(`/api/rooms/${id}/support`).set('Cookie', u.cookie),
    requestSupport: (u: TestUser, id: string, who: TestUser) =>
      http()
        .post(`/api/rooms/${id}/support-request`)
        .set('Cookie', u.cookie)
        .send({ userId: who.user.id }),
    offer: (u: TestUser, id: string, who: TestUser) =>
      http()
        .post(`/api/rooms/${id}/ownership-offer`)
        .set('Cookie', u.cookie)
        .send({ userId: who.user.id }),
    acceptOwnership: (u: TestUser, id: string) =>
      http()
        .post(`/api/rooms/${id}/ownership-offer/accept`)
        .set('Cookie', u.cookie),
    delete: (u: TestUser, id: string) =>
      http().delete(`/api/rooms/${id}`).set('Cookie', u.cookie),

    /** Creates a room and brings `members` in through invitations. Returns its id. */
    async room(
      owner: TestUser,
      members: TestUser[] = [],
      title = 'Room',
    ): Promise<string> {
      const id = (await api.create(owner, title).expect(201)).body.room
        .id as string;
      for (const m of members) await api.add(owner, id, m);
      return id;
    },

    /** Invite + accept. */
    async add(by: TestUser, id: string, who: TestUser) {
      const invite = await api.invite(by, id, who).expect(201);
      await api.accept(who, invite.body.invite.id).expect(200);
    },

    async limit(u: TestUser, id: string) {
      return (await api.get(u, id).expect(200)).body.room.limit as {
        max: number;
        used: number;
        basis: string;
        graceUntil: string | null;
      };
    },
  };
  return api;
}

export async function users(
  app: NestExpressApplication,
  n: number,
): Promise<TestUser[]> {
  const list: TestUser[] = [];
  for (let i = 0; i < n; i++) list.push(await registerUser(app));
  return list;
}
