import twilio from 'twilio';
import type { TwilioSdk } from './twilio';

/** The SDK is imported server-side only; no client or network request is created at module load. */
export const officialTwilioSdk: TwilioSdk = {
  createClient: (accountSid, authToken, options) => twilio(accountSid, authToken, options),
  validateRequest: twilio.validateRequest,
};
