/** Public configuration only; authority remains in the server session. */
export type AuthConfiguration = {
  mode: 'local-demo' | 'supabase';
  configured: boolean;
};
