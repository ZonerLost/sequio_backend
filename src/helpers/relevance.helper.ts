/**
 * How search results are ordered — section 5.5 of the client's November 23–24 brief.
 *
 * > *"Sort results mainly by: distance, ratings, price and listing quality. Also use: available on
 * > the dates, matches the search, and owner reliability. A boosted (paid) listing must show a
 * > label: FR « Mis en avant », EN 'Featured'."*
 *
 * ### Boost stops being the top-level sort key
 *
 * It was `{ isBoosted: -1, … }` — every boosted listing above every unboosted one in every order
 * but distance. Their section lists four signals as the main sort and says a boosted listing must
 * carry a **label**, which is a weaker claim than owning the first page.
 *
 * So boost is **a lift inside the score, not an override**. A boosted listing beats an otherwise
 * equal one and still buys real reach; a boosted listing 40 km away no longer beats a strong one
 * 200 m down the road, which is the case that makes a search feel broken. This was put to the
 * client as a decision rather than assumed, because boost is a paid product and changing what it
 * buys is their call.
 *
 * ### The weights are an opening position, not physics
 *
 * Nobody can derive these; they are a starting point that produces sensible orders on the data
 * that exists, and they are in one object so tuning is one edit. **Two of them deserve a second
 * look once there is traffic:**
 *
 * - **Rating is weighted modestly on purpose.** Three of twenty-eight listings have a rating at
 *   all. A strong rating weight would pin those three above everything else on every search, which
 *   would look like favouritism rather than relevance.
 * - **Price direction is an assumption.** Their brief says "price" without saying which way.
 *   Cheaper-first is the obvious reading for somebody browsing rentals, so a lower price scores
 *   slightly higher — slightly, because ranking hard on price buries good listings under cheap
 *   ones. Flagged to the client.
 *
 * ### What is deliberately not in here yet
 *
 * Their "also use" list names three more signals, and each needs something that does not exist:
 *
 * - **available on the dates** — `GET /items` takes no date range, so there is nothing to check
 *   availability against. It needs the endpoint to accept one first.
 * - **matches the search** — a text score only exists when there is a search term, and the
 *   keyword path currently translates to a regex to coexist with `$geoNear`, which produces no
 *   score to rank by.
 * - **owner reliability** — a `$lookup` per search, and the thing it would read (the owner's
 *   rating) only started working today.
 */

/** Every weight in one place. Tuning this is one edit, deliberately. */
export const RELEVANCE_WEIGHTS = {
  distance: 0.35,
  rating: 0.2,
  price: 0.15,
  quality: 0.3,
  /**
   * Additive, not multiplicative: a flat lift that a strong nearby listing can still beat.
   *
   * **It has to be smaller than the distance weight, and that is arithmetic rather than taste.**
   * The distance component is worth `0.343` at the door and `0.073` at 40 km, a swing of `0.270`.
   * A boost above that re-creates exactly the behaviour this replaced — the first attempt used
   * `0.35` and a boosted listing 40 km away still beat a strong one 200 m down the road, which is
   * the single case the whole design exists to fix. `scripts/relevance-run.cjs` asserts the
   * ordering directly rather than trusting this comment.
   *
   * At `0.15` it is still 15% of the maximum attainable score, and decisive between two listings
   * that are otherwise alike — which is what an owner is paying for.
   */
  boost: 0.15,
} as const;

/** Distance at which the distance component is worth half its weight. */
const DISTANCE_HALF_LIFE_KM = 10;
/** Daily rate at which the price component is worth half its weight. */
const PRICE_HALF_LIFE = 100;

/**
 * The scoring stage, as aggregation expressions.
 *
 * Built here rather than inline in the repository so the one place that decides what "relevant"
 * means is also the one place that documents it.
 *
 * `hasDistance` is false when the caller gave no coordinates — then the distance component is a
 * constant 0 for every row, which leaves the other three deciding rather than silently ranking
 * everything as "infinitely far away".
 */
export const relevanceScoreStage = (hasDistance: boolean) => ({
  $addFields: {
    relevanceScore: {
      $add: [
        // Distance: 1.0 at the door, 0.5 at 10 km, 0.25 at 30 km.
        hasDistance
          ? {
              $multiply: [
                RELEVANCE_WEIGHTS.distance,
                {
                  $divide: [
                    1,
                    {
                      $add: [
                        1,
                        {
                          $divide: [
                            { $ifNull: ["$distanceMeters", 0] },
                            DISTANCE_HALF_LIFE_KM * 1000,
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            }
          : 0,

        // Rating, out of five. An unrated listing scores 0 here rather than being penalised
        // further — almost everything is unrated today and burying all of it helps nobody.
        {
          $multiply: [
            RELEVANCE_WEIGHTS.rating,
            { $divide: [{ $ifNull: ["$averageRating", 0] }, 5] },
          ],
        },

        // Price, cheaper slightly better. See the note above: this direction is an assumption.
        {
          $multiply: [
            RELEVANCE_WEIGHTS.price,
            {
              $divide: [
                1,
                {
                  $add: [
                    1,
                    { $divide: [{ $ifNull: ["$dailyRate", 0] }, PRICE_HALF_LIFE] },
                  ],
                },
              ],
            },
          ],
        },

        /**
         * Listing quality, which the client names and does not define. Three things a renter can
         * see are missing: photos, a description worth reading, and a point on the map. All three
         * are the owner's own effort, which is the only honest reading of "quality" we can
         * compute — it is not a judgement about the item.
         */
        {
          $multiply: [
            RELEVANCE_WEIGHTS.quality,
            {
              $add: [
                {
                  $multiply: [
                    0.5,
                    {
                      $min: [
                        1,
                        { $divide: [{ $size: { $ifNull: ["$photos", []] } }, 3] },
                      ],
                    },
                  ],
                },
                {
                  $cond: [
                    { $gte: [{ $strLenCP: { $ifNull: ["$description", ""] } }, 100] },
                    0.3,
                    0,
                  ],
                },
                { $cond: [{ $ifNull: ["$location.geo", false] }, 0.2, 0] },
              ],
            },
          ],
        },

        // The boost lift.
        { $cond: [{ $eq: ["$isBoosted", true] }, RELEVANCE_WEIGHTS.boost, 0] },
      ],
    },
    /**
     * The label section 5.5 requires: FR « Mis en avant », EN "Featured".
     *
     * Returned as a boolean rather than a string so the app renders its own translated label —
     * the same reason the text filter returns rule codes rather than English sentences.
     */
    featured: { $eq: ["$isBoosted", true] },
  },
});
