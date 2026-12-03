import { registerDecorator, type ValidationOptions } from 'class-validator';

/** Latin letters, digits and _, 3 to 32 characters. Stored lowercased. */
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,32}$/;

/**
 * Names nobody may take: they could pass for staff or the service itself,
 * or clash with routes (/users/me, /users/search).
 */
const RESERVED = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'sys',
  'support',
  'help',
  'helpdesk',
  'moderator',
  'mod',
  'staff',
  'official',
  'security',
  'abuse',
  'billing',
  'info',
  'morse',
  'morseapp',
  'morse_app',
  'morse_team',
  'team',
  'bot',
  'api',
  'www',
  'mail',
  'me',
  'search',
  'settings',
  'privacy',
  'login',
  'logout',
  'register',
  'signup',
  'signin',
  'null',
  'undefined',
  'anonymous',
  'everyone',
  'nobody',
  'deleted',
  'unknown',
]);

export function isReservedUsername(username: string): boolean {
  const name = username.trim().toLowerCase();
  // "admin_1", "_support_", "morse2": the reserved word plus digits or underscores is reserved too.
  const core = name.replace(/^_+|[_\d]+$/g, '');
  return RESERVED.has(name) || RESERVED.has(core);
}

export function IsNotReservedUsername(options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isNotReservedUsername',
      target: object.constructor,
      propertyName,
      options: { message: 'this username is reserved', ...options },
      validator: {
        validate: (value: unknown) =>
          typeof value !== 'string' || !isReservedUsername(value),
      },
    });
}
