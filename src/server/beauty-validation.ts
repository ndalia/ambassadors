import { z } from 'zod';
const term = z.string().trim().min(1).max(40).transform(value => value.toLowerCase());
export const beautyPreferencePatch = z.object({ routineInterests: z.array(term).max(12), productPreferences: z.array(term).max(12) }).strict();
export const beautyProductPatch = z.object({ routineStep: z.enum(['cleanse', 'essence', 'moisturize', 'lip', 'travel']),
  benefits: z.array(term).max(12), features: z.array(term).max(12) }).strict();
