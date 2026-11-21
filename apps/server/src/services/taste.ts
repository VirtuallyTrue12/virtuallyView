// Taste maths shared by every recommender (books, movies, shows, music): an item is a map of weighted features,
// a person's taste is the weighted sum of what they engaged with, and closeness is cosine similarity.
export type Features = Map<string, number>;

const dot = (a: Features, b: Features) => { let n = 0; for (const [k, v] of a) n += v * (b.get(k) ?? 0); return n; };
const norm = (a: Features) => Math.sqrt(dot(a, a)) || 1;
export const similarity = (a: Features, b: Features): number => dot(a, b) / (norm(a) * norm(b));

/** Sum of each item's features times its weight. A negative weight pushes taste away from the item; zero is skipped. */
export function tasteOf<T>(items: T[], featuresOf: (item: T) => Features, weightOf: (item: T) => number): Features {
  const taste: Features = new Map();
  for (const item of items) {
    const w = weightOf(item);
    if (w !== 0) for (const [k, v] of featuresOf(item)) taste.set(k, (taste.get(k) ?? 0) + w * v);
  }
  return taste;
}
