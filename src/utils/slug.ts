// src/utils/slug.ts
// Helpers para generar slugs consistentes en categorías, tags y rutas.

export const slugify = (text: string): string => {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
};


export const deslugify = (text: string): string => {
  return String(text)
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
};