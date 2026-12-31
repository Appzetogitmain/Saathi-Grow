export const GOOGLE_MAPS_BASE_URL =
  process.env.GOOGLE_MAPS_BASE_URL || 'https://maps.googleapis.com/maps/api/geocode/json';

export const SMSINDIAHUB_BASE_URL =
  String(process.env.SMS_INDIA_HUB_URL || process.env.SMSINDIAHUB_BASE_URL || '').trim() ||
  'https://cloud.smsindiahub.in/vendorsms/pushsms.aspx';

export const GENAI_MODELS_BASE_URL =
  process.env.GENAI_MODELS_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/models';

