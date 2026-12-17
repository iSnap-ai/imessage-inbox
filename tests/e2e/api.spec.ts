import { expect, test } from '@playwright/test';

/** Server API in demo mode: fictional data, no key, no network call to iSnap. */
test.describe('demo API', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 800, 'API checks run once, on desktop');

  test.beforeEach(async ({ request }) => {
    expect((await request.post('/api/demo', { data: { action: 'reset' } })).ok()).toBe(true);
  });

  test('starts in demo mode with six fictional lines', async ({ request }) => {
    const app = await (await request.get('/api/app')).json();
    expect(app.app.mode).toBe('demo');
    expect(app.lines).toHaveLength(6);
    for (const line of app.lines) expect(line.phone_number === '' || /^\+120255501\d\d$/.test(line.phone_number)).toBe(true);
  });

  test('lists every optional feature', async ({ request }) => {
    const app = await (await request.get('/api/app')).json();
    expect(app.app.features).toEqual(['archive', 'webhook_admin']);
  });

  test('refuses a mutating request from another origin', async ({ request }) => {
    const res = await request.post('/api/messages', { data: {}, headers: { origin: 'https://elsewhere.example.com' } });
    expect(res.status()).toBe(403);
  });

  test('the files route never serves an unsafe type inline', async ({ request }) => {
    const chats = (await (await request.get('/api/chats')).json()).items as { id: string; contact_handle: string }[];
    const riley = chats.find((c) => c.contact_handle === '+12025550117')!;
    const thread = (await (await request.get(`/api/chats/${riley.id}/messages`)).json()).items as { attachments: { id: string; content_type: string }[] }[];
    const pdf = thread.flatMap((m) => m.attachments).find((a) => a.content_type === 'application/pdf')!;
    const res = await request.get(`/api/files/${pdf.id}`);
    expect(res.headers()['content-disposition']).toMatch(/^attachment;/);
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
    expect(res.headers()['content-security-policy']).toBe('sandbox');
    expect(res.headers()['cache-control']).toBe('private, no-store');
  });
});
