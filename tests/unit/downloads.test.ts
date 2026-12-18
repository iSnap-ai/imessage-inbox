import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/files/[id]/route';
import { IsnapBackend } from '@/lib/backend/isnap/backend';
import { getRuntime } from '@/lib/runtime';
import { archiveReceived } from '@/lib/sync/archive';
import type { RemoteMessage } from '@/lib/backend/types';
import { fakeIsnap, ok } from '@/kit/conformance/fake-isnap';

/** P-24: the length of a download is what the storage states, never iSnap's size_bytes: converted audio differs. */
const ID = 'att_Converted0000000000000000001';
const BYTES = 'the converted file'; // 18 bytes, where iSnap says 999
const meta = { id: ID, status: 'ready', filename: 'voice.m4a', content_type: 'audio/mp4', size_bytes: 999, download_url: 'https://storage.example.com/voice', expires_at: null, uploaded_at: null, warnings: [] };

function storage(headers: Record<string, string>, body: BodyInit = BYTES) {
  const { fetch } = fakeIsnap([(r) => (r.path === `/v1/attachments/${ID}` ? ok(meta) : new Response(body, { headers }))]);
  return new IsnapBackend({ apiKey: 'isnap_test_' + '0'.repeat(64), baseUrl: 'http://127.0.0.1:9', events: 'stream', feedPollSeconds: 300, lineIds: [] }, { fetch });
}

it('a file name that is cut inside an emoji still downloads (P-24, P-55)', async () => {
  const open = vi.spyOn(getRuntime().backend, 'openFile').mockResolvedValue({ body: new Response(BYTES).body!, contentType: 'image/jpeg', filename: 'photo \ud83d (1) 👍.jpg', size: null });
  const answer = await GET(new Request(`http://localhost/api/files/${ID}`), { params: Promise.resolve({ id: ID }) });
  expect([answer.status, answer.headers.get('content-disposition'), await answer.text()]).toEqual([200, "inline; filename*=UTF-8''photo%20%EF%BF%BD%20%281%29%20%F0%9F%91%8D.jpg", BYTES]);
  open.mockRestore();
});

describe('the Content-Length of a download', () => {
  afterEach(() => vi.restoreAllMocks());
  const length = async (backend: IsnapBackend) => {
    vi.spyOn(getRuntime().backend, 'openFile').mockImplementation((id) => backend.openFile(id));
    const answer = await GET(new Request(`http://localhost/api/files/${ID}`), { params: Promise.resolve({ id: ID }) });
    expect(await answer.text()).toBe(BYTES);
    return answer.headers.get('content-length');
  };

  it('is the one the storage sends', async () => {
    expect(await length(storage({ 'content-length': '18' }))).toBe('18');
  });

  it('is left out when the storage sends none, one that is not a number, or packed bytes', async () => {
    expect(await length(storage({}))).toBeNull();
    expect(await length(storage({ 'content-length': 'many' }))).toBeNull();
    expect(await length(storage({ 'content-length': '7', 'content-encoding': 'gzip' }))).toBeNull();
  });

  it('is the size of the copy for an archived file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'inbox-archive-'));
    const rt = getRuntime();
    const { archiveAttachments, dataDir } = rt.env;
    Object.assign(rt.env, { archiveAttachments: true, dataDir: dir });
    const open = vi.spyOn(rt.backend, 'openFile').mockImplementation((id) => storage({}).openFile(id));
    try {
      await archiveReceived(rt, { attachments: [{ id: ID, size_bytes: 999 }] } as unknown as RemoteMessage);
      expect(readFileSync(path.join(dir, 'files', ID), 'utf8')).toBe(BYTES);
      open.mockRejectedValue(new Error('the copy is served'));
      const answer = await GET(new Request(`http://localhost/api/files/${ID}`), { params: Promise.resolve({ id: ID }) });
      expect([answer.headers.get('content-length'), await answer.text()]).toEqual(['18', BYTES]);
      expect(rt.store.archivedFile(ID)?.size_bytes).toBe(18);
    } finally {
      Object.assign(rt.env, { archiveAttachments, dataDir });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
