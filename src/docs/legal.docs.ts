/**
 * Legal documents and acceptance — section 6.4 of the client's November 2026 brief.
 *
 * COMMENT-ONLY FILE. Do not add a statement here, not even `export {}` — see DO-NOT #12b.
 */

/**
 * @swagger
 * /legal:
 *   get:
 *     tags: [Legal]
 *     summary: The current version of every legal document
 *     description: Public. A prospective member has to read the terms before agreeing to them.
 *     responses:
 *       200: { description: Documents retrieved }
 */

/**
 * @swagger
 * /legal/{slug}:
 *   get:
 *     tags: [Legal]
 *     summary: Read one document
 *     description: >
 *       Public. **French unless English is asked for** — section 6.5 makes French the primary
 *       text, which is the reverse of the rest of this API. Pass `?lang=en` or an
 *       `Accept-Language` header. A version published in French alone serves French and says so
 *       in `language`, so an acceptance records what was actually read.
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema:
 *           type: string
 *           enum: [terms_of_use, privacy_policy, rental_policy, claims_policy, learn_more]
 *       - in: query
 *         name: lang
 *         schema: { type: string, enum: [fr, en] }
 *     responses:
 *       200: { description: Document retrieved }
 *       404: { description: Nothing published under that slug yet }
 */

/**
 * @swagger
 * /legal/pending:
 *   get:
 *     tags: [Legal]
 *     summary: What this member still has to accept
 *     description: >
 *       Drives the prompt at **every** setting of `TERMS_ENFORCEMENT`, including `off` — so the
 *       app can ask people to review new terms long before anything is refused. `firstTime`
 *       distinguishes somebody who has never accepted from somebody on an older version.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Pending acceptances retrieved }
 */

/**
 * @swagger
 * /legal/accept:
 *   post:
 *     tags: [Legal]
 *     summary: Record that this member ticked the box
 *     description: >
 *       Section 6.4 rule 4 — stores who, which document, which version, which language and when.
 *
 *
 *       **There is no `version` field, deliberately.** The version is resolved server-side from
 *       what is currently published. A client that could name its own would be able to record an
 *       acceptance of something the person never saw, which is the one thing this exists to make
 *       impossible.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [slug, context]
 *             properties:
 *               slug:
 *                 type: string
 *                 enum: [terms_of_use, privacy_policy, rental_policy, claims_policy, learn_more]
 *               context:
 *                 type: string
 *                 enum: [signup, publish_listing, booking, reaccept]
 *               language: { type: string, enum: [fr, en], default: fr }
 *               subject:
 *                 type: string
 *                 description: The listing or booking it was ticked for, where there is one.
 *     responses:
 *       201: { description: Acceptance recorded }
 *       404: { description: Nothing published under that slug yet }
 */

/**
 * @swagger
 * /legal/my-acceptances:
 *   get:
 *     tags: [Legal]
 *     summary: This member's own acceptance history
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Acceptances retrieved }
 */

/**
 * @swagger
 * /admin/legal/{slug}/versions:
 *   get:
 *     tags: [Admin]
 *     summary: Every version of a document, newest first
 *     description: Section 6.4 rule 6 — every old version is kept, with who published it and when.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Versions retrieved }
 *   post:
 *     tags: [Admin]
 *     summary: Publish a new version
 *     description: >
 *       **This is the answer to their question in section 6.4** — *"can we update the legal
 *       documents ourselves, without you and without a new app version?"* Yes. Publishing is a
 *       database write that takes effect on the next request.
 *
 *
 *       An existing version number is **refused with 409**, never overwritten: people have
 *       accepted that text and the record has to show what they saw. Publish a new number
 *       instead. Every member is then prompted to accept it (rule 5).
 *
 *
 *       French is required, English optional — section 6.5.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [version, title, content]
 *             properties:
 *               version: { type: string, example: "1.3" }
 *               title:
 *                 type: object
 *                 required: [fr]
 *                 properties:
 *                   fr: { type: string }
 *                   en: { type: string }
 *               content:
 *                 type: object
 *                 required: [fr]
 *                 properties:
 *                   fr: { type: string }
 *                   en: { type: string }
 *               changeNote: { type: string, maxLength: 1000 }
 *     responses:
 *       201: { description: Version published }
 *       409: { description: That version number already exists }
 */

/**
 * @swagger
 * /admin/users/{id}/acceptances:
 *   get:
 *     tags: [Admin]
 *     summary: What this member accepted, and when
 *     description: >
 *       Section 6.4's stated purpose — *"if there is a dispute, we must be able to prove what the
 *       person accepted, and when."* Newest first, with the version and the language they read.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Acceptances retrieved }
 */
