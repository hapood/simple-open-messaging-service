/** One local deployment identity per database, including its unbound state.
 * Keep this scope independent of the mutable domain and individual apply IDs.
 * All writers map it with hashtextextended(key, 0) and hold the transaction lock
 * before reading or changing deployment identity state.
 */
export const DEPLOYMENT_IDENTITY_SCOPE_KEY = JSON.stringify([
  'business-scope',
  'DEPLOYMENT_IDENTITY',
  0,
]);
