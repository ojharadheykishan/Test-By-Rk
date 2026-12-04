const express = require("express");
const crypto = require("node:crypto");
const Razorpay = require("razorpay");
const { z } = require("zod");
const { validate } = require("../middleware/validate");
const { HttpError } = require("../middleware/errors");

function safeEqualHex(expected, actual) {
  if (!/^[a-f0-9]+$/i.test(actual || "") || expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
}

function createPaymentRouter(db, env) {
  const router = express.Router();
  router.get("/plans", async (_req, res) => {
    const plans = await db.plan.findMany({ where: { isActive: true }, select: { id: true, name: true, amountPaise: true, durationDays: true }, orderBy: { amountPaise: "asc" } });
    return res.json({ data: plans });
  });
  router.post("/orders", validate(z.object({ planId: z.string().min(1) })), async (req, res) => {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Online payments are not configured.");
    const plan = await db.plan.findFirst({ where: { id: req.body.planId, isActive: true } });
    if (!plan) throw new HttpError(404, "PLAN_NOT_FOUND", "This subscription plan is unavailable.");
    const subscription = await db.subscription.create({ data: { userId: req.user.id, planId: plan.id, status: "PENDING" } });
    const payment = await db.payment.create({
      data: { userId: req.user.id, planId: plan.id, subscriptionId: subscription.id, amountPaise: plan.amountPaise, currency: "INR" }
    });
    try {
      const razorpay = new Razorpay({ key_id: env.RAZORPAY_KEY_ID, key_secret: env.RAZORPAY_KEY_SECRET });
      const order = await razorpay.orders.create({
        amount: plan.amountPaise,
        currency: "INR",
        receipt: payment.id,
        notes: { paymentId: payment.id, subscriptionId: subscription.id, userId: req.user.id }
      });
      await db.payment.update({ where: { id: payment.id }, data: { providerOrderId: order.id } });
      return res.status(201).json({ data: { orderId: order.id, amount: order.amount, currency: order.currency, keyId: env.RAZORPAY_KEY_ID, paymentId: payment.id } });
    } catch (error) {
      await db.$transaction([
        db.payment.update({ where: { id: payment.id }, data: { status: "FAILED" } }),
        db.subscription.update({ where: { id: subscription.id }, data: { status: "CANCELLED" } })
      ]);
      throw error;
    }
  });
  router.post("/verify", validate(z.object({
    razorpay_order_id: z.string().min(1),
    razorpay_payment_id: z.string().min(1),
    razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i)
  })), async (req, res) => {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Online payments are not configured.");
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
    const payment = await db.payment.findFirst({ where: { providerOrderId: orderId, userId: req.user.id }, include: { plan: true, subscription: true } });
    if (!payment) throw new HttpError(404, "PAYMENT_NOT_FOUND", "This payment order was not found.");
    if (payment.status === "CAPTURED") return res.json({ data: { payment, subscription: payment.subscription, alreadyVerified: true } });
    const expected = crypto.createHmac("sha256", env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest("hex");
    if (!safeEqualHex(expected, signature)) throw new HttpError(400, "INVALID_PAYMENT_SIGNATURE", "Payment verification failed.");
    const razorpay = new Razorpay({ key_id: env.RAZORPAY_KEY_ID, key_secret: env.RAZORPAY_KEY_SECRET });
    const providerPayment = await razorpay.payments.fetch(paymentId);
    if (providerPayment.order_id !== orderId || providerPayment.amount !== payment.amountPaise || providerPayment.currency !== payment.currency || providerPayment.status !== "captured") {
      throw new HttpError(409, "PAYMENT_NOT_CAPTURED", "Payment has not been captured for the expected order and amount.");
    }
    const startsAt = new Date(), expiresAt = new Date(startsAt.getTime() + payment.plan.durationDays * 86400000);
    const updated = await db.$transaction(async tx => {
      const savedPayment = await tx.payment.update({
        where: { id: payment.id },
        data: { providerPaymentId: paymentId, status: "CAPTURED", verifiedAt: startsAt }
      });
      const subscription = await tx.subscription.update({
        where: { id: payment.subscriptionId },
        data: { status: "ACTIVE", startsAt, expiresAt }
      });
      await tx.auditLog.create({ data: { actorId: req.user.id, action: "PAYMENT_VERIFIED", entity: "Payment", entityId: payment.id } });
      return { payment: savedPayment, subscription };
    });
    return res.json({ data: updated });
  });
  router.get("/history/me", async (req, res) => {
    const payments = await db.payment.findMany({
      where: { userId: req.user.id },
      select: { id: true, amountPaise: true, currency: true, status: true, createdAt: true, verifiedAt: true, plan: { select: { name: true } }, subscription: { select: { status: true, startsAt: true, expiresAt: true } } },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    return res.json({ data: payments });
  });
  return router;
}

function createWebhookRouter(db, env) {
  const router = express.Router();
  router.post("/", async (req, res) => {
    if (!env.RAZORPAY_WEBHOOK_SECRET) throw new HttpError(503, "WEBHOOK_NOT_CONFIGURED", "Payment webhooks are not configured.");
    const signature = req.get("x-razorpay-signature") || "";
    const expected = crypto.createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET).update(req.rawBody || Buffer.alloc(0)).digest("hex");
    if (!safeEqualHex(expected, signature)) throw new HttpError(400, "INVALID_WEBHOOK_SIGNATURE", "Webhook signature verification failed.");
    const event = req.body.event;
    if (!["payment.captured", "payment.failed"].includes(event)) return res.json({ received: true, ignored: true });
    const providerPayment = req.body.payload?.payment?.entity;
    if (!providerPayment?.order_id) return res.json({ received: true, ignored: true });
    const payment = await db.payment.findFirst({ where: { providerOrderId: providerPayment.order_id }, include: { plan: true } });
    if (!payment) return res.json({ received: true, ignored: true });
    if (event === "payment.captured" && providerPayment.amount === payment.amountPaise && providerPayment.currency === payment.currency) {
      const startsAt = new Date(), expiresAt = new Date(startsAt.getTime() + payment.plan.durationDays * 86400000);
      await db.$transaction(async tx => {
        const claimed = await tx.payment.updateMany({
          where: { id: payment.id, status: { in: ["CREATED", "AUTHORIZED"] } },
          data: { status: "CAPTURED", providerPaymentId: providerPayment.id, verifiedAt: startsAt }
        });
        if (claimed.count) await tx.subscription.update({ where: { id: payment.subscriptionId }, data: { status: "ACTIVE", startsAt, expiresAt } });
      });
    } else if (event === "payment.failed") {
      await db.$transaction([
        db.payment.updateMany({ where: { id: payment.id, status: { in: ["CREATED", "AUTHORIZED"] } }, data: { status: "FAILED" } }),
        db.subscription.updateMany({ where: { id: payment.subscriptionId, status: "PENDING" }, data: { status: "CANCELLED" } })
      ]);
    }
    return res.json({ received: true });
  });
  return router;
}

module.exports = { createPaymentRouter, createWebhookRouter, safeEqualHex };
