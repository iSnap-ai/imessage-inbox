import { describe, expect, it } from 'vitest';
import { verifyWebhook } from '@isnap/sdk';
import { receiveWebhook } from '@/lib/webhook';
import { testDeps } from '../helpers/runtime';

// The test vector from docs.isnap.ai/webhooks/verifying-signatures ("Every value is fake").
const SECRET = 'whsec_00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const BODY =
  '{"api_version":"v1","event_id":"evt_2Yc8RkP4mWq7Lx3Nv9Tb5Hs1D","event_type":"webhook.test","created_at":"2025-10-09T08:53:20.000Z","trace_id":"0af7651916cd43dd8448eb211c80319c","data":{"webhook_id":"11111111-2222-3333-4444-555555555555","probe":true,"metadata":null,"line_metadata":null}}';
const headers = (signature: string) =>
  new Headers({ 'webhook-id': 'evt_2Yc8RkP4mWq7Lx3Nv9Tb5Hs1D', 'webhook-timestamp': '1760000000', 'webhook-signature': signature });
const now = () => 1760000000;

describe('webhook verification (docs test vector)', () => {
  it('uses the 288-byte body', () => {
    expect(Buffer.byteLength(BODY)).toBe(288);
  });

  it('accepts the documented signature', () => {
    expect(verifyWebhook(BODY, headers('v1,ushTjsgTdwRRBRQL1d56b6HFFwfVHNqiwwtkAn0HlsI='), SECRET, { now }).event_type).toBe('webhook.test');
  });

  it('refuses the hex-decoding mistake', () => {
    expect(() => verifyWebhook(BODY, headers('v1,29SNUfgyZggRY4lxdCHTW2jcxTEA11sbup1oHxq0F0c='), SECRET, { now })).toThrow();
  });

  it('the receiver answers 204 to the probe and 400 (never 410) to a bad signature', () => {
    const { store } = testDeps();
    expect(receiveWebhook(BODY, headers('v1,ushTjsgTdwRRBRQL1d56b6HFFwfVHNqiwwtkAn0HlsI='), [SECRET], store, now).status).toBe(204);
    expect(receiveWebhook(BODY, headers('v1,29SNUfgyZggRY4lxdCHTW2jcxTEA11sbup1oHxq0F0c='), [SECRET], store, now).status).toBe(400);
    expect(receiveWebhook(BODY, headers('v1,ushTjsgTdwRRBRQL1d56b6HFFwfVHNqiwwtkAn0HlsI='), [SECRET], store).status).toBe(400); // outside 300 s
  });

  it('accepts any of the comma-separated secrets (rotation)', () => {
    const { store } = testDeps();
    const newer = 'whsec_ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100';
    expect(receiveWebhook(BODY, headers('v1,ushTjsgTdwRRBRQL1d56b6HFFwfVHNqiwwtkAn0HlsI='), [newer, SECRET], store, now).status).toBe(204);
  });

  it('refuses everything when no secret is configured', () => {
    const { store } = testDeps();
    expect(receiveWebhook(BODY, headers('v1,ushTjsgTdwRRBRQL1d56b6HFFwfVHNqiwwtkAn0HlsI='), [], store, now).status).toBe(400);
  });
});
