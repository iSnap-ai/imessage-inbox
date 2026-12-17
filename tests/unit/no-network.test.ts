import { describe, expect, it } from 'vitest';

describe('test network guard', () => {
  it('refuses any request to a host other than localhost', async () => {
    await expect(fetch('https://api.isnap.ai/v1/version')).rejects.toThrow(/blocked/);
  });
});
