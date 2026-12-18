import 'server-only';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { Runtime } from '@/lib/runtime';
import type { RemoteMessage } from '@/lib/backend/types';
import { errCode } from '@/lib/runtime';
import { log } from '@/lib/log';

/**
 * The archive, off by default (INBOX_ARCHIVE_ATTACHMENTS=false). Received files
 * expire 72 h after iSnap records them; with the flag on, each file of a
 * message.received is copied into INBOX_DATA_DIR/files/ at once, and the files
 * route serves the copy afterwards. Copying files is copying personal data:
 * the copies follow INBOX_RETENTION_DAYS.
 */
export async function archiveReceived(rt: Runtime, message: RemoteMessage): Promise<void> {
  if (!rt.env.archiveAttachments || !rt.env.dataDir) return;
  const dir = join(rt.env.dataDir, 'files');
  await mkdir(dir, { recursive: true });
  for (const a of message.attachments ?? []) {
    if (!/^att_[A-Za-z0-9]+$/.test(a.id) || rt.store.archivedFile(a.id)) continue;
    const path = join(dir, a.id);
    try {
      const file = await rt.backend.openFile(a.id);
      await pipeline(Readable.fromWeb(file.body as unknown as NodeReadableStream), createWriteStream(path, { mode: 0o600 }));
      rt.store.saveArchivedFile(a.id, path, file.contentType, file.filename, (await stat(path)).size);
    } catch (err) {
      await unlink(path).catch(() => undefined);
      log.warn('file archive failed', { attachment_id: a.id, code: errCode(err) });
    }
  }
}

/** Removes archived copies older than the retention cut-off. */
export async function purgeArchived(rt: Runtime, olderThanIso: string): Promise<number> {
  const rows = rt.store.db.prepare('SELECT attachment_id, path FROM archived_files WHERE archived_at < ?').all(olderThanIso) as { attachment_id: string; path: string }[];
  for (const r of rows) {
    await unlink(r.path).catch(() => undefined);
    rt.store.db.prepare('DELETE FROM archived_files WHERE attachment_id = ?').run(r.attachment_id);
  }
  return rows.length;
}
