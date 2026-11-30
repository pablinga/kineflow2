/**
 * Reglas de contraseña compartidas por el registro, "Nueva contraseña" y las
 * cuentas de recepción (pantalla Equipo y /api/reception-members).
 *
 * Mínimo 8 caracteres, al menos una letra y un número. Máximo 72 (límite de
 * bcrypt, el que usa Supabase Auth). El login NO aplica estas reglas: hay
 * cuentas con contraseñas viejas de 6 caracteres que tienen que poder entrar.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72;

export const PASSWORD_REQUIREMENTS_HINT =
  "Al menos 8 caracteres, con letras y números.";

export function validatePassword(value: unknown): string {
  if (typeof value !== "string" || value.length < PASSWORD_MIN_LENGTH) {
    return `La contraseña tiene que tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  }

  if (value.length > PASSWORD_MAX_LENGTH) {
    return `La contraseña puede tener hasta ${PASSWORD_MAX_LENGTH} caracteres.`;
  }

  if (!/\p{L}/u.test(value) || !/\p{N}/u.test(value)) {
    return "La contraseña tiene que tener al menos una letra y un número.";
  }

  return "";
}

export function isValidPassword(value: unknown): boolean {
  return validatePassword(value) === "";
}
