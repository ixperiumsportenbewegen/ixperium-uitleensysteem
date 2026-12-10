import crypto from 'node:crypto';

// Wachtwoorden worden gehasht met scrypt (N=16384, r=8, p=1) en een eigen salt.
const N = 16384, R = 8, P = 1, LEN = 64;
const scrypt = (password, salt, n, r, p) => new Promise((resolve, reject) =>
  crypto.scrypt(password, salt, LEN, {N:n, r, p, maxmem: 64 * 1024 * 1024}, (error, key) => error ? reject(error) : resolve(key)));

export const MIN_PASSWORD = 10;
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Kies een wachtwoord van minstens ${MIN_PASSWORD} tekens.`;
  if (password.length > 200) return 'Dit wachtwoord is te lang.';
  return '';
}
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}
// Zonder opgeslagen hash rekenen we toch een hash uit, zodat de responstijd niets verraadt.
export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    await scrypt(String(password || ''), crypto.randomBytes(16), N, R, P);
    return false;
  }
  const [, n, r, p, salt, expected] = parts;
  const key = await scrypt(String(password || ''), Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p));
  const want = Buffer.from(expected, 'base64');
  return want.length === key.length && crypto.timingSafeEqual(key, want);
}
