/** Printable ASCII without spaces. Underscore and other symbols are ordinary password characters. */
export const PASSWORD_PATTERN = /^[\x21-\x7E]{6,64}$/;

export const PASSWORD_PATTERN_MESSAGE =
  'password must be 6-64 printable characters without spaces';
