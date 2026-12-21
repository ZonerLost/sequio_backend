import swaggerJsdoc from "swagger-jsdoc";
import { ENV } from "./env";

const options: swaggerJsdoc.Options = {
  definition: {
    openapi: "3.0.0",
    info: {
        title: "Seqouia API",
        version: "1.0.0",
        description:
            "Peer-to-peer rental marketplace API for the Quebec market. Built with Node.js, TypeScript, and MongoDB.",
        contact: {
            name: "Seqouia Support",
            email: "seqouia@gmail.com",
        },
    },
    servers: [
      {
        url: `http://localhost:${ENV.PORT}/api/${ENV.API_VERSION}`,
        description: "Local Development Server",
      },
      {
        url: `https://au2p3vkiqi.us-east-1.awsapprunner.com/api/${ENV.API_VERSION}`,
        description: "Production Server",
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "Enter your access token. Get it from /auth/login or /auth/register endpoints.",
        },
      },
      schemas: {
        // ─── Auth Schemas ───────────────────────────────
        PhoneSendOtpRequest: {
          type: "object",
          required: ["phone"],
          properties: {
            phone: {
              type: "string",
              example: "+14161234567",
              description: "Phone number in international format",
            },
          },
        },
        PhoneVerifyOtpRequest: {
          type: "object",
          required: ["phone", "otp"],
          properties: {
            phone: { type: "string", example: "+14161234567" },
            otp: { type: "string", example: "482910", description: "6-digit OTP" },
            firstName: {
              type: "string",
              example: "John",
              description: "Required only for new users",
            },
            lastName: {
              type: "string",
              example: "Doe",
              description: "Required only for new users",
            },
          },
        },
        RegisterRequest: {
          type: "object",
          required: ["email", "password", "firstName", "lastName"],
          properties: {
            email: { type: "string", example: "john@example.com" },
            password: { type: "string", example: "Password123" },
            firstName: { type: "string", example: "John" },
            lastName: { type: "string", example: "Doe" },
            language: { type: "string", example: "en", description: "BCP 47 language code (e.g. en, fr, es, ar, zh)" },
          },
        },
        LoginRequest: {
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string", example: "john@example.com" },
            password: { type: "string", example: "Password123" },
          },
        },
        VerifyEmailRequest: {
          type: "object",
          required: ["email", "otp", "type"],
          properties: {
            email: { type: "string", example: "john@example.com" },
            otp: { type: "string", example: "123456" },
            type: {
              type: "string",
              enum: ["email_verification", "password_reset"],
              example: "email_verification",
            },
          },
        },
        ForgotPasswordRequest: {
          type: "object",
          required: ["email"],
          properties: {
            email: { type: "string", example: "john@example.com" },
          },
        },
        ResetPasswordRequest: {
          type: "object",
          required: ["email", "otp", "newPassword"],
          properties: {
            email: { type: "string", example: "john@example.com" },
            otp: { type: "string", example: "123456" },
            newPassword: { type: "string", example: "NewPassword123" },
          },
        },
        GoogleAuthRequest: {
          type: "object",
          required: ["idToken"],
          properties: {
            idToken: { type: "string", example: "google_id_token_here" },
            language: { type: "string", example: "en", description: "BCP 47 language code (e.g. en, fr, es, ar, zh)" },
          },
        },
        RefreshTokenRequest: {
          type: "object",
          required: ["refreshToken"],
          properties: {
            refreshToken: { type: "string", example: "refresh_token_here" },
          },
        },
        // ─── User Schemas ───────────────────────────────
        UpdateProfileRequest: {
          type: "object",
          properties: {
            email: { type: "string", format: "email", example: "john@example.com", description: "Phone-auth users only — sets real email and triggers verification OTP" },
            firstName: { type: "string", example: "John" },
            lastName: { type: "string", example: "Doe" },
            phone: { type: "string", example: "+14161234567" },
            bio: { type: "string", example: "I love renting outdoor gear.", maxLength: 500 },
            dateOfBirth: { type: "string", format: "date", example: "1995-06-15" },
            language: { type: "string", example: "en", description: "BCP 47 language code (e.g. en, fr, es, ar, zh)" },
            location: {
              type: "object",
              properties: {
                address: { type: "string", example: "123 Main Street" },
                city: { type: "string", example: "Montreal" },
                province: { type: "string", example: "Quebec" },
                country: { type: "string", example: "Canada" },
                coordinates: {
                  type: "object",
                  properties: {
                    lat: { type: "number", example: 45.5017 },
                    lng: { type: "number", example: -73.5673 },
                  },
                },
              },
            },
          },
        },
        // ─── Address Schemas ─────────────────────────────
        AddAddressRequest: {
          type: "object",
          required: ["label", "addressLine", "city", "province"],
          properties: {
            label: { type: "string", example: "Home", description: "e.g. Home, Work, Other" },
            addressLine: { type: "string", example: "123 Main Street" },
            city: { type: "string", example: "Montreal" },
            province: { type: "string", example: "Quebec" },
            country: { type: "string", example: "Canada", default: "Canada" },
            postalCode: { type: "string", example: "H3Z 2Y7" },
            coordinates: {
              type: "object",
              properties: {
                lat: { type: "number", example: 45.5017 },
                lng: { type: "number", example: -73.5673 },
              },
            },
          },
        },
        // ─── Schedule Schemas ─────────────────────────────
        DaySlot: {
          type: "object",
          required: ["enabled"],
          properties: {
            enabled: { type: "boolean", example: true },
            allDay: { type: "boolean", example: false, default: false },
            startTime: { type: "string", example: "09:00", description: "HH:MM format" },
            endTime: { type: "string", example: "18:00", description: "HH:MM format" },
          },
        },
        UpdateScheduleRequest: {
          type: "object",
          properties: {
            scheduleType: {
              type: "string",
              enum: ["recurring", "specific_dates"],
              default: "recurring",
              example: "recurring",
            },
            recurringDays: {
              type: "object",
              description: "Used when scheduleType is recurring",
              properties: {
                monday: { $ref: "#/components/schemas/DaySlot" },
                tuesday: { $ref: "#/components/schemas/DaySlot" },
                wednesday: { $ref: "#/components/schemas/DaySlot" },
                thursday: { $ref: "#/components/schemas/DaySlot" },
                friday: { $ref: "#/components/schemas/DaySlot" },
                saturday: { $ref: "#/components/schemas/DaySlot" },
                sunday: { $ref: "#/components/schemas/DaySlot" },
              },
            },
            specificDates: {
              type: "array",
              description: "Used when scheduleType is specific_dates",
              items: {
                allOf: [
                  { $ref: "#/components/schemas/DaySlot" },
                  {
                    type: "object",
                    required: ["date"],
                    properties: {
                      date: { type: "string", format: "date", example: "2026-06-15" },
                    },
                  },
                ],
              },
            },
          },
        },
        // ─── Item Schemas ───────────────────────────────
        DeliveryPricingTier: {
          type: "object",
          required: ["radius", "fee"],
          properties: {
            radius: { type: "number", example: 5, description: "Delivery radius in km" },
            fee: { type: "number", example: 10.0, description: "Delivery fee in CAD" },
          },
        },
        CreateItemRequest: {
          type: "object",
          required: ["title", "description", "category", "dailyRate", "location", "condition"],
          properties: {
            title: { type: "string", example: "Mountain Bike - Trek 820" },
            description: {
              type: "string",
              example: "Great mountain bike, perfect for trails and city riding.",
            },
            category: {
              type: "string",
              example: "sports",
              description:
                "Either vocabulary: one of the 20 legacy slugs, or a slug from GET /items/catalog.",
            },
            subCategory: {
              type: "string",
              example: "cycling",
              description: "Free text, read by nothing. Not the taxonomy — note the capital C.",
            },
            subcategory: {
              type: "string",
              example: "cycling",
              description:
                "Request only. A subcategory slug from the catalogue; folded into taxonomy.",
            },
            itemType: {
              type: "string",
              example: "bicycle",
              description:
                "Request only. An item type slug from the catalogue. Sending one is what makes eligibility enforceable — a prohibited or restricted type is refused with 422 and the policy reason.",
            },
            taxonomy: {
              type: "object",
              description:
                "Response only, server-maintained. Where the listing sits in the November 2026 catalogue. Every field is nullable: a listing with no honest place in the tree says so rather than being filed somewhere plausible.",
              properties: {
                category: { type: "string", nullable: true, example: "sports_fitness" },
                subcategory: { type: "string", nullable: true, example: "cycling" },
                itemType: { type: "string", nullable: true, example: "bicycle" },
                source: {
                  type: "string",
                  nullable: true,
                  enum: ["owner", "classified", "legacy_map", "admin"],
                  description: "Who decided: the owner, the classifier, or the legacy category map.",
                },
                classifiedAt: { type: "string", format: "date-time", nullable: true },
              },
            },
            dailyRate: { type: "number", example: 25 },
            weeklyRate: { type: "number", example: 140 },
            monthlyRate: { type: "number", example: 450 },
            depositAmount: { type: "number", example: 100, default: 0 },
            minRentalDays: { type: "integer", example: 1, default: 1 },
            maxRentalDays: { type: "integer", example: 30 },
            quantity: { type: "integer", example: 2, default: 1 },
            currency: { type: "string", example: "CAD", default: "CAD" },
            bookingType: {
              type: "string",
              enum: ["manual", "instant"],
              default: "manual",
              example: "manual",
              description: "manual = owner approves each request; instant = auto-confirmed",
            },
            condition: {
              type: "string",
              enum: ["new", "like_new", "good", "fair"],
              example: "like_new",
            },
            labels: {
              type: "object",
              description:
                "Display names for this listing's slugs, in the reading language — read-only, " +
                "and returned on every item read path (`GET /items`, `/items/feed`, `/items/:id`, " +
                "`/items/my-listings`). The language is `?lang=` if given, then `Accept-Language`, " +
                "then English. **Render these, do not build a label from the slug**: " +
                "`home_kitchen` is 'Home & Kitchen', not 'Home kitchen', and in French a slug " +
                "produces nothing usable. Every slug field keeps its exact value beside these — a " +
                "slug is the identifier, a label never is. A `null` means the catalogue has no name " +
                "for that slug (a retired node, or `category: \"other\"`, which has no home in the " +
                "tree): fall back to your own rendering. A node the client has not translated yet " +
                "returns its English name rather than a machine-made French one.",
              properties: {
                category: { type: "string", nullable: true, example: "Outils et rénovation" },
                subcategory: { type: "string", nullable: true, example: "Outils électriques" },
                itemType: { type: "string", nullable: true, example: "Perceuse" },
                condition: { type: "string", nullable: true, example: "Bon état" },
                language: { type: "string", enum: ["en", "fr"], example: "fr" },
              },
            },
            deliveryOptions: {
              type: "object",
              properties: {
                pickup: { type: "boolean", example: true, default: true },
                delivery: { type: "boolean", example: true, default: false },
                deliveryRadius: { type: "number", example: 15, description: "Simple single radius in km" },
                deliveryFee: { type: "number", example: 10.0 },
                deliveryPricing: {
                  type: "array",
                  description: "Multiple delivery tiers by radius",
                  items: { $ref: "#/components/schemas/DeliveryPricingTier" },
                },
              },
            },
            availability: {
              type: "object",
              properties: {
                availableFrom: { type: "string", format: "date", example: "2026-06-01" },
                availableTo: { type: "string", format: "date", example: "2026-09-30" },
              },
            },
            location: {
              type: "object",
              required: ["city", "province"],
              properties: {
                address: { type: "string", example: "123 Main St" },
                city: { type: "string", example: "Montreal" },
                province: { type: "string", example: "Quebec" },
                country: { type: "string", example: "Canada" },
                coordinates: {
                  type: "object",
                  properties: {
                    lat: { type: "number", example: 45.5017 },
                    lng: { type: "number", example: -73.5673 },
                  },
                },
                timeZone: {
                  type: "string",
                  example: "America/Toronto",
                  description:
                    "Rarely needed. The listing's time zone - the clock the cancellation windows " +
                    "are measured against - is derived from the coordinates on every read. Set " +
                    "this only to override a wrong derivation, which can happen within ~70 km of " +
                    "a zone boundary. Must be a real IANA name or the request is refused.",
                },
              },
            },
            tags: {
              type: "array",
              items: { type: "string" },
              example: ["bike", "mountain", "trek"],
            },
          },
        },
        UpdateAvailabilityRequest: {
          type: "object",
          properties: {
            isAvailable: { type: "boolean", example: true },
            availableFrom: { type: "string", format: "date", example: "2026-06-01" },
            availableTo: { type: "string", format: "date", example: "2026-09-30" },
            blockedDates: {
              type: "array",
              items: { type: "string", format: "date" },
              example: ["2026-07-04"],
            },
          },
        },
        // ─── Response Schemas ───────────────────────────
        SuccessResponse: {
          type: "object",
          properties: {
            success: { type: "boolean", example: true },
            message: { type: "string", example: "Operation successful" },
            data: { type: "object" },
          },
        },
        ErrorResponse: {
          type: "object",
          properties: {
            success: { type: "boolean", example: false },
            message: { type: "string", example: "Error message" },
            errors: { type: "array", items: { type: "string" } },
          },
        },
        PaginationMeta: {
          type: "object",
          properties: {
            page: { type: "number", example: 1 },
            limit: { type: "number", example: 10 },
            total: { type: "number", example: 100 },
            totalPages: { type: "number", example: 10 },
            hasNext: { type: "boolean", example: true },
            hasPrev: { type: "boolean", example: false },
          },
        },
      },
    },
    security: [{ BearerAuth: [] }],
    tags: [
      { name: "Auth", description: "Authentication endpoints" },
      { name: "Users", description: "User profile management" },
      { name: "Items", description: "Item listing management" },
      { name: "Bookings", description: "Booking management.\n\n**`status` and `paymentStatus` are independent.** `status` is the lifecycle\n(pending | accepted | active | completed | declined | cancelled) and says nothing about money;\n`paymentStatus` is unpaid | paid | failed | partially_refunded | paid_out | refunded. A paid booking stays `accepted`, so a client deciding\nwhether to offer Pay Now must check both - offering it on `status: accepted` alone kept the button\non screen after a successful charge. A second attempt is refused with 409, never double-charged.\n\n`paymentStatus` is written by the Stripe webhook (authoritative) and by POST /payments. It is\nabsent on bookings created before 2026-10-07; read a missing value as `unpaid`.\n\nTest for 'not unpaid', never for equality with 'paid'. `partially_refunded` is reachable now (a cancellation 24-48h before the start refunds half the rental automatically) and `paid_out` becomes reachable when the charge model is switched; a client checking only for 'paid' would offer Pay Now on both.\n\nNote that `active` is currently never set by any code path." },
      { name: "Reviews", description: "Reviews and ratings" },
      {
        name: "Chat",
        description: "In-app messaging. Chat is realtime over socket.io: connect to **https://d2gl4lhyqlw2e6.cloudfront.net** (NOT the REST origin) with the access\ntoken, as `auth.token` or an `Authorization: Bearer ...` header. App Runner, which serves REST, rejects WebSocket upgrades at its proxy; that CloudFront origin fronts the ECS service and carries WebSocket natively. Do NOT force a transport - let socket.io negotiate. Both origins serve the same backend, so one token works on either. See CHAT_REALTIME.md in the repo for a full client guide.\n\n**Server to client:** `new_message` ({ ...message, conversationId }), `conversation_updated`\n({ type: 'conversation', conversationId, lastMessage, unreadCount } or { type: 'notification', notification }), `messages_delivered`\n({ conversationId, messageIds, deliveredAt, recipientId }), `messages_read`\n({ conversationId, messageIds, readAt, readerId }), `message_deleted`\n({ conversationId, messageId, deletedBy }), `presence_update`\n({ userId, isOnline, lastSeenAt }, sent on connect and on disconnect), `user_typing` / `user_stop_typing`\n({ userId, conversationId }).\n\n**Client to server:** `join_conversation` (conversationId, optional ack gives { ok } or\n{ ok: false, error }), `leave_conversation` (conversationId), `typing` / `stop_typing`\n({ conversationId }).\n\nThe join and leave events take the id either bare or wrapped as { conversationId } — both work, so a\nclient need not care which. `typing` also accepts { conversationId, isTyping }, and `isTyping: false`\nis treated as `stop_typing`, because a client that models typing as one event with a flag would\notherwise leave the indicator on screen forever.\n\nThere is no `notification` event: in-app notifications arrive as `conversation_updated` with\n`type: 'notification'`. Listening for `notification` gets you silence.\n\nEvents are safe to emit the moment `connect` fires — handlers are attached before the server does\nany database work, so nothing is dropped in that window.\n\nA socket joins every conversation its user belongs to on connect, so messages arrive without\ncalling `join_conversation`; joining only matters for typing indicators. Every event names the conversation `conversationId`; a message also keeps its own\n`conversation` field and the two match. Messages carry `deliveredAt` once the\nrecipient is connected and `readAt` once they open the conversation. Deleting a message\nemits `message_deleted` and then `conversation_updated`, so the list preview and the\nunread badge stay correct without a resync.",
      },
      { name: "Eco Impact", description: "Environmental impact tracking and leaderboards" },
      { name: "Notifications", description: "In-app notifications" },
      { name: "Disputes", description: "Trust and safety - dispute management" },
      { name: "Payments", description: "Payment records and payment methods" },
      { name: "Dashboard", description: "User dashboard and stats" },
      { name: "Admin", description: "Admin panel endpoints (admin role required)" },
      { name: "Languages", description: "Supported app languages" },
    ],
  },
  apis: ["./src/docs/*.ts", "./dist/docs/*.js"],
};

export const swaggerSpec = swaggerJsdoc(options);