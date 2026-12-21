/** Public Firebase bootstrap payload from /client/compat. Unconfigured servers
 * return configured:false; configured Android adapters consume the four fields. */
export interface FirebaseClientConfigPayload {
  configured: boolean;
  apiKey?: string;
  projectId?: string;
  appId?: string;
  gcmSenderId?: string;
}
