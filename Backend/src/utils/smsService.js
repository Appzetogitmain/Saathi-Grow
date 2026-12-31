import axios from 'axios';

const DEFAULT_SMS_ORIGIN = 'https://cloud.smsindiahub.in';
const SMS_ENDPOINT_PATH = '/vendorsms/pushsms.aspx';
const SMS_TIMEOUT_MS = 15000;

const maskPhoneLast4 = (phone) => {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? `******${digits.slice(-4)}` : '******';
};

export class SMSIndiaHubService {
  constructor(httpClient = axios) {
    this.httpClient = httpClient;
  }

  resolveEndpoint() {
    const rawBase = String(
      process.env.SMS_INDIA_HUB_URL ||
      process.env.SMSINDIAHUB_BASE_URL ||
      ''
    ).trim() || DEFAULT_SMS_ORIGIN;

    return new URL(SMS_ENDPOINT_PATH, rawBase).toString();
  }

  normalizePhoneNumber(phone) {
    const digits = String(phone ?? '').replace(/\D/g, '');
    return `91${digits.slice(-10)}`;
  }

  buildOtpMessage(otp) {
    const brandName = process.env.SMSINDIAHUB_BRAND_NAME || 'SaathiGro';
    // Exact DLT template (Manage Template):
    // Welcome to the ##var## powered by Appzeto.Your OTP for registration is ##var##.BGADEC
    return `Welcome to the ${brandName} powered by Appzeto.Your OTP for registration is ${otp}.BGADEC`;
  }

  async sendOTP(phone, otp) {
    const message = this.buildOtpMessage(otp);
    return this.sendSMS(phone, message);
  }

  async sendSMS(phone, message) {
    const maskedPhone = maskPhoneLast4(phone);

    try {
      const apiKey = process.env.SMSINDIAHUB_API_KEY;
      const senderId = process.env.SMSINDIA_HUB_SENDER_ID || process.env.SMSINDIAHUB_SENDER_ID;
      const entityId = process.env.SMSINDIAHUB_ENTITY_ID;
      const templateId = process.env.SMSINDIAHUB_TEMPLATE_ID;

      if (!apiKey) {
        console.warn('[SMSIndiaHub] Missing API key. SMS not sent.');
        return { success: false, errorCode: 'MISSING_API_KEY', error: 'Missing API Key' };
      }

      if (!senderId) {
        console.warn('[SMSIndiaHub] Missing sender ID. SMS not sent.');
        return { success: false, errorCode: 'MISSING_SENDER_ID', error: 'Missing Sender ID' };
      }

      const normalizedPhone = this.normalizePhoneNumber(phone);
      const endpoint = this.resolveEndpoint();

      const params = new URLSearchParams({
        APIKey: apiKey,
        msisdn: normalizedPhone,
        sid: senderId,
        msg: message,
        fl: '0',
        dc: '0',
        gwid: '2', // Transactional / OTP route
      });

      // DLT params (from Manage SenderId / Manage Template screens)
      if (entityId) params.set('EntityID', entityId);
      if (templateId) params.set('TemplateID', templateId);

      const apiUrl = `${endpoint}?${params.toString()}`;

      const response = await this.httpClient.get(apiUrl, {
        headers: { 'User-Agent': 'SaathiGro/1.0' },
        timeout: SMS_TIMEOUT_MS,
        validateStatus: () => true,
        transformResponse: [(data) => data],
      });

      const status = Number(response?.status) || 0;
      const rawText = typeof response?.data === 'string'
        ? response.data
        : JSON.stringify(response?.data ?? '');

      let result = null;
      if (response?.data && typeof response.data === 'object') {
        result = response.data;
      } else {
        try {
          result = JSON.parse(rawText);
        } catch {
          /* plain text means an error */
        }
      }

      const errorCode = result?.ErrorCode != null ? String(result.ErrorCode) : 'none';
      const isOkStatus = status >= 200 && status < 300;

      if (!isOkStatus || errorCode !== '000') {
        console.error(`[SMSIndiaHub] SMS rejected | phone=${maskedPhone} | status=${status} | code=${errorCode}`);
        return {
          success: false,
          status,
          errorCode,
          error: `SMS not accepted: HTTP ${status}, code ${errorCode}`,
        };
      }

      console.log(`[SMSIndiaHub] SMS accepted | phone=${maskedPhone} | status=${status} | code=${errorCode}`);
      return { success: true, status, errorCode };
    } catch (error) {
      const errorCode = error?.code || 'NETWORK_ERROR';
      const status = Number(error?.response?.status) || 0;
      console.error(`[SMSIndiaHub] SMS request failed | phone=${maskedPhone} | status=${status} | code=${errorCode}`);
      return {
        success: false,
        status,
        errorCode,
        error: `SMS request failed: status ${status}, code ${errorCode}`,
      };
    }
  }
}

export default new SMSIndiaHubService();
