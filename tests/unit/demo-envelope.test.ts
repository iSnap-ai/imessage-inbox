import { describe, expect, it } from 'vitest';
import { parseWebhookEvent } from '@isnap/sdk';
import { DemoBackend } from '@/lib/backend/demo/backend';

/** Every event the simulator emits passes the SDK parser, in the exact six-field envelope (§4.4). */
describe('demo envelope', () => {
  it('emits only events the SDK parser accepts', async () => {
    const demo = new DemoBackend({ seed: 1, speed: 1000, autoplay: false, failRate: 0 });
    const bodies: string[] = [];
    const source = demo.startEvents(async (raw) => void bodies.push(raw), () => undefined);
    const lines = await demo.listLines();
    const chats = await demo.listChats({ limit: 100 });
    const avery = chats.items.find((c) => c.contact_handle === '+12025550110')!;
    const casey = chats.items.find((c) => c.contact_handle === '+12025550112')!;
    await demo.send({ line_id: avery.line_id, to: avery.contact_handle, body: 'Test from the suite' }, 'key-1', { inbox_send_id: 'key-1' });
    await demo.send({ line_id: lines[0]!.id, to: '+12025550111', body: 'SMS contact' }, 'key-2', {});
    await demo.simulateInbound(casey.id);
    await demo.markRead(avery.id);
    await new Promise((r) => setTimeout(r, 120));
    source.stop();

    expect(bodies.length).toBeGreaterThan(10);
    const types = new Set<string>();
    for (const body of bodies) {
      const event = parseWebhookEvent(body);
      types.add(event.event_type);
      expect(Object.keys(JSON.parse(body)).sort()).toEqual(['api_version', 'created_at', 'data', 'event_id', 'event_type', 'trace_id']);
      expect(event.api_version).toBe('v1');
      expect(event.event_id).toMatch(/^evt_[A-Za-z0-9]{25}$/);
      expect(event.trace_id).toMatch(/^[0-9a-f]{32}$/);
      expect(event.data).toHaveProperty('metadata');
      expect(event.data).toHaveProperty('line_metadata');
    }
    for (const t of ['message.received', 'message.queued', 'message.sent', 'message.delivered', 'message.read', 'message.fallback_triggered', 'binding.released', 'typing_indicator.started']) {
      expect(types).toContain(t);
    }
  });

  it('refuses any destination outside the fictional 555-01xx range', async () => {
    const demo = new DemoBackend({ seed: 1, speed: 1000, autoplay: false, failRate: 0 });
    const [line] = await demo.listLines();
    await expect(demo.send({ line_id: line!.id, to: '+14155550000', body: 'no' }, 'k', {})).rejects.toMatchObject({ code: 'bad_request' });
    await expect(demo.send({ line_id: line!.id, to: 'someone@example.com', body: 'no' }, 'k2', {})).rejects.toMatchObject({ code: 'bad_request' });
  });
});
