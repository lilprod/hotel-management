/**
 * Demo internal messaging and notification centre (L10b): for every demo tenant, the conversations
 * of the departments (Réception, Ménage, Restaurant, Spa, Maintenance) with the staff of the HR
 * seed (the demo owner is added by hand to each of them), a few direct conversations, messages of
 * the last hours relative to `seedToday()`, a few unread messages for the owner, two attachments,
 * and the bell of the owner (read and unread notices).
 *
 * The people are the accounts of the employees seeded by the HR / analytics seeds (Togolese names,
 * fictional). Idempotent and deterministic: ids derive from natural keys, message dates follow the
 * seed day, nothing is random. Must run after the HR and analytics seeds (accounts of the staff).
 */
import type { AdminClient } from '../src/index.js';
import { seedId, seedToday, silentLog, type Logger } from './common.js';
import { demoIds } from './demo-common.js';

interface Line {
  /** Sender: `Prénom Nom` of the employee, or `owner`. */
  who: string;
  text: string;
  /** Local time (Africa/Lome = UTC) of the day; days < 0 are before today. */
  at: string;
  day?: number;
  file?: { name: string; mime: string; size: number };
}

interface DeptSpec {
  code: string;
  /** Messages the owner has not read yet (the last ones, from other people). */
  ownerUnread: number;
  lines: Line[];
}

const DEPARTMENTS: DeptSpec[] = [
  {
    code: 'HEB',
    ownerUnread: 0,
    lines: [
      {
        who: 'Yao Lawson',
        day: -1,
        at: '22:40',
        text: 'Nuit calme. Arrivée tardive du client de la 118, enregistré à 22h15.',
      },
      {
        who: 'Afi Kpodar',
        at: '06:05',
        text: 'Bonjour à tous. 7 arrivées prévues aujourd’hui, dont 2 en groupe pour la conférence.',
      },
      {
        who: 'Kossi Agbodjan',
        at: '06:20',
        text: 'Merci Afi. Priorité aux chambres calmes pour les groupes, demandez au ménage de vérifier le 2e étage en premier.',
      },
      {
        who: 'owner',
        at: '07:10',
        text: 'Je passe en réunion jusqu’à 9h. Appelez-moi pour toute demande de surclassement.',
      },
      {
        who: 'Afi Kpodar',
        at: '07:35',
        text: 'Bien reçu. Le petit-déjeuner du groupe est confirmé pour 7h30 au restaurant.',
      },
    ],
  },
  {
    code: 'HK',
    ownerUnread: 2,
    lines: [
      {
        who: 'Adjoa Amegavi',
        day: -1,
        at: '17:30',
        text: 'Linge de la buanderie reçu, 42 draps et 60 serviettes. Rien de manquant.',
      },
      {
        who: 'Essi Tchalla',
        at: '07:20',
        text: 'Étage 1 commencé. La 104 est en départ tardif, je la fais en dernier.',
      },
      {
        who: 'Adjoa Amegavi',
        at: '07:45',
        text: 'Parfait. Komla, tu prends l’étage 2 : les groupes arrivent cet après-midi.',
      },
      {
        who: 'Komla Sewa',
        at: '08:05',
        text: 'Compris Adjoa. Il me manque des produits pour les salles de bains au chariot 2.',
      },
      {
        who: 'Adjoa Amegavi',
        at: '08:12',
        text: 'Je descends au stock, je te les apporte dans 10 minutes.',
      },
      {
        who: 'Adjoa Amegavi',
        at: '08:40',
        text: 'Planning de la semaine, merci de le confirmer avant midi.',
        file: { name: 'planning-menage-semaine.pdf', mime: 'application/pdf', size: 184_320 },
      },
    ],
  },
  {
    code: 'RES',
    ownerUnread: 1,
    lines: [
      {
        who: 'Koffi Amouzou',
        day: -1,
        at: '21:50',
        text: 'Service du soir terminé, 46 couverts. Caisse bouclée avec Sena.',
      },
      {
        who: 'Sena Koudjo',
        at: '09:15',
        text: 'Il nous reste 3 poissons braisés pour le déjeuner. Je préviens la cuisine pour un réapprovisionnement.',
      },
      {
        who: 'Abla Johnson',
        at: '09:30',
        text: 'Le groupe de la conférence réserve 25 couverts à 12h45, menu fixe.',
      },
      {
        who: 'Koffi Amouzou',
        at: '09:42',
        text: 'Je mets en place la salle en conséquence. Peut-on avoir 2 serveurs en renfort ?',
      },
    ],
  },
  {
    code: 'SPA',
    ownerUnread: 0,
    lines: [
      {
        who: 'Akossiwa Ahadji',
        day: -1,
        at: '18:20',
        text: 'Journée complète hier, merci à tous. Huiles de karité à recommander.',
      },
      {
        who: 'Kafui Mensah',
        at: '08:30',
        text: 'Cabine 2 prête. Premier soin à 10h : massage relaxant de 60 minutes.',
      },
      {
        who: 'Elom Adjévi',
        at: '08:50',
        text: 'Je prends le gommage de 11h30. Quelqu’un peut préparer les serviettes chaudes ?',
      },
      {
        who: 'owner',
        at: '09:05',
        text: 'Belle journée à vous. Pensez à proposer le forfait détente aux clients du groupe.',
      },
    ],
  },
  {
    code: 'MAINT',
    ownerUnread: 3,
    lines: [
      {
        who: 'Edem Gbadamassi',
        day: -1,
        at: '16:45',
        text: 'Climatisation de la 207 réparée, test concluant pendant 1 heure.',
      },
      {
        who: 'Selom Atayi',
        at: '07:50',
        text: 'Fuite sous le lavabo de la 214, je ferme l’arrivée d’eau et je passe.',
      },
      {
        who: 'Edem Gbadamassi',
        at: '08:10',
        text: 'Photo de la fuite, le joint est à changer.',
        file: { name: 'fuite-chambre-214.jpg', mime: 'image/jpeg', size: 428_900 },
      },
      {
        who: 'Selom Atayi',
        at: '08:35',
        text: 'Joint changé, plus de fuite. La chambre peut être remise à la vente.',
      },
      {
        who: 'Edem Gbadamassi',
        at: '09:00',
        text: 'Il faut aussi vérifier le groupe électrogène avant la conférence de cet après-midi.',
      },
    ],
  },
];

interface DirectSpec {
  a: string;
  b: string;
  ownerUnread?: number;
  lines: Line[];
}

const DIRECTS: DirectSpec[] = [
  {
    a: 'owner',
    b: 'Afi Kpodar',
    ownerUnread: 1,
    lines: [
      {
        who: 'owner',
        day: -1,
        at: '18:00',
        text: 'Afi, peux-tu préparer la liste des arrivées de demain pour 6h ?',
      },
      {
        who: 'Afi Kpodar',
        day: -1,
        at: '18:12',
        text: 'Oui, je la prépare ce soir et je la mets dans le dossier de la réception.',
      },
      {
        who: 'Afi Kpodar',
        at: '07:50',
        text: 'La liste est prête. Le client de la 301 demande un lit bébé, je l’ai noté.',
      },
    ],
  },
  {
    a: 'owner',
    b: 'Adjoa Amegavi',
    lines: [
      {
        who: 'Adjoa Amegavi',
        at: '06:50',
        text: 'Bonjour, pouvez-vous valider l’achat de produits d’entretien ? Devis joint à la gouvernante.',
      },
      { who: 'owner', at: '07:25', text: 'Validé, merci Adjoa. Faites livrer avant jeudi.' },
    ],
  },
  {
    a: 'Adjoa Amegavi',
    b: 'Edem Gbadamassi',
    lines: [
      {
        who: 'Adjoa Amegavi',
        at: '08:20',
        text: 'Edem, la 214 est libre pour la réparation ? Les clients partent à 10h.',
      },
      {
        who: 'Edem Gbadamassi',
        at: '08:25',
        text: 'Oui, Selom y est déjà. Je te préviens dès que c’est fini.',
      },
    ],
  },
  {
    a: 'Afi Kpodar',
    b: 'Koffi Amouzou',
    lines: [
      {
        who: 'Afi Kpodar',
        at: '09:10',
        text: 'Koffi, le groupe de la conférence prendra un café d’accueil à 8h demain, tu peux prévoir ?',
      },
      { who: 'Koffi Amouzou', at: '09:20', text: 'C’est noté, je prépare le buffet dès 7h30.' },
    ],
  },
];

interface NoticeSpec {
  type: string;
  title: string;
  body?: string;
  link: string;
  /** Minutes before the seed run. */
  ago: number;
  read?: boolean;
}

const NOTICES: NoticeSpec[] = [
  {
    type: 'maintenance.urgent',
    title: 'Fuite sous le lavabo (214)',
    link: '/maintenance',
    ago: 150,
    read: false,
  },
  {
    type: 'messaging.mention',
    title: 'Adjoa Amegavi vous a mentionné dans Ménage',
    body: 'Planning de la semaine, merci de le confirmer avant midi.',
    link: '/messages',
    ago: 4 * 60,
    read: false,
  },
  {
    type: 'portal.booking_created',
    title: 'Réservation en ligne à traiter',
    body: 'Une réservation du site attend la confirmation de la réception.',
    link: '/portal',
    ago: 6 * 60,
    read: false,
  },
  {
    type: 'hr.leave_requested',
    title: 'Demande de congé à valider',
    body: 'Essi Tchalla demande 3 jours de congé annuel.',
    link: '/staff',
    ago: 20 * 60,
    read: true,
  },
  {
    type: 'tasks.assigned',
    title: 'Nouvelle tâche : vérifier le groupe électrogène',
    link: '/tasks',
    ago: 26 * 60,
    read: true,
  },
];

const HHMM = /^(\d{2}):(\d{2})$/;

/** Date of a line: today (or `day` days before) at the local time, never in the future. */
function when(today: Date, line: Pick<Line, 'at' | 'day'>, now: number): Date {
  const m = HHMM.exec(line.at)!;
  let t =
    today.getTime() + (line.day ?? 0) * 86_400_000 + (Number(m[1]) * 60 + Number(m[2])) * 60_000;
  // A seed run early in the day: today's later lines move to the evening before.
  while (t > now - 60_000) t -= 86_400_000;
  return new Date(t);
}

export async function seedDemoMessaging(
  admin: AdminClient,
  options: { log?: Logger } = {},
): Promise<{ conversations: number; messages: number; notifications: number }> {
  const log = options.log ?? silentLog;
  const out = { conversations: 0, messages: 0, notifications: 0 };
  const today = seedToday();
  const now = Date.now();

  for (const slug of ['hotel-2-fevrier', 'jess-hotel', 'collines-vertes']) {
    const tenantId = demoIds.tenant(slug);
    const propertyId = demoIds.property(slug);
    const tenant = await admin.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) continue;

    const owner = await admin.user.findFirst({
      where: { tenantId, email: `owner@${slug}.example.invalid` },
      select: { id: true },
    });
    const employees = await admin.employee.findMany({
      where: { tenantId, deletedAt: null, userId: { not: null } },
      select: { userId: true, firstName: true, lastName: true, departmentId: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const departments = await admin.department.findMany({
      where: { tenantId, propertyId },
      select: { id: true, code: true },
    });
    const userByName = new Map<string, string>();
    for (const e of employees) userByName.set(`${e.firstName} ${e.lastName}`, e.userId!);
    if (owner) userByName.set('owner', owner.id);
    // Kpalimé has no HR file: its housekeeping agent account talks to the owner.
    const agent = await admin.user.findFirst({
      where: { tenantId, email: `menage@${slug}.example.invalid` },
      select: { id: true },
    });

    const writeConversation = async (
      key: string,
      data: {
        type: 'DIRECT' | 'DEPARTMENT';
        uniqueKey: string;
        departmentId?: string;
        propertyId?: string;
        createdBy?: string;
      },
      members: { userId: string; auto: boolean }[],
      lines: Line[],
      ownerUnread: number,
    ) => {
      const id = seedId(`conversation:${slug}:${key}`);
      const resolved = lines
        .map((l) => ({ l, sender: userByName.get(l.who), at: when(today, l, now) }))
        .filter((x): x is { l: Line; sender: string; at: Date } => !!x.sender)
        .sort((a, b) => a.at.getTime() - b.at.getTime());
      if (!resolved.length) return;
      const lastAt = resolved[resolved.length - 1]!.at;
      await admin.conversation.upsert({
        where: { id },
        create: { id, tenantId, ...data, lastMessageAt: lastAt },
        update: { lastMessageAt: lastAt },
      });

      for (const [i, r] of resolved.entries()) {
        const msgId = seedId(`message:${slug}:${key}:${i}`);
        let fileIds: string[] = [];
        if (r.l.file) {
          const fileId = seedId(`file:${slug}:${key}:${i}`);
          const fileKey = `t/${tenantId}/messaging/${id}/seed-${i}-${r.l.file.name}`;
          await admin.file.upsert({
            where: { id: fileId },
            create: {
              id: fileId,
              tenantId,
              key: fileKey,
              originalName: r.l.file.name,
              mime: r.l.file.mime,
              size: BigInt(r.l.file.size),
              scanStatus: 'CLEAN',
              createdBy: r.sender,
            },
            update: {},
          });
          fileIds = [fileId];
        }
        await admin.message.upsert({
          where: { id: msgId },
          create: {
            id: msgId,
            tenantId,
            conversationId: id,
            senderId: r.sender,
            body: r.l.text,
            fileIds,
            createdAt: r.at,
          },
          update: { body: r.l.text, createdAt: r.at, fileIds },
        });
        out.messages += 1;
      }

      // Read marks: everybody has read everything, except the owner's last `ownerUnread`
      // messages written by other people.
      const fromOthers = resolved.filter((r) => r.sender !== owner?.id);
      const firstUnread = ownerUnread > 0 ? fromOthers[fromOthers.length - ownerUnread] : undefined;
      for (const m of members) {
        const isOwner = m.userId === owner?.id;
        const lastReadAt =
          isOwner && firstUnread ? new Date(firstUnread.at.getTime() - 1000) : lastAt;
        await admin.conversationMember.upsert({
          where: { conversationId_userId: { conversationId: id, userId: m.userId } },
          create: {
            id: seedId(`conversation-member:${slug}:${key}:${m.userId}`),
            tenantId,
            conversationId: id,
            userId: m.userId,
            auto: m.auto,
            lastReadAt,
          },
          update: { auto: m.auto, lastReadAt },
        });
      }
      out.conversations += 1;
    };

    // Department conversations: the staff of the department, plus the owner added by hand.
    for (const spec of DEPARTMENTS) {
      const dept = departments.find((d) => d.code === spec.code);
      if (!dept) continue;
      const staff = employees.filter((e) => e.departmentId === dept.id).map((e) => e.userId!);
      if (!staff.length) continue;
      const members = staff.map((userId) => ({ userId, auto: true }));
      if (owner && !staff.includes(owner.id)) members.push({ userId: owner.id, auto: false });
      await writeConversation(
        `dept:${spec.code}`,
        {
          type: 'DEPARTMENT',
          uniqueKey: `p:${dept.id}`,
          departmentId: dept.id,
          propertyId,
        },
        members,
        spec.lines,
        spec.ownerUnread,
      );
    }

    // Direct conversations.
    const directs = employees.length
      ? DIRECTS
      : agent && owner
        ? [
            {
              a: 'owner',
              b: 'agent',
              ownerUnread: 1,
              lines: [
                {
                  who: 'owner',
                  at: '07:00',
                  text: 'Bonjour, merci de commencer par les chambres en départ.',
                },
                {
                  who: 'agent',
                  at: '07:40',
                  text: 'Bien reçu, j’ai terminé les 3 premières chambres du couloir.',
                },
              ],
            },
          ]
        : [];
    if (agent) userByName.set('agent', agent.id);
    for (const [i, d] of directs.entries()) {
      const a = userByName.get(d.a);
      const b = userByName.get(d.b);
      if (!a || !b || a === b) continue;
      await writeConversation(
        `direct:${i}`,
        { type: 'DIRECT', uniqueKey: `d:${[a, b].sort().join(':')}`, createdBy: a },
        [
          { userId: a, auto: false },
          { userId: b, auto: false },
        ],
        d.lines,
        d.ownerUnread ?? 0,
      );
    }

    // Bell of the owner.
    if (owner) {
      for (const [i, n] of NOTICES.entries()) {
        const createdAt = new Date(now - (n.ago + 5) * 60_000);
        const id = seedId(`notification:${slug}:${i}`);
        await admin.notification.upsert({
          where: { id },
          create: {
            id,
            tenantId,
            userId: owner.id,
            type: n.type,
            title: n.title,
            body: n.body ?? null,
            link: n.link,
            readAt: n.read ? new Date(createdAt.getTime() + 30 * 60_000) : null,
            createdAt,
          },
          update: {
            createdAt,
            readAt: n.read ? new Date(createdAt.getTime() + 30 * 60_000) : null,
          },
        });
        out.notifications += 1;
      }
    }
    log(`messaging: ${slug} ready`);
  }
  return out;
}
