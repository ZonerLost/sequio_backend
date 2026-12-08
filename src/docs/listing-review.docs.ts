/**
 * The listing moderation queue — the mechanism behind section 5's prohibited-item rules.
 *
 * COMMENT-ONLY FILE. Do not add a statement here, not even `export {}` — see DO-NOT #12b.
 * And do not leave a duplicate YAML key in any block below: swagger-jsdoc answers one with
 * YAMLSemanticError and silently discards **every path in this file** (DO-NOT #12c).
 */

/**
 * @swagger
 * /admin/listing-reviews:
 *   get:
 *     tags: [Admin]
 *     summary: The listing moderation queue
 *     description: >
 *       Listings that need a human decision, oldest first — a moderation queue is worked front to
 *       back, unlike every other list in this API.
 *
 *
 *       Four reasons, each a different question. **`unplaced`**: no taxonomy could be derived, so
 *       it needs filing rather than judging (five live listings are in this state and no backfill
 *       can place them). **`possible_prohibited`**: the classifier pointed at a prohibited or
 *       under-review item type but was ambiguous or below the confidence that refuses a listing
 *       outright, so it was published and flagged — refusing on a 0.45 brand match would be a
 *       false accusation dressed as policy. **`reported`**: a member used the section 7.6 report
 *       button. **`manual`**: an administrator queued it by hand.
 *
 *
 *       **A queued listing stays visible.** This is review, not pre-moderation: holding back every
 *       listing the classifier cannot place would hide them silently, which is how a boolean filter
 *       once hid 10 of 23 active listings. Nothing here weakens the existing refusals — a declared
 *       prohibited item type is still a 422 at creation and never reaches this queue.
 *
 *
 *       `pendingCounts` gives the open total per reason so the screen can badge its tabs, and
 *       `reasons` is the list, so the client does not hardcode it.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [pending, approved, refiled, removed] }
 *         description: Defaults to `pending` — a reviewer opening the screen wants work, not history.
 *       - in: query
 *         name: reason
 *         schema: { type: string, enum: [unplaced, possible_prohibited, reported, manual] }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: The queue, with pending counts per reason.
 *       403:
 *         description: Not an administrator.
 *   post:
 *     tags: [Admin]
 *     summary: Queue a listing for review by hand
 *     description: >
 *       The override path for the gap no rule closes. The client's alias table is a **search**
 *       table and contains no words at all for the three prohibited types, so a listing titled
 *       "Blue car" matches nothing and reaches nobody, while "booster seat" is caught. Broadening
 *       the aliases is the wrong fix — "car" would refuse car jacks, roof boxes and car vacuums,
 *       and a refusal has no override path. A human putting it in the queue is the fix.
 *
 *
 *       Answers **409** when that listing already has an open `manual` review, so two
 *       administrators cannot create duplicate tasks for the same thing.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [itemId, note]
 *             properties:
 *               itemId:
 *                 type: string
 *               note:
 *                 type: string
 *                 minLength: 10
 *                 maxLength: 1000
 *                 description: What a reviewer should look at.
 *     responses:
 *       201:
 *         description: Queued.
 *       404:
 *         description: No such listing.
 *       409:
 *         description: Already has an open manual review.
 */

/**
 * @swagger
 * /admin/listing-reviews/{id}/decide:
 *   put:
 *     tags: [Admin]
 *     summary: Decide a listing review
 *     description: >
 *       Three outcomes. **`approve`** leaves the listing completely untouched and closes the task.
 *       **`refile`** writes the taxonomy an administrator chose — only sensible for an `unplaced`
 *       row, and the chosen `itemType` is run through the same placement function the owner's own
 *       path uses, so a moderator cannot write a taxonomy that path would have refused. **`remove`**
 *       sets `isActive: false`; it is never a delete, because bookings, reviews, chats and the eco
 *       ledger all reference listings by id and the catalogue's rule is that nothing is deleted.
 *
 *
 *       **`note` is required in every direction, minimum 10 characters**, including on an approval.
 *       Same floor as an account action and for the same reason: a listing taken down with no record
 *       is indefensible the moment the owner asks why.
 *
 *
 *       If a refile names an item type that turns out to be prohibited, the request is **refused
 *       with a pointer to `remove`** rather than quietly filing a listing that may not exist —
 *       those are different decisions and a reviewer who meant one should not silently get the other.
 *
 *
 *       **A decided review is never reopened.** A second look is a new row, so the history of what
 *       was decided survives deciding again — the same rule as account actions and the
 *       owner-cancellation review. Deciding is atomic on the pending state, so two administrators
 *       who open the same task cannot both act: the second gets a 409 naming the first.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [action, note]
 *             properties:
 *               action:
 *                 type: string
 *                 enum: [approve, refile, remove]
 *               note:
 *                 type: string
 *                 minLength: 10
 *                 maxLength: 1000
 *               itemType:
 *                 type: string
 *                 description: >
 *                   Required for `refile` and forbidden otherwise — an itemType sent with `remove`
 *                   means the caller meant something else. Pick one from `GET /items/catalog`.
 *     responses:
 *       200:
 *         description: Decided. Carries the closed review and the updated listing where one changed.
 *       400:
 *         description: A refile with no itemType.
 *       404:
 *         description: No such review.
 *       409:
 *         description: Already decided, or another administrator decided it first.
 *       422:
 *         description: The chosen item type is prohibited. Use `remove` instead.
 */
