/**
 * Display labels on a listing, beside its slugs and never instead of them.
 *
 * Section G of the app team's hand-off, 2026-12-18: item responses carry
 * `category: "tools_home_improvement"`, `subCategory: "power_tools"`, `condition: "good"`, so the
 * app renders **"Tools home improvement"** by replacing the underscores. The Add Item screen shows
 * proper names because it loads `GET /items/catalog`; the item detail and browse screens do not.
 * Their question was whether to make the catalogue endpoint the intended lookup everywhere, or to
 * return the label beside the slug. This is the second answer, for three reasons:
 *
 * 1. The names are **already in the database in both languages**, seeded from the client's own
 *    workbook, so nothing is invented and no decision is owed by anyone.
 * 2. The app would otherwise have to hold the whole catalogue in memory to render a search result,
 *    and keep it fresh — a cache in a second place, where the admin dictionary's whole point is that
 *    a rename takes effect on the next request.
 * 3. Slug-prettifying is wrong in English too, just less visibly: `home_kitchen` reads as
 *    "Home kitchen" where the catalogue says "Home & Kitchen".
 *
 * ## The rules this follows
 *
 * - **A slug is never replaced, only accompanied.** Rule 1 of `catalog.model.ts`: everything
 *   references a slug, which is stable and never shown to a user. Every existing field keeps its
 *   exact value and the labels arrive in their own `labels` object, so no client that reads
 *   `category` today changes behaviour.
 * - **A missing French name falls back to English, never to a prettified slug.** Eleven of the 131
 *   nodes have `nameFr: null` — mostly the restricted item types, where the client's workbook
 *   deliberately supplies none. English is honest there; a machine-made French label would read as
 *   copy somebody approved.
 * - **An unknown slug gives `null`, not a guess.** Legacy `other` and `vehicles` have no honest home
 *   in the tree, and a listing created between a deploy and a re-seed may name a node that is gone.
 *   `null` tells the app to use its own fallback; a confident wrong label does not.
 * - **Synchronous after one `await`**, like `withLocationPrivacy` and `attachDistance`, so it can run
 *   inside a `.map()` over a page. Browse is the hottest path in the API and this must not add a
 *   query per row.
 * - **Always a plain object.** Same reason as `maskLocation`: shaping a mongoose document in place
 *   risks the shaped value being written back on a later `.save()`.
 */

import { Language } from "../i18n";
import { conditionLabel } from "../i18n/labels";
import { LEGACY_CATEGORY_MAP, NodeNames, taxonomySnapshot } from "./catalog-mapping.helper";

/** The three name maps, resolved once per request. */
export interface CatalogLabelLookup {
  categories: Map<string, NodeNames>;
  subcategories: Map<string, NodeNames>;
  itemTypes: Map<string, NodeNames>;
}

/**
 * Loads the lookup. Backed by the taxonomy cache, so this is a map read rather than three queries
 * on all but the first call in any 60-second window.
 */
export const catalogLabelLookup = async (): Promise<CatalogLabelLookup> => {
  const snapshot = await taxonomySnapshot();
  return snapshot.names;
};

/** One name in the reading language, falling back to English, then to `null`. */
const pick = (names: NodeNames | undefined, lang: Language): string | null => {
  if (!names) return null;
  if (lang === "fr") return names.fr ?? names.en ?? null;
  return names.en ?? null;
};

export interface CatalogLabels {
  category: string | null;
  subcategory: string | null;
  itemType: string | null;
  condition: string | null;
  /** Which language these were rendered in, so a client never has to infer it. */
  language: Language;
}

interface LabelableItem {
  category?: unknown;
  condition?: unknown;
  taxonomy?: {
    category?: string | null;
    subcategory?: string | null;
    itemType?: string | null;
  } | null;
}

/**
 * Works out the three catalogue labels for one listing.
 *
 * **`taxonomy` is the authority and `category` is the fallback**, in that order, because
 * `placeInTaxonomy` is the only thing that writes `taxonomy` and it already resolved the owner's
 * declaration, the legacy map and the classifier in the right priority. Reading the raw `category`
 * first would re-do that work from less information and could disagree with the stored placement.
 *
 * The fallback matters anyway: a listing created before the taxonomy work has no `taxonomy` at all,
 * and Mongo does not match a missing field against anything (DO-NOT #13). Five live listings are in
 * exactly that state and are legacy `other`, which maps to nothing — so they correctly get `null`
 * and the app keeps rendering them its own way.
 */
export const catalogLabelsFor = (
  item: LabelableItem,
  lookup: CatalogLabelLookup,
  lang: Language
): CatalogLabels => {
  const taxonomy = item.taxonomy ?? null;

  let categorySlug: string | null = taxonomy?.category ?? null;
  let subcategorySlug: string | null = taxonomy?.subcategory ?? null;

  if (!categorySlug && typeof item.category === "string") {
    const raw = item.category;
    // The raw value lives in one of two vocabularies (DO-NOT #15): it may already be a catalogue
    // category, or it may be one of the 20 legacy slugs every deployed app still sends.
    if (lookup.categories.has(raw)) {
      categorySlug = raw;
    } else {
      const mapped = LEGACY_CATEGORY_MAP[raw];
      if (mapped) {
        categorySlug = mapped.category;
        subcategorySlug = subcategorySlug ?? mapped.subcategory;
      }
    }
  }

  return {
    category: pick(categorySlug ? lookup.categories.get(categorySlug) : undefined, lang),
    subcategory: pick(subcategorySlug ? lookup.subcategories.get(subcategorySlug) : undefined, lang),
    itemType: pick(taxonomy?.itemType ? lookup.itemTypes.get(taxonomy.itemType) : undefined, lang),
    condition: conditionLabel(item.condition, lang),
    language: lang,
  };
};

/**
 * Returns a plain copy of the listing with `labels` attached.
 *
 * Never throws and never drops a field: a listing that cannot be labelled is returned with `labels`
 * holding nulls, because a browse page that fails to render is worse than one showing slugs — the
 * same rule the notification re-render follows.
 */
export const withCatalogLabels = <T extends LabelableItem>(
  item: T,
  lookup: CatalogLabelLookup,
  lang: Language
): T & { labels: CatalogLabels } => {
  const plain = (
    typeof (item as { toObject?: () => unknown }).toObject === "function"
      ? (item as unknown as { toObject: () => T }).toObject()
      : item
  ) as T;

  try {
    return { ...plain, labels: catalogLabelsFor(plain, lookup, lang) };
  } catch {
    return {
      ...plain,
      labels: { category: null, subcategory: null, itemType: null, condition: null, language: lang },
    };
  }
};

export const withCatalogLabelsAll = <T extends LabelableItem>(
  items: T[],
  lookup: CatalogLabelLookup,
  lang: Language
): (T & { labels: CatalogLabels })[] => items.map((i) => withCatalogLabels(i, lookup, lang));
