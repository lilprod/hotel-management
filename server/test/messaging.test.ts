import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runWithTenant } from '@hm/database';
import type { Express } from 'express';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createNotices } from '../src/modules/notifications/index.js';
import { overrideNotificationDeps } from '../src/modules/notifications/deps.js';
import { syncDepartmentConversations } from '../src/modules/messaging/index.js';
import { closeReservationQueues, setReservationsClock } from '../src/modules/reservations/index.js';
import { createRealtime, type Realtime } from '../src/realtime/socket.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let SUSP: TenantFixture;
let http: HttpServer;
let realtime: Realtime;
let url: string;

interface Person {
  id: string;
  token: string;
}
let u1: Person;
let u2: Person;
let u3: Person; // messaging user who is in none of the conversations below
let mgr: Person; // messaging.manage
let readOnly: Person; // messaging.read only
let noPerm: Person;
let bUser: Person;
let hkDept: string;
let recDept: string;

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);
const msg = (method: Method, path: string, p: Person, f = A) =>
  call(method, f, p.token, `/messaging${path}`);
const bell = (method: Method, path: string, p: Person, f = A) =>
  call(method, f, p.token, `/notifications${path}`);
const ok = <R extends { status: number; body: unknown }>(r: R, status = 200): R => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function person(
  tenant: TenantFixture,
  permissions: string[],
  opts: { name?: string } = {},
): Promise<Person> {
  const { admin, config } = env.services;
  const id = await addUser(admin, tenant.tenantId, permissions);
  if (opts.name) await admin.user.update({ where: { id }, data: { name: opts.name } });
  await admin.userProperty.create({
    data: { tenantId: tenant.tenantId, userId: id, propertyId: tenant.propertyId },
  });
  return { id, token: await mintToken(config, { sub: id, tid: tenant.tenantId }) };
}

const MSG = ['messaging.read', 'messaging.send'];

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);

/** In-memory object storage (the S3 adapter is the same abstraction, antivirus not wired yet). */
const objects = new Map<string, Buffer>();
const fakeStorage = {
  put: async (i: { key: string; body: Buffer | Uint8Array | string }) => {
    const key = `t/fake/${i.key}`;
    const buf = Buffer.from(i.body as Buffer);
    objects.set(key, buf);
    return { key, size: buf.length };
  },
  signedUrl: async (key: string) => `https://files.example.test/${key}?expires=300`,
};

function open(host: string, token: string): Socket {
  const s = connect(url, {
    transports: ['websocket'],
    extraHeaders: { host },
    auth: { token },
    reconnection: false,
    forceNew: true,
  });
  sockets.push(s);
  return s;
}
const sockets: Socket[] = [];
const connected = (s: Socket) =>
  new Promise<void>((resolve, reject) => {
    s.once('connect', () => resolve());
    s.once('connect_error', reject);
  });

beforeAll(async () => {
  overrideNotificationDeps({ storage: fakeStorage });
  env = createTestEnv();
  ({ app } = createApp(env.services));
  http = createServer();
  realtime = createRealtime(env.services, http);
  env.services.realtime = realtime.emitter;
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const { admin, config } = env.services;
  A = await createTenantFixture(admin, { label: 'ma', features: ['lodging.core', 'hr.shifts'] });
  B = await createTenantFixture(admin, { label: 'mb', features: ['lodging.core'] });
  SUSP = await createTenantFixture(admin, {
    label: 'ms',
    features: ['lodging.core'],
    subscription: 'SUSPENDED',
  });
  u1 = await person(A, MSG, { name: 'Afi Kpodar' });
  u2 = await person(A, MSG, { name: 'Kossi Agbodjan' });
  u3 = await person(A, MSG, { name: 'Yao Lawson' });
  mgr = await person(A, [...MSG, 'messaging.manage', 'hr.manage', 'hr.read', 'users.manage']);
  readOnly = await person(A, ['messaging.read']);
  noPerm = await person(A, ['reservations.read']);
  const bId = await addUser(admin, B.tenantId, MSG);
  bUser = { id: bId, token: await mintToken(config, { sub: bId, tid: B.tenantId }) };
  hkDept = (
    await admin.department.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'HK', name: 'Ménage' },
    })
  ).id;
  recDept = (
    await admin.department.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'HEB', name: 'Réception' },
    })
  ).id;
});

afterAll(async () => {
  for (const s of sockets) s.disconnect();
  setReservationsClock(null);
  overrideNotificationDeps({});
  await realtime?.close();
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

let direct12: string;

describe('direct conversations', () => {
  it('opens one DIRECT conversation per pair, whoever opens it', async () => {
    const a = ok(
      await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    const b = ok(
      await msg('post', '/conversations', u2).send({ type: 'DIRECT', userId: u1.id }),
      201,
    ).body;
    const c = ok(
      await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    expect(a.id).toBe(b.id);
    expect(a.id).toBe(c.id);
    direct12 = a.id as string;
    expect(a.type).toBe('DIRECT');
    // The title is the other person's name.
    expect(a.title).toBe('Kossi Agbodjan');
    expect(b.title).toBe('Afi Kpodar');
    const rows = await env.services.admin.conversation.count({
      where: { tenantId: A.tenantId, type: 'DIRECT', uniqueKey: { contains: u1.id } },
    });
    expect(rows).toBe(1);
  });

  it('concurrent openings still end up with one conversation', async () => {
    const x = await person(A, MSG);
    const y = await person(A, MSG);
    const rs = await Promise.all([
      msg('post', '/conversations', x).send({ type: 'DIRECT', userId: y.id }),
      msg('post', '/conversations', y).send({ type: 'DIRECT', userId: x.id }),
      msg('post', '/conversations', x).send({ type: 'DIRECT', userId: y.id }),
    ]);
    const ids = new Set(rs.map((r) => ok(r, 201).body.id as string));
    expect(ids.size).toBe(1);
  });

  it('refuses a conversation with oneself, with an unknown user and with a user of another tenant', async () => {
    expect(
      (await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: u1.id })).status,
    ).toBe(422);
    expect(
      (
        await msg('post', '/conversations', u1).send({
          type: 'DIRECT',
          userId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(422);
    expect(
      (await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: bUser.id })).status,
    ).toBe(422);
  });

  it('refuses a disabled colleague', async () => {
    const gone = await person(A, MSG);
    await env.services.admin.user.update({ where: { id: gone.id }, data: { status: 'DISABLED' } });
    expect(
      (await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: gone.id })).status,
    ).toBe(422);
  });
});

describe('messages, unread counts and read receipts', () => {
  it('sends text, shows last message and unread to the recipient, then marks it read', async () => {
    const sent = ok(
      await msg('post', `/conversations/${direct12}/messages`, u1).send({
        body: 'Bonjour Kossi !',
      }),
      201,
    ).body;
    expect(sent.body).toBe('Bonjour Kossi !');
    expect(sent.senderName).toBe('Afi Kpodar');

    const list2 = ok(await msg('get', '/conversations', u2)).body.items;
    const conv = list2.find((c: { id: string }) => c.id === direct12);
    expect(conv.unread).toBe(1);
    expect(conv.lastMessage.body).toBe('Bonjour Kossi !');
    // The author has no unread of their own message.
    const list1 = ok(await msg('get', '/conversations', u1)).body.items;
    expect(list1.find((c: { id: string }) => c.id === direct12).unread).toBe(0);
    expect(ok(await msg('get', '/unread', u2)).body.unread).toBeGreaterThanOrEqual(1);

    ok(await msg('post', `/conversations/${direct12}/read`, u2).send({}));
    const after = ok(await msg('get', '/conversations', u2)).body.items;
    expect(after.find((c: { id: string }) => c.id === direct12).unread).toBe(0);

    // Receipts: u2's lastReadAt is not before the message.
    const thread = ok(await msg('get', `/conversations/${direct12}/messages`, u1)).body;
    const reads = thread.reads.find((r: { userId: string }) => r.userId === u2.id);
    expect(new Date(reads.lastReadAt).getTime()).toBeGreaterThanOrEqual(
      new Date(thread.items[0].createdAt).getTime(),
    );
  });

  it('paginates by cursor, oldest page last', async () => {
    const c = ok(
      await msg('post', '/conversations', u2).send({ type: 'DIRECT', userId: u3.id }),
      201,
    ).body;
    for (let i = 1; i <= 7; i++)
      ok(await msg('post', `/conversations/${c.id}/messages`, u2).send({ body: `m${i}` }), 201);
    const p1 = ok(await msg('get', `/conversations/${c.id}/messages`, u2).query({ limit: 3 })).body;
    expect(p1.items.map((m: { body: string }) => m.body)).toEqual(['m5', 'm6', 'm7']);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = ok(
      await msg('get', `/conversations/${c.id}/messages`, u2).query({
        limit: 3,
        before: p1.nextCursor,
      }),
    ).body;
    expect(p2.items.map((m: { body: string }) => m.body)).toEqual(['m2', 'm3', 'm4']);
    const p3 = ok(
      await msg('get', `/conversations/${c.id}/messages`, u2).query({
        limit: 3,
        before: p2.nextCursor,
      }),
    ).body;
    expect(p3.items.map((m: { body: string }) => m.body)).toEqual(['m1']);
    expect(p3.nextCursor).toBeNull();
  });

  it('searches conversations by person, department and text', async () => {
    const byName = ok(await msg('get', '/conversations', u1).query({ q: 'kossi' })).body.items;
    expect(byName.map((c: { id: string }) => c.id)).toContain(direct12);
    const byText = ok(await msg('get', '/conversations', u1).query({ q: 'bonjour' })).body.items;
    expect(byText.map((c: { id: string }) => c.id)).toContain(direct12);
    const none = ok(await msg('get', '/conversations', u1).query({ q: 'zzzzqq' })).body.items;
    expect(none).toHaveLength(0);
  });

  it('stores plain text only: HTML refused, control characters stripped, length limited', async () => {
    const send = (body: string) =>
      msg('post', `/conversations/${direct12}/messages`, u1).send({ body });
    expect((await send('<script>alert(1)</script>')).status).toBe(422);
    expect((await send('<img src=x onerror=alert(1)>')).status).toBe(422);
    expect((await send('x'.repeat(4001))).status).toBe(422);
    expect((await send('   ')).status).toBe(422);
    const okMsg = ok(await send('a < b et 3 > 2, voir https://exemple.tg/x\u0007'), 201).body;
    expect(okMsg.body).toBe('a < b et 3 > 2, voir https://exemple.tg/x');
  });

  it('edits a message inside the window, refuses it after, and only for the author', async () => {
    const m = ok(
      await msg('post', `/conversations/${direct12}/messages`, u1).send({
        body: 'Rendez-vous a 10h',
      }),
      201,
    ).body;
    const edited = ok(
      await msg('patch', `/messages/${m.id}`, u1).send({ body: 'Rendez-vous à 11h' }),
    ).body;
    expect(edited.body).toBe('Rendez-vous à 11h');
    expect(edited.editedAt).toBeTruthy();
    expect((await msg('patch', `/messages/${m.id}`, u2).send({ body: 'piraté' })).status).toBe(403);
    expect((await msg('patch', `/messages/${m.id}`, u3).send({ body: 'piraté' })).status).toBe(404);
    await env.services.admin.message.update({
      where: { id: m.id },
      data: { createdAt: new Date(Date.now() - 20 * 60_000) },
    });
    const late = await msg('patch', `/messages/${m.id}`, u1).send({ body: 'trop tard' });
    expect(late.status).toBe(409);
    expect(late.body.reason ?? late.body.meta?.reason).toBe('EDIT_WINDOW_EXPIRED');
  });

  it('deletes logically: no content served any more, the row and an audit entry remain', async () => {
    const m = ok(
      await msg('post', `/conversations/${direct12}/messages`, u1).send({
        body: 'Secret à effacer',
      }),
      201,
    ).body;
    expect((await msg('delete', `/messages/${m.id}`, u2)).status).toBe(403);
    const del = ok(await msg('delete', `/messages/${m.id}`, u1)).body;
    expect(del.deleted).toBe(true);
    expect(del.body).toBeNull();

    const thread = ok(await msg('get', `/conversations/${direct12}/messages`, u2)).body.items;
    const served = thread.find((x: { id: string }) => x.id === m.id);
    expect(served.deleted).toBe(true);
    expect(served.body).toBeNull();
    expect(JSON.stringify(thread)).not.toContain('Secret à effacer');
    // Searching does not find deleted text either.
    const hit = ok(await msg('get', '/conversations', u2).query({ q: 'effacer' })).body.items;
    expect(hit).toHaveLength(0);

    const row = await env.services.admin.message.findUniqueOrThrow({ where: { id: m.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedBy).toBe(u1.id);
    let audit = 0;
    for (let i = 0; i < 25 && !audit; i++) {
      audit = await env.services.admin.auditLog.count({
        where: { tenantId: A.tenantId, action: 'messaging.message_delete', entityId: m.id },
      });
      if (!audit) await sleep(40);
    }
    expect(audit).toBe(1);
    // Editing a deleted message is impossible.
    expect((await msg('patch', `/messages/${m.id}`, u1).send({ body: 'ressuscité' })).status).toBe(
      404,
    );
  });

  it('rate limits sending per user', async () => {
    const spammer = await person(A, MSG);
    const c = ok(
      await msg('post', '/conversations', spammer).send({ type: 'DIRECT', userId: u3.id }),
      201,
    ).body;
    let last = 201;
    for (let i = 1; i <= 31; i++) {
      const r = await msg('post', `/conversations/${c.id}/messages`, spammer).send({
        body: `s${i}`,
      });
      last = r.status;
      if (i <= 30) expect(r.status, `message ${i}`).toBe(201);
    }
    expect(last).toBe(429);
  });
});

describe('access control', () => {
  it('a non-member cannot read, write, mark read or fetch files of a conversation (404)', async () => {
    const id = direct12;
    expect((await msg('get', `/conversations/${id}`, u3)).status).toBe(404);
    expect((await msg('get', `/conversations/${id}/messages`, u3)).status).toBe(404);
    expect(
      (await msg('post', `/conversations/${id}/messages`, u3).send({ body: 'intrus' })).status,
    ).toBe(404);
    expect((await msg('post', `/conversations/${id}/read`, u3).send({})).status).toBe(404);
    expect(
      (await msg('post', `/conversations/${id}/attachments`, u3).attach('file', PNG, 'a.png'))
        .status,
    ).toBe(404);
    const list = ok(await msg('get', '/conversations', u3)).body.items;
    expect(list.map((c: { id: string }) => c.id)).not.toContain(id);
  });

  it('refuses without the permission (403): no messaging.read, no messaging.send, no messaging.manage', async () => {
    expect((await msg('get', '/conversations', noPerm)).status).toBe(403);
    expect((await bell('get', '', noPerm)).status).toBe(403);
    expect(
      (await msg('post', `/conversations/${direct12}/messages`, readOnly).send({ body: 'x' }))
        .status,
    ).toBe(403);
    expect(
      (await msg('post', '/conversations', readOnly).send({ type: 'DIRECT', userId: u1.id }))
        .status,
    ).toBe(403);
    expect(
      (await msg('post', `/conversations/${direct12}/members`, u1).send({ userIds: [u3.id] }))
        .status,
    ).toBe(403);
    expect(
      (await msg('patch', `/messages/${crypto.randomUUID()}`, readOnly).send({ body: 'x' })).status,
    ).toBe(403);
  });

  it('is isolated per tenant: another tenant sees nothing, and cannot use the token on this host', async () => {
    expect((await msg('get', `/conversations/${direct12}`, bUser, B)).status).toBe(404);
    expect((await msg('get', `/conversations/${direct12}/messages`, bUser, B)).status).toBe(404);
    expect(
      (await msg('post', `/conversations/${direct12}/messages`, bUser, B).send({ body: 'x' }))
        .status,
    ).toBe(404);
    const listB = ok(await msg('get', '/conversations', bUser, B)).body.items;
    expect(listB).toHaveLength(0);
    // A tenant-A token on tenant B's host is rejected.
    expect((await msg('get', '/conversations', u1, B)).status).toBe(403);
    // A tenant-B user cannot be added to a tenant-A group.
    const g = ok(
      await msg('post', '/conversations', u1).send({
        type: 'GROUP',
        title: 'Équipe',
        memberIds: [u2.id],
      }),
      201,
    ).body;
    const x = await msg('post', `/conversations/${g.id}/members`, mgr).send({
      userIds: [bUser.id],
    });
    expect(x.status).toBe(404); // the manager is not a member: the group does not exist for them
  });

  it('a suspended tenant is read only: lists and reads work, sending does not', async () => {
    const { admin, config } = env.services;
    const s1 = await addUser(admin, SUSP.tenantId, MSG);
    const s2 = await addUser(admin, SUSP.tenantId, MSG);
    const conv = await admin.conversation.create({
      data: {
        tenantId: SUSP.tenantId,
        type: 'DIRECT',
        uniqueKey: `d:${[s1, s2].sort().join(':')}`,
        conversationMembers: {
          create: [s1, s2].map((userId) => ({ tenantId: SUSP.tenantId, userId })),
        },
        messages: {
          create: [{ tenantId: SUSP.tenantId, senderId: s2, body: 'Avant la suspension' }],
        },
      },
    });
    const tok = await mintToken(config, { sub: s1, tid: SUSP.tenantId });
    const p: Person = { id: s1, token: tok };
    const list = ok(await msg('get', '/conversations', p, SUSP)).body.items;
    expect(list).toHaveLength(1);
    const thread = ok(await msg('get', `/conversations/${conv.id}/messages`, p, SUSP)).body.items;
    expect(thread[0].body).toBe('Avant la suspension');
    const send = await msg('post', `/conversations/${conv.id}/messages`, p, SUSP).send({
      body: 'non',
    });
    expect(send.status).toBe(402);
    expect(send.body.code ?? send.body.type).toMatch(/SUBSCRIPTION_SUSPENDED|subscription/i);
  });

  it('a disabled user loses access at once and their sockets are closed', async () => {
    const victim = await person(A, MSG, { name: 'Sena Koudjo' });
    const c = ok(
      await msg('post', '/conversations', victim).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    expect((await msg('get', '/conversations', victim)).status).toBe(200);
    const sock = open(A.host, victim.token);
    await connected(sock);
    const closed = new Promise<string>((r) => sock.once('disconnect', (reason) => r(reason)));
    ok(await call('post', A, mgr.token, `/iam/users/${victim.id}/deactivate`).send({}));
    expect(await closed).toBe('io server disconnect');
    expect((await msg('get', '/conversations', victim)).status).toBe(401);
    expect((await msg('get', `/conversations/${c.id}/messages`, victim)).status).toBe(401);
  });
});

describe('attachments', () => {
  it('refuses unsupported types, content that does not match its type, and oversized files', async () => {
    const up = (buf: Buffer, name: string, type: string) =>
      msg('post', `/conversations/${direct12}/attachments`, u1).attach('file', buf, {
        filename: name,
        contentType: type,
      });
    expect((await up(Buffer.from('hello'), 'a.txt', 'text/plain')).status).toBe(422);
    expect(
      (await up(Buffer.from('MZ-not-an-image'), 'a.exe', 'application/x-msdownload')).status,
    ).toBe(422);
    expect((await up(Buffer.from('this is not a png'), 'a.png', 'image/png')).status).toBe(422);
    const big = Buffer.concat([PNG, Buffer.alloc(5_000_001)]);
    expect((await up(big, 'big.png', 'image/png')).status).toBe(413);
    expect((await msg('post', `/conversations/${direct12}/attachments`, u1)).status).toBe(422);
  });

  it('uploads an image, sends it, serves a signed URL to members only, and nothing once deleted', async () => {
    const file = ok(
      await msg('post', `/conversations/${direct12}/attachments`, u1).attach('file', PNG, {
        filename: 'chambre-12.png',
        contentType: 'image/png',
      }),
      201,
    ).body;
    expect(file.mimeType).toBe('image/png');
    expect(file.name).toBe('chambre-12.png');

    // Another person cannot attach somebody else's upload, nor an unknown file.
    const steal = await msg('post', `/conversations/${direct12}/messages`, u2).send({
      body: 'regarde',
      fileIds: [file.id],
    });
    expect(steal.status).toBe(422);
    expect(
      (
        await msg('post', `/conversations/${direct12}/messages`, u1).send({
          body: 'x',
          fileIds: [crypto.randomUUID()],
        })
      ).status,
    ).toBe(422);

    const sent = ok(
      await msg('post', `/conversations/${direct12}/messages`, u1).send({
        body: '',
        fileIds: [file.id],
      }),
      201,
    ).body;
    expect(sent.attachments).toEqual([
      { id: file.id, name: 'chambre-12.png', mimeType: 'image/png', sizeBytes: PNG.length },
    ]);
    // Sent once only.
    expect(
      (
        await msg('post', `/conversations/${direct12}/messages`, u1).send({
          body: 'bis',
          fileIds: [file.id],
        })
      ).status,
    ).toBe(422);

    const signed = ok(await msg('get', `/attachments/${file.id}/url`, u2)).body;
    expect(signed.url).toContain('expires=300');
    expect((await msg('get', `/attachments/${file.id}/url`, u3)).status).toBe(404);
    expect((await msg('get', `/attachments/${file.id}/url`, bUser, B)).status).toBe(404);

    ok(await msg('delete', `/messages/${sent.id}`, u1));
    expect((await msg('get', `/attachments/${file.id}/url`, u2)).status).toBe(404);
    const thread = ok(await msg('get', `/conversations/${direct12}/messages`, u2)).body.items;
    expect(thread.find((x: { id: string }) => x.id === sent.id).attachments).toEqual([]);
  });

  it('accepts a PDF', async () => {
    const pdf = Buffer.from('%PDF-1.4\n%fake\n');
    const r = ok(
      await msg('post', `/conversations/${direct12}/attachments`, u1).attach('file', pdf, {
        filename: 'menu.pdf',
        contentType: 'application/pdf',
      }),
      201,
    );
    expect(r.body.mimeType).toBe('application/pdf');
  });
});

describe('groups and members', () => {
  let group: string;

  it('creates a group (creator included), and only messaging.manage changes its members', async () => {
    const g = ok(
      await msg('post', '/conversations', u1).send({
        type: 'GROUP',
        title: 'Soirée gala',
        memberIds: [u2.id],
      }),
      201,
    ).body;
    group = g.id;
    expect(g.type).toBe('GROUP');
    expect(g.title).toBe('Soirée gala');
    expect(g.members.map((m: { userId: string }) => m.userId).sort()).toEqual(
      [u1.id, u2.id].sort(),
    );

    expect(
      (await msg('post', `/conversations/${group}/members`, u1).send({ userIds: [u3.id] })).status,
    ).toBe(403);
    // The manager adds themselves through an existing member's group? They must belong to it: 404.
    expect(
      (await msg('post', `/conversations/${group}/members`, mgr).send({ userIds: [u3.id] })).status,
    ).toBe(404);

    const gm = ok(
      await msg('post', '/conversations', mgr).send({
        type: 'GROUP',
        title: 'Direction',
        memberIds: [u1.id],
      }),
      201,
    ).body;
    const added = ok(
      await msg('post', `/conversations/${gm.id}/members`, mgr).send({ userIds: [u3.id] }),
    ).body;
    expect(added.members.map((m: { userId: string }) => m.userId)).toContain(u3.id);
    ok(await msg('get', `/conversations/${gm.id}`, u3));
    const removed = ok(await msg('delete', `/conversations/${gm.id}/members/${u3.id}`, mgr)).body;
    expect(removed.members.map((m: { userId: string }) => m.userId)).not.toContain(u3.id);
    expect((await msg('get', `/conversations/${gm.id}`, u3)).status).toBe(404);
    const renamed = ok(
      await msg('patch', `/conversations/${gm.id}`, mgr).send({ title: 'Direction générale' }),
    ).body;
    expect(renamed.title).toBe('Direction générale');
  });

  it('a direct conversation has exactly two members; unknown or inactive users cannot be added', async () => {
    const gm = ok(
      await msg('post', '/conversations', mgr).send({
        type: 'GROUP',
        title: 'Accueil',
        memberIds: [u2.id],
      }),
      201,
    ).body;
    const dm = ok(
      await msg('post', '/conversations', mgr).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    expect(
      (await msg('post', `/conversations/${dm.id}/members`, mgr).send({ userIds: [u3.id] })).status,
    ).toBe(409);
    expect(
      (
        await msg('post', `/conversations/${gm.id}/members`, mgr).send({
          userIds: [crypto.randomUUID()],
        })
      ).status,
    ).toBe(422);
    void group;
  });
});

describe('department conversations follow the employee files', () => {
  let hk1: Person;
  let hk2: Person;
  let rec1: Person;
  let e1: string;
  let e2: string;
  let deptConv: string;

  it('creates the conversation of a department with its staff, and a manual member stays', async () => {
    const { admin } = env.services;
    hk1 = await person(A, MSG, { name: 'Adjoa Amegavi' });
    hk2 = await person(A, MSG, { name: 'Essi Tchalla' });
    rec1 = await person(A, MSG, { name: 'Komla Sewa' });
    e1 = (
      await admin.employee.create({
        data: {
          tenantId: A.tenantId,
          userId: hk1.id,
          firstName: 'Adjoa',
          lastName: 'Amegavi',
          departmentId: hkDept,
        },
      })
    ).id;
    e2 = (
      await admin.employee.create({
        data: {
          tenantId: A.tenantId,
          userId: hk2.id,
          firstName: 'Essi',
          lastName: 'Tchalla',
          departmentId: hkDept,
        },
      })
    ).id;
    await admin.employee.create({
      data: {
        tenantId: A.tenantId,
        userId: rec1.id,
        firstName: 'Komla',
        lastName: 'Sewa',
        departmentId: recDept,
      },
    });
    await runWithTenant(A.tenantId, () =>
      syncDepartmentConversations(
        { services: env.services, db: env.services.db, tenantId: A.tenantId },
        [hkDept, recDept],
      ),
    );
    const list = ok(await msg('get', '/conversations', hk1)).body.items;
    const hk = list.find((c: { type: string }) => c.type === 'DEPARTMENT');
    expect(hk.title).toBe('Ménage');
    expect(hk.department.code).toBe('HK');
    deptConv = hk.id;
    expect(hk.members.map((m: { userId: string }) => m.userId).sort()).toEqual(
      [hk1.id, hk2.id].sort(),
    );
    // Reception staff do not see the housekeeping conversation.
    expect((await msg('get', `/conversations/${deptConv}`, rec1)).status).toBe(404);
    // Idempotent.
    await runWithTenant(A.tenantId, () =>
      syncDepartmentConversations(
        { services: env.services, db: env.services.db, tenantId: A.tenantId },
        [hkDept],
      ),
    );
    expect(
      await env.services.admin.conversation.count({ where: { uniqueKey: `p:${hkDept}` } }),
    ).toBe(1);
    expect(
      await env.services.admin.conversationMember.count({ where: { conversationId: deptConv } }),
    ).toBe(2);
  });

  it('moving an employee to another department moves their membership (HR API)', async () => {
    ok(
      await msg('post', `/conversations/${deptConv}/messages`, hk1).send({
        body: 'Chambres 12 à 20 prêtes',
      }),
      201,
    );
    ok(await call('patch', A, mgr.token, `/hr/employees/${e2}`).send({ departmentId: recDept }));
    // hk2 is out of housekeeping, in reception.
    expect((await msg('get', `/conversations/${deptConv}`, hk2)).status).toBe(404);
    const recList = ok(await msg('get', '/conversations', hk2)).body.items;
    const recConv = recList.find((c: { type: string }) => c.type === 'DEPARTMENT');
    expect(recConv.title).toBe('Réception');
    expect(recConv.members.map((m: { userId: string }) => m.userId).sort()).toEqual(
      [hk2.id, rec1.id].sort(),
    );
    // The people who stayed keep the history.
    const thread = ok(await msg('get', `/conversations/${deptConv}/messages`, hk1)).body.items;
    expect(thread.map((m: { body: string }) => m.body)).toContain('Chambres 12 à 20 prêtes');
  });

  it('deactivating the employee file or the account removes the membership; a manual member is kept', async () => {
    const owner = await person(A, MSG, { name: 'Propriétaire' });
    ok(
      await msg('post', `/conversations/${deptConv}/members`, hk1).send({ userIds: [owner.id] }),
      403,
    );
    // mgr (manage) is not a member: add the owner through a member with manage rights.
    const { admin } = env.services;
    await admin.conversationMember.create({
      data: { tenantId: A.tenantId, conversationId: deptConv, userId: mgr.id },
    });
    ok(await msg('post', `/conversations/${deptConv}/members`, mgr).send({ userIds: [owner.id] }));
    expect((await msg('get', `/conversations/${deptConv}`, owner)).status).toBe(200);
    // Department members cannot be removed by hand.
    expect((await msg('delete', `/conversations/${deptConv}/members/${hk1.id}`, mgr)).status).toBe(
      409,
    );

    ok(await call('delete', A, mgr.token, `/hr/employees/${e1}`));
    expect((await msg('get', `/conversations/${deptConv}`, hk1)).status).toBe(404);
    // The manual member (owner) is still there; nobody else is left from the department.
    const members = await admin.conversationMember.findMany({
      where: { conversationId: deptConv },
    });
    expect(members.map((m) => m.userId).sort()).toEqual([mgr.id, owner.id].sort());
  });

  it('the conversation list repairs a missed sync for the caller', async () => {
    const late = await person(A, MSG, { name: 'Kafui Mensah' });
    await env.services.admin.employee.create({
      data: {
        tenantId: A.tenantId,
        userId: late.id,
        firstName: 'Kafui',
        lastName: 'Mensah',
        departmentId: hkDept,
      },
    });
    const list = ok(await msg('get', '/conversations', late)).body.items;
    expect(
      list.some(
        (c: { type: string; title: string }) => c.type === 'DEPARTMENT' && c.title === 'Ménage',
      ),
    ).toBe(true);
    void e1;
  });
});

describe('mentions and the notification centre', () => {
  it('a mention notifies the person (bell), never the author, and only members can be mentioned', async () => {
    const before = await env.services.admin.notification.count({
      where: { userId: u2.id, type: 'messaging.mention' },
    });
    const m = ok(
      await msg('post', `/conversations/${direct12}/messages`, u1).send({
        body: '@Kossi Agbodjan peux-tu valider ?',
        mentionIds: [u2.id, u1.id],
      }),
      201,
    ).body;
    expect(m.mentionIds).toEqual([u2.id]);
    const rows = await env.services.admin.notification.findMany({
      where: { userId: u2.id, type: 'messaging.mention' },
    });
    expect(rows).toHaveLength(before + 1);
    const last = rows.at(-1)!;
    expect(last.link).toBe(`/messages?c=${direct12}`);
    expect(last.body).toContain('peux-tu valider');
    expect(
      await env.services.admin.notification.count({
        where: { userId: u1.id, type: 'messaging.mention' },
      }),
    ).toBe(0);
    // Not a member of the conversation: refused.
    const r = await msg('post', `/conversations/${direct12}/messages`, u1).send({
      body: '@Yao',
      mentionIds: [u3.id],
    });
    expect(r.status).toBe(422);
    // The notification event is relayed to the user's room.
    const ev = await env.services.admin.outboxEvent.count({
      where: { tenantId: A.tenantId, type: 'notification.created' },
    });
    expect(ev).toBeGreaterThan(0);
  });

  it('a mention is not created when the person switched that type off for the bell', async () => {
    const quiet = await person(A, MSG, { name: 'Abla Johnson' });
    ok(
      await bell('put', '/preferences', quiet).send({
        items: [{ type: 'messaging.mention', channels: [] }],
      }),
    );
    const c = ok(
      await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: quiet.id }),
      201,
    ).body;
    ok(
      await msg('post', `/conversations/${c.id}/messages`, u1).send({
        body: '@Abla coucou',
        mentionIds: [quiet.id],
      }),
      201,
    );
    expect(await env.services.admin.notification.count({ where: { userId: quiet.id } })).toBe(0);
  });

  it('lists the bell, counts unread, marks one then all as read, and hides other people’s notices', async () => {
    const { admin } = env.services;
    const p = await person(A, MSG);
    const other = await person(A, MSG);
    for (const n of [1, 2, 3])
      await admin.notification.create({
        data: {
          tenantId: A.tenantId,
          userId: p.id,
          type: 'tasks.assigned',
          title: `Tâche ${n}`,
          link: '/tasks',
        },
      });
    const foreign = await admin.notification.create({
      data: {
        tenantId: A.tenantId,
        userId: other.id,
        type: 'tasks.assigned',
        title: 'Pas pour vous',
      },
    });
    const first = ok(await bell('get', '', p).query({ limit: 2 })).body;
    expect(first.items).toHaveLength(2);
    expect(first.unread).toBe(3);
    expect(first.nextCursor).toBeTruthy();
    expect(first.items[0].title).toBe('Tâche 3');
    const second = ok(await bell('get', '', p).query({ limit: 2, cursor: first.nextCursor })).body;
    expect(second.items.map((n: { title: string }) => n.title)).toEqual(['Tâche 1']);

    expect(ok(await bell('get', '/unread-count', p)).body.unread).toBe(3);
    const r1 = ok(await bell('post', `/${first.items[0].id}/read`, p).send({})).body;
    expect(r1.unread).toBe(2);
    const unreadOnly = ok(await bell('get', '', p).query({ unread: 'true' })).body.items;
    expect(unreadOnly).toHaveLength(2);
    expect((await bell('post', `/${foreign.id}/read`, p).send({})).status).toBe(404);
    expect(ok(await bell('post', '/read-all', p).send({})).body.unread).toBe(0);
    expect(ok(await bell('get', '/unread-count', p)).body.unread).toBe(0);
    // Nothing of another tenant.
    expect((await bell('post', `/${foreign.id}/read`, bUser, B).send({})).status).toBe(404);
    expect(await admin.notification.findUniqueOrThrow({ where: { id: foreign.id } })).toMatchObject(
      {
        readAt: null,
      },
    );
  });

  it('preferences: defaults to the bell, saved per type, unknown type and SMS without provider refused', async () => {
    const p = await person(A, MSG);
    const prefs = ok(await bell('get', '/preferences', p)).body;
    expect(prefs.channels).toEqual({ in_app: true, email: true, sms: false });
    const t = prefs.items.find((i: { type: string }) => i.type === 'tasks.assigned');
    expect(t.channels).toEqual(['in_app']);
    expect(prefs.items.map((i: { type: string }) => i.type)).toContain('messaging.mention');

    const saved = ok(
      await bell('put', '/preferences', p).send({
        items: [{ type: 'tasks.assigned', channels: ['in_app', 'email'] }],
      }),
    ).body;
    expect(saved.items.find((i: { type: string }) => i.type === 'tasks.assigned').channels).toEqual(
      ['in_app', 'email'],
    );
    expect(
      (
        await bell('put', '/preferences', p).send({
          items: [{ type: 'bogus.type', channels: ['in_app'] }],
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await bell('put', '/preferences', p).send({
          items: [{ type: 'tasks.assigned', channels: ['sms'] }],
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await bell('put', '/preferences', p).send({
          items: [{ type: 'tasks.assigned', channels: ['fax'] }],
        })
      ).status,
    ).toBe(422);
  });

  it('producers honour the preferences: bell off creates nothing, e-mail opt-in queues the copy', async () => {
    const { admin, db } = env.services;
    const p = await person(A, MSG);
    await admin.notificationPreference.createMany({
      data: [
        { tenantId: A.tenantId, userId: p.id, type: 'tasks.assigned', channels: [] },
        {
          tenantId: A.tenantId,
          userId: p.id,
          type: 'hr.leave_decided',
          channels: ['in_app', 'email'],
        },
      ],
    });
    const notices = ['tasks.assigned', 'hr.leave_decided', 'tasks.commented'].map((type) => ({
      tenantId: A.tenantId,
      userId: p.id,
      type,
      title: `Avis ${type}`,
    }));
    await runWithTenant(A.tenantId, () => db.$transaction((tx) => createNotices(tx, notices)));
    const rows = await admin.notification.findMany({ where: { userId: p.id } });
    expect(rows.map((r) => r.type).sort()).toEqual(['hr.leave_decided', 'tasks.commented']);
    const external = await admin.outboxEvent.findMany({
      where: { tenantId: A.tenantId, type: 'notification.external' },
    });
    const mine = external.filter((e) => (e.payload as { userId?: string }).userId === p.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.payload).toMatchObject({ type: 'hr.leave_decided', channels: ['email'] });
  });
});

describe('real time (Socket.io)', () => {
  it('delivers messages to the members of a conversation only, joined by the server', async () => {
    const c = ok(
      await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    const s1 = open(A.host, u1.token);
    const s2 = open(A.host, u2.token);
    const s3 = open(A.host, u3.token);
    await Promise.all([connected(s1), connected(s2), connected(s3)]);
    const got: Record<string, unknown[]> = { s1: [], s2: [], s3: [] };
    s1.on('message.created', (d) => got.s1!.push(d));
    s2.on('message.created', (d) => got.s2!.push(d));
    s3.on('message.created', (d) => got.s3!.push(d));
    // A client cannot join a conversation room, whatever it emits.
    s3.emit('join', `t:${A.tenantId}:c:${c.id}`);
    s3.emit('join-room', c.id);
    await sleep(50);

    ok(await msg('post', `/conversations/${c.id}/messages`, u1).send({ body: 'en direct' }), 201);
    for (let i = 0; i < 50 && (got.s1!.length < 1 || got.s2!.length < 1); i++) await sleep(20);
    await sleep(100);
    expect(got.s1).toHaveLength(1);
    expect(got.s2).toHaveLength(1);
    expect(got.s3).toHaveLength(0);
    expect(got.s2![0]).toMatchObject({ body: 'en direct', conversationId: c.id });
  });

  it('typing: relayed to the other members, refused for a non-member', async () => {
    const c = ok(
      await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    const s1 = open(A.host, u1.token);
    const s2 = open(A.host, u2.token);
    const s3 = open(A.host, u3.token);
    await Promise.all([connected(s1), connected(s2), connected(s3)]);
    const got: Record<string, unknown[]> = { s1: [], s2: [], s3: [] };
    s1.on('conversation.typing', (d) => got.s1!.push(d));
    s2.on('conversation.typing', (d) => got.s2!.push(d));
    s3.on('conversation.typing', (d) => got.s3!.push(d));

    const ack = (s: Socket, id: string) =>
      new Promise<{ ok: boolean; code?: string }>((resolve) =>
        s.emit('typing', { conversationId: id }, resolve),
      );
    expect(await ack(s1, c.id)).toEqual({ ok: true });
    expect(await ack(s3, c.id)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await ack(s3, 'not-a-uuid')).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    await sleep(150);
    expect(got.s2).toEqual([{ conversationId: c.id, userId: u1.id }]);
    expect(got.s1).toHaveLength(0);
    expect(got.s3).toHaveLength(0);
  });

  it('adding and removing a member moves their live sockets in and out of the room', async () => {
    const g = ok(
      await msg('post', '/conversations', mgr).send({
        type: 'GROUP',
        title: 'Live',
        memberIds: [u1.id],
      }),
      201,
    ).body;
    const s3 = open(A.host, u3.token);
    await connected(s3);
    const got: unknown[] = [];
    s3.on('message.created', (d) => got.push(d));
    ok(await msg('post', `/conversations/${g.id}/messages`, mgr).send({ body: 'avant' }), 201);
    await sleep(150);
    expect(got).toHaveLength(0);

    ok(await msg('post', `/conversations/${g.id}/members`, mgr).send({ userIds: [u3.id] }));
    await sleep(100);
    ok(await msg('post', `/conversations/${g.id}/messages`, mgr).send({ body: 'bienvenue' }), 201);
    for (let i = 0; i < 50 && !got.length; i++) await sleep(20);
    expect(got).toHaveLength(1);

    ok(await msg('delete', `/conversations/${g.id}/members/${u3.id}`, mgr));
    await sleep(100);
    ok(await msg('post', `/conversations/${g.id}/messages`, mgr).send({ body: 'après' }), 201);
    await sleep(200);
    expect(got).toHaveLength(1);
  });

  it('read receipts and deletions are pushed to the conversation', async () => {
    const c = ok(
      await msg('post', '/conversations', u1).send({ type: 'DIRECT', userId: u2.id }),
      201,
    ).body;
    const s1 = open(A.host, u1.token);
    await connected(s1);
    const reads: unknown[] = [];
    const deleted: unknown[] = [];
    s1.on('conversation.read', (d) => reads.push(d));
    s1.on('message.deleted', (d) => deleted.push(d));
    const m = ok(
      await msg('post', `/conversations/${c.id}/messages`, u1).send({ body: 'lu ?' }),
      201,
    ).body;
    ok(await msg('post', `/conversations/${c.id}/read`, u2).send({}));
    ok(await msg('delete', `/messages/${m.id}`, u1));
    for (let i = 0; i < 50 && (!reads.length || !deleted.length); i++) await sleep(20);
    expect(reads[0]).toMatchObject({ conversationId: c.id, userId: u2.id });
    expect(deleted[0]).toMatchObject({ id: m.id, deleted: true, body: null });
  });
});
