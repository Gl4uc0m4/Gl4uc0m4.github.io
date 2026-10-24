// src/utils/taxonomy.ts
// Helpers genéricos (categories, tags...) que deduplican SIEMPRE por slug.

export const slugifyTerm = (value: string): string =>
  String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const getPostDate = (post: any): Date | null => {
  const raw = post.data?.date ?? post.data?.pubDate;
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(+d) ? null : d;
};

export const formatDate = (d: Date | null, withYear = true): string =>
  d
    ? d.toLocaleDateString('en-US', {
        day: 'numeric',
        month: 'short',
        ...(withYear ? { year: 'numeric' } : {}),
        timeZone: 'UTC',
      })
    : '';

const termsOf = (post: any, field: string): string[] => {
  const raw = post.data?.[field];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((t) => String(t).trim()).filter(Boolean);
};

const byNewest = (a: any, b: any) =>
  +(getPostDate(b) ?? 0) - +(getPostDate(a) ?? 0);

export type Term = { name: string; slug: string; count: number; posts: any[] };

/** Términos únicos (por slug), con sus posts (recientes primero). Orden: más usados, luego A-Z. */
export const getTermList = (allPosts: any[], field: string): Term[] => {
  const map = new Map<string, Term>();

  for (const post of [...allPosts].sort(byNewest)) {
    const seen = new Set<string>();
    for (const name of termsOf(post, field)) {
      const slug = slugifyTerm(name);
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);

      const entry = map.get(slug);
      if (entry) {
        entry.posts.push(post);
        entry.count++;
      } else {
        map.set(slug, { name, slug, count: 1, posts: [post] });
      }
    }
  }

  return [...map.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'en')
  );
};

/** Posts de un término concreto (por slug), recientes primero. */
export const getPostsByTerm = (allPosts: any[], field: string, slug: string) =>
  allPosts
    .filter((p) => termsOf(p, field).some((t) => slugifyTerm(t) === slug))
    .sort(byNewest);

export const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;