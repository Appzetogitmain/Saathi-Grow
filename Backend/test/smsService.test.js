import test from 'node:test';
import assert from 'node:assert/strict';
import { SMSIndiaHubService } from '../src/utils/smsService.js';

const ENV_KEYS = [
  'SMS_INDIA_HUB_URL',
  'SMSINDIAHUB_BASE_URL',
  'SMSINDIAHUB_API_KEY',
  'SMSINDIA_HUB_SENDER_ID',
  'SMSINDIAHUB_SENDER_ID',
  'SMSINDIAHUB_ENTITY_ID',
  'SMSINDIAHUB_TEMPLATE_ID',
  'SMSINDIAHUB_BRAND_NAME',
];

const snapshotEnv = () => {
  const snap = {};
  for (const key of ENV_KEYS) snap[key] = process.env[key];
  return snap;
};

const restoreEnv = (snap) => {
  for (const key of ENV_KEYS) {
    if (snap[key] === undefined) delete process.env[key];
    else process.env[key] = snap[key];
  }
};

test('SMSIndiaHubService: uses SMS_INDIA_HUB_URL with /vendorsms/pushsms.aspx when set', async () => {
  const snap = snapshotEnv();
  try {
    process.env.SMS_INDIA_HUB_URL = 'https://sms-relay.example.workers.dev';
    delete process.env.SMSINDIAHUB_BASE_URL;
    process.env.SMSINDIAHUB_API_KEY = 'dummy-key-for-test';
    process.env.SMSINDIA_HUB_SENDER_ID = 'SAATHI';
    process.env.SMSINDIAHUB_ENTITY_ID = '1111';
    process.env.SMSINDIAHUB_TEMPLATE_ID = '2222';
    process.env.SMSINDIAHUB_BRAND_NAME = 'SaathiGro';

    let capturedUrl = '';
    let capturedOptions = null;
    const fakeClient = {
      async get(url, options) {
        capturedUrl = url;
        capturedOptions = options;
        return { status: 200, data: JSON.stringify({ ErrorCode: '000', ErrorMessage: 'Done' }) };
      },
    };

    const service = new SMSIndiaHubService(fakeClient);
    const result = await service.sendOTP('9123456789', '654321');

    assert.equal(result.success, true);
    assert.equal(result.errorCode, '000');

    const parsed = new URL(capturedUrl);
    assert.equal(parsed.origin, 'https://sms-relay.example.workers.dev');
    assert.equal(parsed.pathname, '/vendorsms/pushsms.aspx');
    assert.equal(parsed.searchParams.get('msisdn'), '919123456789');
    assert.equal(parsed.searchParams.get('sid'), 'SAATHI');
    assert.equal(parsed.searchParams.get('EntityID'), '1111');
    assert.equal(parsed.searchParams.get('TemplateID'), '2222');
    assert.ok(capturedOptions.timeout >= 15000);
  } finally {
    restoreEnv(snap);
  }
});

test('SMSIndiaHubService: falls back to https://cloud.smsindiahub.in when env URL is unset', async () => {
  const snap = snapshotEnv();
  try {
    delete process.env.SMS_INDIA_HUB_URL;
    delete process.env.SMSINDIAHUB_BASE_URL;
    process.env.SMSINDIAHUB_API_KEY = 'dummy-key-for-test';
    process.env.SMSINDIA_HUB_SENDER_ID = 'SAATHI';

    let capturedUrl = '';
    const fakeClient = {
      async get(url) {
        capturedUrl = url;
        return { status: 200, data: '{"ErrorCode":"000"}' };
      },
    };

    const service = new SMSIndiaHubService(fakeClient);
    const result = await service.sendOTP('+919123456789', '112233');

    assert.equal(result.success, true);
    const parsed = new URL(capturedUrl);
    assert.equal(parsed.origin, 'https://cloud.smsindiahub.in');
    assert.equal(parsed.pathname, '/vendorsms/pushsms.aspx');
    assert.equal(parsed.searchParams.get('msisdn'), '919123456789');
  } finally {
    restoreEnv(snap);
  }
});

test('SMSIndiaHubService: normalizePhoneNumber handles 91-prefixed 10-digit numbers and +91', () => {
  const service = new SMSIndiaHubService();
  assert.equal(service.normalizePhoneNumber('9123456789'), '919123456789');
  assert.equal(service.normalizePhoneNumber('+919123456789'), '919123456789');
  assert.equal(service.normalizePhoneNumber('919123456789'), '919123456789');
  assert.equal(service.normalizePhoneNumber('09123456789'), '919123456789');
});

test('SMSIndiaHubService: rejects non-000 ErrorCode, Failed# plain text, HTTP 403, and timeout', async () => {
  const snap = snapshotEnv();
  try {
    process.env.SMSINDIAHUB_API_KEY = 'dummy-key-for-test';
    process.env.SMSINDIA_HUB_SENDER_ID = 'SAATHI';

    const cases = [
      {
        name: 'ErrorCode 006',
        client: { async get() { return { status: 200, data: '{"ErrorCode":"006"}' }; } },
      },
      {
        name: 'Plain text Failed#Parameter Missing',
        client: { async get() { return { status: 200, data: 'Failed#Parameter Missing' }; } },
      },
      {
        name: 'HTTP 403 Forbidden',
        client: { async get() { return { status: 403, data: 'Forbidden: 1.2.3.4' }; } },
      },
      {
        name: 'Timeout',
        client: {
          async get() {
            const err = new Error('timeout of 15000ms exceeded');
            err.code = 'ECONNABORTED';
            throw err;
          },
        },
      },
    ];

    for (const tc of cases) {
      const service = new SMSIndiaHubService(tc.client);
      const result = await service.sendOTP('9876543210', '999888');
      assert.equal(result.success, false, `Expected failure for ${tc.name}`);
    }
  } finally {
    restoreEnv(snap);
  }
});
