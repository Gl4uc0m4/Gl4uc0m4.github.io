// src/utils/tags.ts
// Helpers independientes de getTaxonomy: deduplican SIEMPRE por slug.

export const slugifyTag = (value: string): string =>
  String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // quita acentos
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export type TagInfo = { name: string; slug: string; count: number };

/** Lista de tags únicos (por slug) con nº de posts, ordenados por uso y luego A-Z. */
export const getTagList = (posts: any[]): TagInfo[] => {
  const map = new Map<string, TagInfo>();

  for (const post of posts) {
    const seen = new Set<string>(); // un post no cuenta dos veces el mismo tag
    for (const raw of post.data?.tags ?? []) {
      const name = String(raw).trim();
      const slug = slugifyTag(name);
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);

      const entry = map.get(slug);
      if (entry) entry.count++;
      else map.set(slug, { name, slug, count: 1 });
    }
  }

  return [...map.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es')
  );
};

/** Posts que contienen el tag (comparando por slug), más recientes primero. */
export const getPostsByTag = (posts: any[], slug: string) =>
  posts
    .filter((post) =>
      (post.data?.tags ?? []).some((t: string) => slugifyTag(t) === slug)
    )
    .sort(
      (a, b) =>
        +new Date(b.data?.date ?? b.data?.pubDate ?? 0) -
        +new Date(a.data?.date ?? a.data?.pubDate ?? 0)
    );