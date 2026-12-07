import type { TenantStorage } from '../../lib/storage.js';
import { TenantStorage as S3Storage } from '../../lib/storage.js';
import { invalid } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { isServable, queueFileScan } from '../security/file-scan.js';

/** Photos of maintenance requests and found items go through the tenant storage helper. */
type Storage = Pick<TenantStorage, 'put' | 'signedUrl' | 'delete'>;

let factory: (ctx: RCtx) => Storage = (ctx) => S3Storage.fromConfig(ctx.services.config);
/** Test seam: replaces the S3-backed storage. */
export function setOpsStorage(f: ((ctx: RCtx) => Storage) | null): void {
  factory = f ?? ((ctx) => S3Storage.fromConfig(ctx.services.config));
}

export const MAX_PHOTOS = 8;
export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

/** Stores an image under `folder` (`maintenance/{id}`, `lost-found/{id}`) and records its `files` row. */
export async function storeImage(
  ctx: RCtx,
  folder: string,
  file: UploadedFile,
): Promise<{ fileId: string; url: string | null; scanStatus: string }> {
  if (!(IMAGE_MIME_TYPES as readonly string[]).includes(file.mimetype))
    throw invalid('file', 'Unsupported file type', 'invalid_type');
  const ext =
    file.mimetype === 'image/png' ? 'png' : file.mimetype === 'image/webp' ? 'webp' : 'jpg';
  const storage = factory(ctx);
  const { key, size } = await storage.put({
    key: `${folder}/${crypto.randomUUID()}.${ext}`,
    body: file.buffer,
    contentType: file.mimetype,
  });
  const f = await ctx.db.file.create({
    data: {
      tenantId: ctx.tenantId,
      key,
      originalName: file.originalname.slice(0, 200),
      mime: file.mimetype,
      size: BigInt(size),
      scanStatus: 'PENDING',
      createdBy: ctx.actorId,
    },
  });
  await queueFileScan(ctx.services, f.id);
  // Antivirus (doc 05 §6): no URL until the photo is CLEAN.
  return {
    fileId: f.id,
    url: (await isServable(ctx.services, f)) ? await storage.signedUrl(key) : null,
    scanStatus: f.scanStatus,
  };
}

export async function signedPhotos(ctx: RCtx, ids: readonly string[]) {
  if (!ids.length) return [];
  const files = await ctx.db.file.findMany({ where: { id: { in: [...ids] } } });
  const byId = new Map(files.map((f) => [f.id, f]));
  const storage = factory(ctx);
  const out: { fileId: string; url: string | null; scanStatus: string }[] = [];
  for (const id of ids) {
    const f = byId.get(id);
    if (!f) continue;
    const ok = await isServable(ctx.services, f);
    out.push({
      fileId: id,
      url: ok ? await storage.signedUrl(f.key) : null,
      scanStatus: f.scanStatus,
    });
  }
  return out;
}

export async function deleteImage(ctx: RCtx, fileId: string): Promise<void> {
  const f = await ctx.db.file.findUnique({ where: { id: fileId } });
  if (!f) return;
  await factory(ctx).delete(f.key);
  await ctx.db.file.delete({ where: { id: fileId } });
}
