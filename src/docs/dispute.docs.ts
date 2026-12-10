/**
 * @swagger
 * tags:
 *   name: Disputes
 *   description: Trust and safety - dispute management
 */

/**
 * @swagger
 * /disputes:
 *   post:
 *     summary: Submit a dispute for a booking
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [bookingId, reason, description]
 *             properties:
 *               bookingId: { type: string }
 *               reason:
 *                 type: string
 *                 enum: [item_damaged, item_not_returned, item_not_as_described, late_return, no_show, payment_issue, other]
 *               description:
 *                 type: string
 *                 minLength: 20
 *                 maxLength: 2000
 *     responses:
 *       201:
 *         description: Dispute submitted
 *       409:
 *         description: Dispute already exists for this booking
 *
 *   get:
 *     summary: Get all disputes (admin only)
 *     description: |
 *       **Evidence URLs are signed and expire after one hour.** The `disputes/` prefix is not
 *       public — evidence is damage claims, not catalogue photos — so each read returns freshly signed
 *       links plus `evidenceUrlsExpireAt`. Re-fetch the dispute for new links rather than caching them.
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [open, under_review, resolved_for_renter, resolved_for_owner, resolved_mutually, closed]
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *     responses:
 *       200:
 *         description: All disputes retrieved
 */

/**
 * @swagger
 * /disputes/my:
 *   get:
 *     summary: Disputes I am part of (either side)
 *     description: |
 *       Every dispute where the caller is **either** the reporter or the person reported against.
 *       Before 2026-09-30 it returned only disputes the caller had filed, so nobody could see a
 *       dispute raised against them even though they are allowed to read it and add evidence.
 *
 *       Each row carries **`myRole`**: `reporter` or `reported_against`. Both parties are populated,
 *       so a list can name who filed it. Narrow to one side with `role`.
 *
 *       `status` is honoured (it was accepted and then silently ignored, so every filter tab showed
 *       the same list). An unrecognised value answers 400 rather than returning everything.
 *
 *       **Evidence URLs are signed and expire after one hour.** The `disputes/` prefix is not
 *       public — evidence is damage claims, not catalogue photos — so each read returns freshly signed
 *       links plus `evidenceUrlsExpireAt`. Re-fetch the dispute for new links rather than caching them.
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [open, under_review, resolved_for_renter, resolved_for_owner, resolved_mutually, closed]
 *       - in: query
 *         name: role
 *         description: Which side to list. Defaults to both.
 *         schema: { type: string, enum: [reporter, against, all], default: all }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *     responses:
 *       200:
 *         description: My disputes retrieved
 *       400:
 *         description: Unknown status or role
 */

/**
 * @swagger
 * /disputes/{id}:
 *   get:
 *     summary: Get dispute details
 *     description: |
 *       Readable by either party. The response carries `myRole` (`reporter` or
 *       `reported_against`).
 *
 *       **Evidence URLs are signed and expire after one hour.** The `disputes/` prefix is not
 *       public — evidence is damage claims, not catalogue photos — so each read returns freshly signed
 *       links plus `evidenceUrlsExpireAt`. Re-fetch the dispute for new links rather than caching them.
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Dispute retrieved
 *       403:
 *         description: Access denied
 */

/**
 * @swagger
 * /disputes/{id}/evidence:
 *   post:
 *     summary: Upload evidence photos for a dispute
 *     description: |
 *       Either party, while the dispute is `open` or `under_review`. Up to 5 images per request,
 *       JPEG/PNG/WebP, 5MB each; a wrong field name, an oversized file or a non-image answers 400.
 *
 *       The response is the updated dispute, with **signed** evidence URLs valid for one hour — the
 *       raw S3 URL is stored but is not publicly readable.
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               evidence:
 *                 type: array
 *                 items: { type: string, format: binary }
 *     responses:
 *       200:
 *         description: Evidence uploaded
 */

/**
 * @swagger
 * /disputes/{id}/cancel:
 *   put:
 *     summary: Cancel a dispute (reporter only, open disputes only)
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Dispute cancelled
 */

/**
 * @swagger
 * /disputes/admin/{id}:
 *   get:
 *     summary: Get any dispute by ID (admin only)
 *     description: |
 *       **Evidence URLs are signed and expire after one hour.** The `disputes/` prefix is not
 *       public — evidence is damage claims, not catalogue photos — so each read returns freshly signed
 *       links plus `evidenceUrlsExpireAt`. Re-fetch the dispute for new links rather than caching them.
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Dispute retrieved
 */

/**
 * @swagger
 * /disputes/admin/{id}/resolve:
 *   put:
 *     summary: Resolve a dispute (admin only)
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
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
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [resolved_for_renter, resolved_for_owner, resolved_mutually, closed]
 *               adminNote: { type: string }
 *     responses:
 *       200:
 *         description: Dispute resolved
 */

/**
 * @swagger
 * /disputes/admin/{id}/status:
 *   put:
 *     summary: Update dispute status (admin only)
 *     description: |
 *       Validated against the status list since 2026-09-30. It previously had **no validator at all**,
 *       so any string was written straight onto the document and a single typo hid the dispute from
 *       every admin status filter with no error anywhere.
 *
 *       Use `PUT /disputes/admin/{id}/resolve` to close a dispute with an outcome and notify both
 *       parties; this route is for moving it to `under_review` and similar.
 *     tags: [Disputes]
 *     security:
 *       - BearerAuth: []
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
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [open, under_review, resolved_for_renter, resolved_for_owner, resolved_mutually, closed]
 *     responses:
 *       200:
 *         description: Status updated
 */

/**
 * @swagger
 * /disputes/claims/open/{bookingId}:
 *   post:
 *     tags: [Disputes]
 *     summary: Raise a claim (section 4)
 *     description: >
 *       A claim **is** a dispute, so it appears in `GET /disputes/my` and the admin dispute queue
 *       alongside everything else, and it inherits the evidence upload at
 *       `POST /disputes/{id}/evidence` and the signed reads.
 *
 *
 *       **Opening a claim moves no money.** It returns `suggestedRemedy` — a figure and a sentence
 *       of reasoning for an administrator. Their rule for "not handed over" is unconditional at
 *       100%, and it is still not automatic: a claim is one party's unverified account, and their
 *       own brief says Atussa checks the proof. Only `PUT /disputes/admin/claims/{id}/decide` moves
 *       anything.
 *
 *
 *       **Who may raise what is fixed by the stage.** The renter argues about getting the item, the
 *       owner about getting it back:
 *
 *
 *       | Stage | Who | Reasons | Window | Remedy comes from |
 *       |---|---|---|---|---|
 *       | `at_pickup` | renter | `not_handed_over`, `item_not_as_described` | 24h after handover | the rental payment, in full |
 *       | `during_rental` | renter | `stopped_working`, `item_not_as_described` | handover recorded, no return yet | the rental payment, pro-rata on unused days |
 *       | `after_return` | owner | `item_damaged`, `item_not_returned`, `late_return` | 24h after `returned.at` | the **deposit hold** |
 *
 *
 *       `amountClaimedCents` is required for `after_return` and ignored elsewhere. It is **capped by
 *       the hold**, and asking above it is refused with the cap named rather than silently reduced —
 *       an owner who asked for $400 and saw a $200 claim would read the difference as Atussa taking
 *       a cut.
 *
 *
 *       **One claim per booking per reporter per stage.** Deliberately per stage: a renter whose
 *       pickup complaint was settled must still be able to claim when the item breaks three days
 *       later. Those are two events about two different things.
 *
 *
 *       A claim at `at_pickup` or `during_rental` **freezes that booking's payout** while it is
 *       open — per booking, never per owner. An `after_return` claim does not, because section 3
 *       forbids making the rental payment wait on a claims window and the deposit is a separate
 *       authorization.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: bookingId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [stage, reason, description]
 *             properties:
 *               stage: { type: string, enum: [at_pickup, during_rental, after_return] }
 *               reason:
 *                 type: string
 *                 enum: [not_handed_over, item_not_as_described, stopped_working, item_damaged, item_not_returned, late_return]
 *               description: { type: string, minLength: 10, maxLength: 2000 }
 *               amountClaimedCents:
 *                 type: integer
 *                 description: Required for `after_return`. Capped by the deposit held.
 *     responses:
 *       201:
 *         description: >
 *           Raised. Carries `suggestedRemedy` (`refundCents`, `basis`, `unusedDays`,
 *           `apportionable`), `respondBy` (48 hours) and `freezesPayout`.
 *       400:
 *         description: Wrong reason for the stage, outside the window, over the deposit, or no deposit held.
 *       403:
 *         description: The wrong party for this stage.
 *       409:
 *         description: You have already claimed at this stage.
 */

/**
 * @swagger
 * /disputes/claims:
 *   get:
 *     tags: [Disputes]
 *     summary: My claims, both sides
 *     description: >
 *       Every claim this member is party to, tagged `myRole` (`claimant` or `responding`) and
 *       `responseOverdue`. Ordinary disputes with no `claimStage` are **not** returned here — use
 *       `GET /disputes/my` for those.
 *
 *
 *       `responseOverdue` is computed on read rather than stored, because it is a fact about now
 *       rather than about the claim: a stored flag would need a job to flip it and would be wrong
 *       for the minutes between the deadline and the tick.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: The claims, newest first.
 */

/**
 * @swagger
 * /disputes/claims/{id}/respond:
 *   put:
 *     tags: [Disputes]
 *     summary: Answer a claim raised against you
 *     description: >
 *       One reply, not a thread, and only from the party the claim is against. Moves the claim to
 *       `under_review`.
 *
 *
 *       **A late answer is accepted and recorded as late.** Their rule gives 48 hours and says
 *       Atussa decides after that; it does not say a late answer is discarded. Refusing it would
 *       mean an administrator ruling while the reply sat rejected in somebody's outbox. The response
 *       carries `respondedLate`.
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
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 10, maxLength: 2000 }
 *     responses:
 *       200:
 *         description: Recorded. Carries `respondedLate`.
 *       400:
 *         description: Not a claim — it is an ordinary dispute.
 *       403:
 *         description: Not the party this claim is against.
 *       409:
 *         description: Already answered, or the claim is closed.
 */

/**
 * @swagger
 * /disputes/admin/claims:
 *   get:
 *     tags: [Admin]
 *     summary: The claim queue
 *     description: >
 *       Claims only, newest first, with both parties populated. Each row carries
 *       `responseOverdue` and `freezesPayout`, so an administrator can see at a glance which cases
 *       are holding somebody's money.
 *
 *
 *       Filter with `?stage=` and `?status=`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: stage
 *         schema: { type: string, enum: [at_pickup, during_rental, after_return] }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The queue.
 */

/**
 * @swagger
 * /disputes/admin/claims/{id}/decide:
 *   put:
 *     tags: [Admin]
 *     summary: Rule on a claim and settle it
 *     description: >
 *       **The only thing in section 4 that moves money.**
 *
 *
 *       Two pots, and they are not interchangeable:
 *
 *
 *       - **`refundCents`** comes out of the rental payment. Only `at_pickup` and `during_rental`
 *         claims settle here. The amount is recorded as owed and a ledger row is written; the
 *         refund itself goes out through `PUT /admin/payments/{id}/refund`, which is already the
 *         one place a refund is issued and already keeps `refundedAmount` in step with the unique
 *         payment index.
 *       - **`depositCapturedCents`** comes out of the deposit hold, through the one path that
 *         captures a hold, which already caps at what is held. Only `after_return` claims settle
 *         here.
 *
 *
 *       Sending the wrong pot for the stage is **refused**, not silently ignored: a dropped figure
 *       would leave the owner unpaid with nothing saying why.
 *
 *
 *       `note` is required with a floor of ten characters. This decision moves somebody's money and
 *       has to be defensible months later.
 *
 *
 *       The decision is recorded **before** the money is attempted and stays recorded if it fails —
 *       an administrator who ruled has ruled, and a bank error must not silently un-decide it.
 *       `outcome.settlementError` is where support looks.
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
 *             required: [inFavourOf, note]
 *             properties:
 *               refundCents: { type: integer, minimum: 0 }
 *               depositCapturedCents: { type: integer, minimum: 0 }
 *               inFavourOf: { type: string, enum: [renter, owner, split] }
 *               note: { type: string, minLength: 10, maxLength: 2000 }
 *     responses:
 *       200:
 *         description: Decided. Carries `outcome` and `settlementError` (null when the money moved).
 *       400:
 *         description: No reasoning, the wrong pot for the stage, or not a claim.
 *       409:
 *         description: Already decided.
 */
