/**
 * Report endpoints — section 7.6 of the client's November 2026 brief.
 *
 * COMMENT-ONLY FILE. Do not add a statement here, not even `export {}` — see DO-NOT #12b: a single
 * statement makes tsc emit a module and silently drops every @swagger block from the production
 * spec, which is scanned out of `dist/docs/*.js`.
 */

/**
 * @swagger
 * /items/{id}/report:
 *   post:
 *     tags: [Items]
 *     summary: Report a listing
 *     description: >
 *       Files a report against a listing. The report is recorded against the listing's **owner**,
 *       so one administrator queue covers reports on profiles, listings, messages and reviews.
 *       One report per reporter per listing; a second is a 409.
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
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *                 enum: [spam, fake_profile, harassment, inappropriate_content, scam, other]
 *               description: { type: string, maxLength: 500 }
 *     responses:
 *       201: { description: Report submitted }
 *       400: { description: Invalid reason, malformed id, or your own listing }
 *       404: { description: Item not found }
 *       409: { description: You have already reported this listing }
 */

/**
 * @swagger
 * /reviews/{id}/report:
 *   post:
 *     tags: [Reviews]
 *     summary: Report a review
 *     description: >
 *       Files a report against a review, recorded against its author. Section 7.7 lets staff
 *       remove a review that is insulting, discriminatory or defamatory; this is how one reaches
 *       them.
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
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *                 enum: [spam, fake_profile, harassment, inappropriate_content, scam, other]
 *               description: { type: string, maxLength: 500 }
 *     responses:
 *       201: { description: Report submitted }
 *       400: { description: Invalid reason, malformed id, or your own review }
 *       404: { description: Review not found }
 *       409: { description: You have already reported this review }
 */

/**
 * @swagger
 * /chats/{id}/messages/{msgId}/report:
 *   post:
 *     tags: [Chat]
 *     summary: Report a message
 *     description: >
 *       Files a report against one message, recorded against its sender. The conversation is
 *       filled in from the message itself, so an administrator can open the thread the message
 *       sits in. Two different messages from the same person are two reports, not a duplicate.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: Conversation id
 *       - in: path
 *         name: msgId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *                 enum: [spam, fake_profile, harassment, inappropriate_content, scam, other]
 *               description: { type: string, maxLength: 500 }
 *     responses:
 *       201: { description: Report submitted }
 *       400: { description: Invalid reason, malformed id, or your own message }
 *       404: { description: Message not found }
 *       409: { description: You have already reported this message }
 */
