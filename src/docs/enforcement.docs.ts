/**
 * Account enforcement — sections 7.4 and 7.5 of the client's November 2026 brief.
 *
 * COMMENT-ONLY FILE. Do not add a statement here, not even `export {}` — see DO-NOT #12b.
 */

/**
 * @swagger
 * /admin/users/{id}/ban:
 *   put:
 *     tags: [Admin]
 *     summary: Close an account
 *     description: >
 *       Section 7.4. **`reason` and `note` are now required** — a change from the previous
 *       body-less call. Their brief: *"Staff decide by hand, after talking with the member. Save
 *       the date and a note of that conversation."* The note is written to an append-only record
 *       alongside who decided and when, readable at `GET /admin/users/{id}/actions`.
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
 *             required: [reason, note]
 *             properties:
 *               reason:
 *                 type: string
 *                 enum: [deal_outside_app, suspected_fraud, abuse_or_harassment, prohibited_item, identity_or_age, member_request, other]
 *               note:
 *                 type: string
 *                 minLength: 10
 *                 maxLength: 2000
 *                 description: What was discussed with the member.
 *     responses:
 *       200: { description: Account closed }
 *       400: { description: Missing or too-short note, or an unknown reason }
 *       404: { description: User not found }
 */

/**
 * @swagger
 * /admin/users/{id}/unban:
 *   put:
 *     tags: [Admin]
 *     summary: Reopen an account
 *     description: >
 *       Takes a required `note`. Reversing a decision needs a reason on the record just as much
 *       as taking one did, and the original ban row is kept rather than edited.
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
 *             required: [note]
 *             properties:
 *               note: { type: string, minLength: 10, maxLength: 2000 }
 *     responses:
 *       200: { description: Account reopened }
 *       400: { description: Missing or too-short note }
 */

/**
 * @swagger
 * /admin/users/{id}/freeze-payouts:
 *   put:
 *     tags: [Admin]
 *     summary: Hold an owner's pending payouts
 *     description: >
 *       Section 7.5 — *"we need to be able to suspend the account, freeze the payments waiting to
 *       be paid."* Separate from a ban on purpose: freezing money and closing an account are
 *       different decisions with different evidence.
 *
 *
 *       **Nothing is cancelled.** `release-owner-payouts` skips a frozen owner and counts them as
 *       `skipped_owner_payouts_frozen`; the money stays due and goes out on the next tick after
 *       the freeze is lifted, so an investigation that clears somebody does not also cost them
 *       their earnings.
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
 *             required: [reason, note]
 *             properties:
 *               reason:
 *                 type: string
 *                 enum: [deal_outside_app, suspected_fraud, abuse_or_harassment, prohibited_item, identity_or_age, member_request, other]
 *               note: { type: string, minLength: 10, maxLength: 2000 }
 *     responses:
 *       200: { description: Payouts frozen }
 *       400: { description: Missing or too-short note, or an unknown reason }
 */

/**
 * @swagger
 * /admin/users/{id}/unfreeze-payouts:
 *   put:
 *     tags: [Admin]
 *     summary: Release an owner's held payouts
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
 *             required: [note]
 *             properties:
 *               note: { type: string, minLength: 10, maxLength: 2000 }
 *     responses:
 *       200: { description: Payouts released }
 */

/**
 * @swagger
 * /admin/users/{id}/actions:
 *   get:
 *     tags: [Admin]
 *     summary: An account's enforcement history
 *     description: >
 *       Append-only, newest first: every ban, unban, freeze and release, with the administrator
 *       who decided, the reason, the note and the date. This is what section 7.4 means by saving
 *       the conversation, and what somebody reads before deciding on the account again.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20 }
 *     responses:
 *       200: { description: Account actions retrieved }
 */
