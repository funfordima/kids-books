/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/unbound-method */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { BillingConfigService } from "./billing.config";
import type {
  BillingRepository,
  BillingSubscriptionRecord,
  StripeBillingClient
} from "./billing.interfaces";
import { BillingService } from "./billing.service";

const parent = {
  parentId: "11111111-1111-1111-1111-111111111111",
  email: "parent@example.com",
  role: "guardian" as const
};

const now = new Date("2026-12-21T12:00:00.000Z");
const past = new Date("2026-12-01T00:00:00.000Z");
const future = new Date("2027-01-15T00:00:00.000Z");

const stored = (
  overrides: Partial<BillingSubscriptionRecord>
): BillingSubscriptionRecord => ({
  id: "local-sub",
  userId: parent.parentId,
  stripeSubscriptionId: "sub_123",
  stripeCustomerId: "cus_existing",
  status: "ACTIVE",
  currentPeriodEnd: future,
  trialEndsAt: null,
  latestEventCreatedAt: past,
  ...overrides
});

const unix = (date: Date): number => Math.floor(date.getTime() / 1000);

const makeService = () => {
  const repository = {
    findUser: vi.fn(),
    setStripeCustomerId: vi.fn(),
    findBlockingSubscription: vi.fn(),
    hasUsedTrial: vi.fn(),
    findUserByStripeCustomerId: vi.fn().mockResolvedValue({
      id: parent.parentId,
      email: parent.email,
      stripeCustomerId: "cus_existing",
      subscriptionStatus: "ACTIVE"
    }),
    findSubscriptionByStripeId: vi.fn().mockResolvedValue(null),
    syncSubscription: vi.fn().mockResolvedValue(undefined),
    createWebhookReceipt: vi.fn().mockResolvedValue("created"),
    markWebhookProcessed: vi.fn().mockResolvedValue(undefined),
    markWebhookFailed: vi.fn().mockResolvedValue(undefined),
    getEntitlement: vi.fn().mockResolvedValue(null),
    listSubscriptionsMissingPeriodEnd: vi.fn().mockResolvedValue([])
  } as unknown as BillingRepository;
  const stripe = {
    retrieveCheckoutSession: vi.fn().mockResolvedValue({
      id: "cs_123",
      client_reference_id: parent.parentId,
      payment_status: "paid"
    } as Stripe.Checkout.Session),
    constructWebhookEvent: vi.fn(),
    retrieveSubscription: vi.fn()
  } as unknown as StripeBillingClient;
  const service = new BillingService(
    new BillingConfigService({
      STRIPE_SECRET_KEY: "sk_test_123",
      STRIPE_WEBHOOK_SECRET: "whsec_123",
      STRIPE_MONTHLY_PRICE_ID: "price_monthly",
      APP_ORIGIN: "https://kids.example"
    }),
    repository,
    stripe
  );

  return { repository, stripe, service };
};

// Stripe API 2025-12-15.clover: period fields live on the subscription items.
const subscriptionPayload = (
  items: ReadonlyArray<{ start?: Date; end?: Date }>,
  overrides: Record<string, unknown> = {}
): Stripe.Subscription =>
  ({
    id: "sub_123",
    customer: "cus_existing",
    status: "active",
    trial_start: unix(new Date("2026-12-01T00:00:00.000Z")),
    trial_end: unix(past),
    cancel_at: null,
    canceled_at: null,
    cancel_at_period_end: false,
    items: {
      data: items.map((item) => ({
        price: { id: "price_monthly" },
        ...(item.start ? { current_period_start: unix(item.start) } : {}),
        ...(item.end ? { current_period_end: unix(item.end) } : {})
      }))
    },
    ...overrides
  }) as unknown as Stripe.Subscription;

describe("BillingService entitlement bounds", () => {
  let repository: BillingRepository;
  let stripe: StripeBillingClient;
  let service: BillingService;

  beforeEach(() => {
    ({ repository, stripe, service } = makeService());
  });

  it("AC-1: allows ACTIVE after the trial date while the paid period runs (#98)", async () => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "ACTIVE", trialEndsAt: past, currentPeriodEnd: future })
    );

    await expect(service.getEntitlement(parent, now)).resolves.toEqual({
      allowed: true,
      status: "active"
    });
    await expect(service.assertCanGenerate(parent)).resolves.toBeUndefined();
  });

  it("AC-2: bounds TRIALING by the trial end only", async () => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "TRIALING", trialEndsAt: future, currentPeriodEnd: past })
    );
    await expect(service.getEntitlement(parent, now)).resolves.toEqual({
      allowed: true,
      status: "trialing"
    });

    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "TRIALING", trialEndsAt: past, currentPeriodEnd: future })
    );
    await expect(service.getEntitlement(parent, now)).resolves.toEqual({
      allowed: false,
      status: "trialing",
      reason: "subscription_expired"
    });
  });

  it("AC-3: refuses ACTIVE past its period end even with a future trial date", async () => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "ACTIVE", trialEndsAt: future, currentPeriodEnd: past })
    );

    await expect(service.getEntitlement(parent, now)).resolves.toEqual({
      allowed: false,
      status: "active",
      reason: "subscription_expired"
    });
  });

  it("keeps the strict boundary: access ends once the bound is passed", async () => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "ACTIVE", currentPeriodEnd: now })
    );
    await expect(service.getEntitlement(parent, now)).resolves.toMatchObject({
      allowed: true
    });
    await expect(
      service.getEntitlement(parent, new Date(now.getTime() + 1))
    ).resolves.toMatchObject({ allowed: false, reason: "subscription_expired" });
  });

  it("AC-6: fails closed for a missing bound", async () => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "ACTIVE", trialEndsAt: future, currentPeriodEnd: null })
    );
    await expect(service.getEntitlement(parent, now)).resolves.toEqual({
      allowed: false,
      status: "active",
      reason: "subscription_required"
    });

    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "TRIALING", trialEndsAt: null, currentPeriodEnd: future })
    );
    await expect(service.getEntitlement(parent, now)).resolves.toEqual({
      allowed: false,
      status: "trialing",
      reason: "subscription_required"
    });
  });

  it.each([
    "INCOMPLETE",
    "INCOMPLETE_EXPIRED",
    "PAST_DUE",
    "UNPAID",
    "PAUSED",
    "CANCELED",
    "INACTIVE",
    "SOMETHING_NEW"
  ])("AC-6: refuses %s even with future bounds", async (status) => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status, trialEndsAt: future, currentPeriodEnd: future })
    );

    const result = await service.getEntitlement(parent, now);

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("subscription_required");
    expect(Object.keys(result).sort()).toEqual(["allowed", "reason", "status"]);
  });

  it("AC-5: checkout verification uses the same decision for owner and non-owner", async () => {
    vi.mocked(repository.getEntitlement).mockResolvedValue(
      stored({ status: "ACTIVE", trialEndsAt: past, currentPeriodEnd: future })
    );

    await expect(service.verifyCheckoutSession(parent, "cs_123")).resolves.toEqual({
      sessionId: "cs_123",
      ownedByAuthenticatedParent: true,
      paymentStatus: "paid",
      subscriptionStatus: "active",
      entitlementAllowed: true
    });

    vi.mocked(stripe.retrieveCheckoutSession).mockResolvedValueOnce({
      id: "cs_other",
      client_reference_id: "22222222-2222-2222-2222-222222222222",
      payment_status: "paid"
    } as Stripe.Checkout.Session);
    await expect(
      service.verifyCheckoutSession(parent, "cs_other")
    ).resolves.toMatchObject({
      ownedByAuthenticatedParent: false,
      entitlementAllowed: false
    });
  });
});

describe("BillingService subscription sync from items", () => {
  let repository: BillingRepository;
  let stripe: StripeBillingClient;
  let service: BillingService;

  const send = async (subscription: Stripe.Subscription) => {
    vi.mocked(stripe.constructWebhookEvent).mockReturnValue({
      id: "evt_1",
      type: "customer.subscription.updated",
      created: unix(now),
      data: { object: { id: "sub_123" } }
    } as Stripe.Event);
    vi.mocked(stripe.retrieveSubscription).mockResolvedValue(subscription);
    await service.handleWebhook(Buffer.from("{}"), "sig");
  };

  beforeEach(() => {
    ({ repository, stripe, service } = makeService());
  });

  it("AC-4: stores period fields from the item and keeps the trial dates", async () => {
    const start = new Date("2026-12-10T00:00:00.000Z");
    await send(subscriptionPayload([{ start, end: future }]));

    expect(repository.syncSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ACTIVE",
        currentPeriodStart: start,
        currentPeriodEnd: future,
        trialEndsAt: past
      })
    );
  });

  it("uses the latest period among several items", async () => {
    const later = new Date("2027-02-15T00:00:00.000Z");
    await send(
      subscriptionPayload([
        { start: past, end: future },
        { start: past, end: later }
      ])
    );

    expect(repository.syncSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ currentPeriodEnd: later })
    );
  });

  it("AC-4: stores null without throwing when no item has period fields", async () => {
    await send(subscriptionPayload([{}]));
    await send(subscriptionPayload([]));

    expect(repository.syncSubscription).toHaveBeenCalledTimes(2);
    expect(repository.syncSubscription).toHaveBeenLastCalledWith(
      expect.objectContaining({
        currentPeriodStart: null,
        currentPeriodEnd: null
      })
    );
  });
});

describe("BillingService backfill of missing period ends", () => {
  let repository: BillingRepository;
  let stripe: StripeBillingClient;
  let service: BillingService;

  beforeEach(() => {
    ({ repository, stripe, service } = makeService());
  });

  it("AC-7: re-reads Stripe, stores the period end and keeps the event watermark", async () => {
    const row = stored({ currentPeriodEnd: null, trialEndsAt: past });
    vi.mocked(repository.listSubscriptionsMissingPeriodEnd).mockResolvedValue([row]);
    vi.mocked(stripe.retrieveSubscription).mockResolvedValue(
      subscriptionPayload([{ start: past, end: future }])
    );

    await expect(service.backfillMissingPeriodEnds()).resolves.toEqual({
      scanned: 1,
      updated: 1,
      unchanged: 0,
      failed: 0
    });
    expect(stripe.retrieveSubscription).toHaveBeenCalledWith("sub_123");
    expect(repository.syncSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: parent.parentId,
        currentPeriodEnd: future,
        latestEventCreatedAt: past
      })
    );
  });

  it("AC-7: is idempotent, reporting failures and still-missing ends without throwing", async () => {
    vi.mocked(repository.listSubscriptionsMissingPeriodEnd).mockResolvedValue([
      stored({ currentPeriodEnd: null, stripeSubscriptionId: "sub_a" }),
      stored({ currentPeriodEnd: null, stripeSubscriptionId: "sub_b" }),
      stored({ currentPeriodEnd: null, stripeSubscriptionId: null })
    ]);
    vi.mocked(stripe.retrieveSubscription)
      .mockResolvedValueOnce(subscriptionPayload([{}]))
      .mockRejectedValueOnce(new Error("resource_missing"));

    await expect(service.backfillMissingPeriodEnds()).resolves.toEqual({
      scanned: 3,
      updated: 0,
      unchanged: 1,
      failed: 2
    });
    expect(repository.syncSubscription).not.toHaveBeenCalled();

    vi.mocked(repository.listSubscriptionsMissingPeriodEnd).mockResolvedValue([]);
    await expect(service.backfillMissingPeriodEnds()).resolves.toEqual({
      scanned: 0,
      updated: 0,
      unchanged: 0,
      failed: 0
    });
  });
});
