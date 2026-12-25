import mongoose from "mongoose";
import Stripe from "stripe";
import { env } from "../config/env.js";
import { Listing } from "../models/Listing.js";
import { Order } from "../models/Order.js";
import { Payment } from "../models/Payment.js";
import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";
import { toObjectId } from "../utils/objectId.js";

const zeroDecimalCurrencies = new Set([
  "bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf",
  "ugx", "vnd", "vuv", "xaf", "xof", "xpf",
]);

const amountInMinorUnits = (amount, currency) => {
  const exponent = zeroDecimalCurrencies.has(currency) ? 0 : 2;
  const value = Math.round(Number(amount) * (10 ** exponent));
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new HttpError(400, "Listing price cannot be charged by Stripe");
  }
  return value;
};

const currencyExponent = (currency) => zeroDecimalCurrencies.has(currency) ? 0 : 2;
const checkoutReservationMinutes = 35;

const plainOrder = (order) => ({
  ...order,
  id: String(order._id),
  listing: {
    id: String(order.listingId),
    title: order.listingTitle,
    image: order.listingImage || "",
    price: order.amount,
  },
});

export const createOrderService = ({
  stripe: stripeOverride,
  webhookSecret = env.stripeWebhookSecret,
  clientUrl = env.clientUrl,
  currency = env.stripeCurrency,
} = {}) => {
  const stripe = stripeOverride === undefined
    ? (env.stripeSecretKey ? new Stripe(env.stripeSecretKey) : null)
    : stripeOverride;

  const requireStripe = () => {
    if (!stripe) throw new HttpError(503, "Stripe checkout is not configured");
    return stripe;
  };

  const enrichOrders = async (orders) => {
    if (!orders.length) return [];
    const userIds = [...new Set(orders.flatMap((order) => [
      String(order.buyerId), String(order.sellerId),
    ]))];
    const users = await User.collection
      .find({ _id: { $in: userIds } }, { projection: { name: 1 } })
      .toArray();
    const names = new Map(users.map((user) => [String(user._id), user.name]));
    return orders.map((order) => ({
      ...plainOrder(order),
      buyer: { id: String(order.buyerId), name: names.get(String(order.buyerId)) || "Buyer" },
      seller: { id: String(order.sellerId), name: names.get(String(order.sellerId)) || "Seller" },
    }));
  };

  const checkoutBelongsToOrder = (session, order) => {
    const orderId = String(order._id);
    const metadataOrderId = session?.metadata?.orderId;
    const clientReferenceId = session?.client_reference_id;
    return session?.id === order.checkoutSessionId &&
      Boolean(metadataOrderId === orderId || clientReferenceId === orderId) &&
      (!metadataOrderId || metadataOrderId === orderId) &&
      (!clientReferenceId || clientReferenceId === orderId);
  };

  const getDashboardCheckoutState = async (order) => {
    if (order.paymentStatus === "paid") {
      return { dashboardPaymentStatus: "paid", dashboardOrderStatus: order.status, canCancelCheckout: false };
    }
    if (order.paymentStatus === "refunded") {
      return { dashboardPaymentStatus: "refunded", dashboardOrderStatus: order.status, canCancelCheckout: false };
    }

    let dashboardOrder = order;
    let legacyAbandonedPayment = null;
    if (order.status === "cancelled" && order.paymentStatus === "failed") {
      legacyAbandonedPayment = await Payment.findOne({ orderId: order._id }).lean();
      if (
        !legacyAbandonedPayment ||
        legacyAbandonedPayment.gatewayResponse?.source === "buyer_cancelled" ||
        legacyAbandonedPayment.amount !== order.amount ||
        !["pending", "failed"].includes(legacyAbandonedPayment.status) ||
        (order.checkoutSessionId && legacyAbandonedPayment.transactionId !== order.checkoutSessionId)
      ) {
        return {
          dashboardPaymentStatus: "failed",
          dashboardOrderStatus: "cancelled",
          canCancelCheckout: false,
          canContinuePayment: false,
        };
      }
      dashboardOrder = { ...order, status: "pending", paymentStatus: "unpaid" };
    } else if (order.paymentStatus === "failed" || order.status === "cancelled") {
      return {
        dashboardPaymentStatus: order.paymentStatus === "failed" ? "failed" : "cancelled",
        dashboardOrderStatus: order.status,
        canCancelCheckout: false,
      };
    }
    if (dashboardOrder.status !== "pending" || dashboardOrder.paymentStatus !== "unpaid") {
      return {
        dashboardPaymentStatus: "verification_unavailable",
        dashboardOrderStatus: dashboardOrder.status,
        canCancelCheckout: false,
      };
    }
    const pendingState = {
      dashboardPaymentStatus: "pending",
      dashboardOrderStatus: "pending",
      canCancelCheckout: false,
      canContinuePayment: true,
    };
    if (!stripe || !order.checkoutSessionId) {
      return pendingState;
    }

    let session;
    try {
      session = await stripe.checkout.sessions.retrieve(order.checkoutSessionId);
    } catch (error) {
      return pendingState;
    }

    if (!session) {
      return pendingState;
    }
    if (!checkoutBelongsToOrder(session, order)) {
      return { ...pendingState, canContinuePayment: false };
    }
    if (session.status === "complete" && session.payment_status === "paid") {
      const expectedAmount = amountInMinorUnits(order.amount, currency);
      const validAmount = session.amount_total === expectedAmount &&
        session.currency?.toLowerCase() === currency;
      if (validAmount) {
        try {
          let transitionOrder = dashboardOrder;
          if (legacyAbandonedPayment) {
            const restored = await restoreAbandonedOrder(order, legacyAbandonedPayment);
            if (!restored) throw new HttpError(409, "The abandoned order could not be restored safely");
            transitionOrder = restored.order;
          }
          const currentOrder = await applyPaidCheckout(
            transitionOrder,
            session,
            undefined,
            "verified_buyer_dashboard"
          );
          if (currentOrder?.paymentStatus === "paid") {
            return {
              dashboardPaymentStatus: "paid",
              dashboardOrderStatus: currentOrder.status,
              canCancelCheckout: false,
              canContinuePayment: false,
            };
          }
        } catch {
          // Keep showing a verification state if the paid transition cannot be applied safely.
        }
      }
      return {
        dashboardPaymentStatus: "verification_unavailable",
        dashboardOrderStatus: order.status,
        canCancelCheckout: false,
        canContinuePayment: false,
      };
    }
    if (session.status === "complete" && session.payment_status === "unpaid") {
      const payment = await Payment.findOne({ orderId: order._id })
        .select("gatewayResponse")
        .lean();
      if (
        legacyAbandonedPayment ||
        payment?.gatewayResponse?.eventType === "checkout.session.async_payment_failed"
      ) {
        return pendingState;
      }
      return {
        dashboardPaymentStatus: "processing",
        dashboardOrderStatus: order.status,
        canCancelCheckout: false,
        canContinuePayment: false,
      };
    }
    if (session.status === "expired" && session.payment_status === "unpaid") {
      return pendingState;
    }
    if (session.status === "open" && session.payment_status === "unpaid") {
      return { ...pendingState, canCancelCheckout: !legacyAbandonedPayment };
    }
    return pendingState;
  };

  const applyPaidCheckout = async (order, session, eventId, source) => {
    if (session.payment_status !== "paid") return null;
    const expectedAmount = amountInMinorUnits(order.amount, currency);
    if (session.amount_total !== expectedAmount || session.currency?.toLowerCase() !== currency) {
      throw new HttpError(400, "Stripe checkout amount does not match the order");
    }
    if (!checkoutBelongsToOrder(session, order)) {
      throw new HttpError(400, "Stripe checkout session does not match the order");
    }

    const payment = await Payment.findOne({
      orderId: order._id,
      transactionId: session.id,
      status: { $in: ["pending", "paid"] },
    }).lean();
    if (!payment || payment.amount !== order.amount) {
      const latestOrder = await Order.findById(order._id);
      if (latestOrder && (latestOrder.status !== "pending" || latestOrder.paymentStatus !== "unpaid")) {
        return latestOrder;
      }
      throw new HttpError(409, "The matching pending payment record is unavailable");
    }

    const paidOrder = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: "unpaid", status: "pending" },
      { $set: { paymentStatus: "paid", status: "confirmed" } },
      { returnDocument: "after" }
    );
    const currentOrder = paidOrder || await Order.findById(order._id);
    if (currentOrder?.paymentStatus !== "paid") return currentOrder;

    await Payment.updateOne(
      { orderId: order._id, transactionId: session.id, status: { $in: ["pending", "paid"] } },
      {
        $set: {
          status: "paid",
          gatewayResponse: {
            checkoutSessionId: session.id,
            ...(eventId ? { eventId } : {}),
            ...(source ? { source } : {}),
          },
        },
      }
    );
    await Listing.updateOne(
      {
        _id: currentOrder.listingId,
        status: { $in: ["approved", "sold"] },
        reservedOrderId: currentOrder._id,
      },
      {
        $set: { status: "sold", soldOrderId: currentOrder._id },
        $unset: { reservedOrderId: 1, reservationExpiresAt: 1 },
      }
    );
    return currentOrder;
  };

  const releaseUnpaidReservation = async (order) => {
    if (!order?._id || !order?.listingId) return false;
    const staleSoldRelease = await Listing.updateOne(
      {
        _id: order.listingId,
        status: "sold",
        reservedOrderId: order._id,
        $or: [{ soldOrderId: order._id }, { soldOrderId: null }],
      },
      {
        $set: { status: "approved" },
        $unset: { soldOrderId: 1, reservedOrderId: 1, reservationExpiresAt: 1 },
      }
    );
    if (staleSoldRelease.modifiedCount) return true;
    const released = await Listing.updateOne(
      { _id: order.listingId, status: "approved", reservedOrderId: order._id },
      { $unset: { reservedOrderId: 1, reservationExpiresAt: 1 } }
    );
    return released.modifiedCount > 0;
  };

  const restoreAbandonedOrder = async (order, payment) => {
    if (order.status === "pending" && order.paymentStatus === "unpaid") {
      return { order, payment };
    }
    if (
      order.status !== "cancelled" ||
      order.paymentStatus !== "failed" ||
      payment?.gatewayResponse?.source === "buyer_cancelled" ||
      !payment ||
      payment.amount !== order.amount ||
      !["pending", "failed"].includes(payment.status) ||
      (order.checkoutSessionId && payment.transactionId !== order.checkoutSessionId)
    ) {
      return null;
    }

    if (payment.status === "failed") {
      await Payment.updateOne(
        { _id: payment._id, status: "failed", transactionId: payment.transactionId },
        { $set: { status: "pending" } }
      );
    }
    const reopenedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        buyerId: order.buyerId,
        status: "cancelled",
        paymentStatus: "failed",
      },
      { $set: { status: "pending", paymentStatus: "unpaid" } },
      { returnDocument: "after" }
    ).lean();
    const currentOrder = reopenedOrder || await Order.findById(order._id).lean();
    const currentPayment = await Payment.findById(payment._id).lean();
    if (
      currentOrder?.status !== "pending" ||
      currentOrder.paymentStatus !== "unpaid" ||
      currentPayment?.status !== "pending"
    ) {
      return null;
    }
    return { order: currentOrder, payment: currentPayment };
  };

  const isMissingCheckoutSession = (error) =>
    error?.statusCode === 404 || error?.code === "resource_missing";

  const hasActiveCheckoutResumeLease = (payment) =>
    Number.isFinite(new Date(payment?.gatewayResponse?.checkoutResumeUntil).getTime()) &&
    new Date(payment.gatewayResponse.checkoutResumeUntil).getTime() > Date.now();

  const checkoutSessionInput = (order, expiresAt) => ({
    mode: "payment",
    line_items: [{
      quantity: 1,
      price_data: {
        currency,
        unit_amount: amountInMinorUnits(order.amount, currency),
        product_data: {
          name: order.listingTitle,
          ...(order.listingImage ? { images: [order.listingImage] } : {}),
        },
      },
    }],
    metadata: { orderId: String(order._id) },
    client_reference_id: String(order._id),
    success_url: `${clientUrl}/checkout/success?orderId=${order._id}`,
    cancel_url: `${clientUrl}/checkout/cancelled?orderId=${order._id}`,
    expires_at: Math.floor(expiresAt.getTime() / 1000),
  });

  const resolveOtherReservation = async (listing, stripeClient) => {
    if (!listing?.reservedOrderId) return;
    const reservedOrder = await Order.findById(listing.reservedOrderId).lean();
    if (!reservedOrder) throw new HttpError(409, "This listing is reserved by another buyer");

    if (reservedOrder.status === "cancelled" && reservedOrder.paymentStatus === "failed") {
      await releaseUnpaidReservation(reservedOrder);
      return;
    }
    if (reservedOrder.status !== "pending" || reservedOrder.paymentStatus !== "unpaid") {
      throw new HttpError(409, "This listing is reserved by another buyer");
    }
    if (!reservedOrder.checkoutSessionId) {
      throw new HttpError(409, "This listing is currently being purchased");
    }
    const payment = await Payment.findOne({ orderId: reservedOrder._id }).lean();
    if (hasActiveCheckoutResumeLease(payment)) {
      throw new HttpError(409, "This listing is currently being purchased");
    }

    let session;
    try {
      session = await stripeClient.checkout.sessions.retrieve(reservedOrder.checkoutSessionId);
    } catch (error) {
      if (!isMissingCheckoutSession(error)) {
        throw new HttpError(409, "This listing is currently being purchased. Try again shortly.");
      }
      await releaseUnpaidReservation(reservedOrder);
      return;
    }

    if (!session || (session.status === "expired" && session.payment_status === "unpaid")) {
      await releaseUnpaidReservation(reservedOrder);
      return;
    }
    if (session.status === "complete" && session.payment_status === "paid") {
      await applyPaidCheckout(reservedOrder, session);
    }
    throw new HttpError(409, "This listing is currently being purchased");
  };

  const reserveListingForOrder = async (order, expiresAt, stripeClient) => {
    let listing = await Listing.findById(order.listingId).lean();
    if (!listing) throw new HttpError(404, "Listing not found");
    if (listing.status === "sold") throw new HttpError(409, "Listing is no longer available");
    if (listing.reservedOrderId && String(listing.reservedOrderId) !== String(order._id)) {
      await resolveOtherReservation(listing, stripeClient);
      listing = await Listing.findById(order.listingId).lean();
    }
    if (!listing || listing.status !== "approved") {
      throw new HttpError(409, "Listing is no longer available");
    }
    if (String(listing.reservedOrderId || "") === String(order._id)) {
      await Listing.updateOne(
        { _id: listing._id, status: "approved", reservedOrderId: order._id },
        { $set: { reservationExpiresAt: expiresAt } }
      );
      return;
    }

    const claimed = await Listing.findOneAndUpdate(
      {
        _id: listing._id,
        status: "approved",
        reservedOrderId: null,
        soldOrderId: null,
      },
      { $set: { reservedOrderId: order._id, reservationExpiresAt: expiresAt } },
      { returnDocument: "after" }
    ).lean();
    if (!claimed) {
      const concurrentClaim = await Listing.findOne({
        _id: listing._id,
        status: "approved",
        reservedOrderId: order._id,
      }).lean();
      if (concurrentClaim) {
        await Listing.updateOne(
          { _id: listing._id, status: "approved", reservedOrderId: order._id },
          { $set: { reservationExpiresAt: expiresAt } }
        );
        return;
      }
      throw new HttpError(409, "Listing is no longer available");
    }
  };

  const markUnpaidOrderFailed = async (order, sessionId, eventId, source) => {
    const cancelled = await Order.findOneAndUpdate(
      { _id: order._id, checkoutSessionId: sessionId, paymentStatus: "unpaid", status: "pending" },
      { $set: { paymentStatus: "failed", status: "cancelled" } },
      { returnDocument: "after" }
    );
    const currentOrder = cancelled || await Order.findById(order._id);
    if (currentOrder?.paymentStatus === "failed" && currentOrder.status === "cancelled") {
      await Payment.updateOne(
        {
          orderId: order._id,
          ...(sessionId ? { transactionId: sessionId } : {}),
          status: { $in: ["pending", "failed"] },
        },
        {
          $set: {
            status: "failed",
            gatewayResponse: {
              ...(sessionId ? { checkoutSessionId: sessionId } : {}),
              ...(eventId ? { eventId } : {}),
              ...(source ? { source } : {}),
            },
          },
        }
      );
      await Listing.updateOne(
        {
          _id: currentOrder.listingId,
          status: { $in: ["approved", "sold"] },
          reservedOrderId: currentOrder._id,
        },
        {
          $set: { status: "approved" },
          $unset: { reservedOrderId: 1, reservationExpiresAt: 1, soldOrderId: 1 },
        }
      );
    }
    return currentOrder;
  };

  const getOrderList = async (userId, role, query) => {
    const ownerField = role === "seller" ? "sellerId" : "buyerId";
    const filter = { [ownerField]: toObjectId(userId) };
    if (role === "buyer") filter.buyerHistoryRemovedAt = null;
    if (query.status) filter.status = query.status;
    if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
    const { page, limit } = query;
    const [orders, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Order.countDocuments(filter),
    ]);
    let enriched = await enrichOrders(orders);
    if (role === "buyer") {
      enriched = await Promise.all(enriched.map(async (order) => ({
        ...order,
        ...await getDashboardCheckoutState(order),
      })));
    }
    return {
      orders: enriched,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  };

  const getOrder = async (orderId, userId, role) => {
    const ownerField = role === "seller" ? "sellerId" : "buyerId";
    const filter = {
      _id: toObjectId(orderId),
      [ownerField]: toObjectId(userId),
    };
    if (role === "buyer") filter.buyerHistoryRemovedAt = null;
    const order = await Order.findOne(filter).lean();
    return order ? (await enrichOrders([order]))[0] : null;
  };

  const verifyPaidCheckout = async (orderId, expectedBuyerId) => {
    const order = await Order.findOne({
      _id: toObjectId(orderId),
      buyerId: toObjectId(expectedBuyerId),
    }).lean();
    if (!order) return null;
    if (order.status === "cancelled" || order.paymentStatus === "failed") {
      throw new HttpError(409, "Cancelled or failed orders cannot be reconciled as paid");
    }
    if (!order.checkoutSessionId) {
      throw new HttpError(409, "Order has no Stripe checkout session");
    }

    const stripeClient = requireStripe();
    let session;
    try {
      session = await stripeClient.checkout.sessions.retrieve(order.checkoutSessionId);
    } catch {
      throw new HttpError(409, "Stripe checkout session could not be verified");
    }
    if (session.status !== "complete" || session.payment_status !== "paid") {
      throw new HttpError(409, "Stripe has not confirmed this checkout as paid");
    }
    const expectedAmount = amountInMinorUnits(order.amount, currency);
    if (session.amount_total !== expectedAmount || session.currency?.toLowerCase() !== currency) {
      throw new HttpError(400, "Stripe checkout amount does not match the order");
    }
    if (!checkoutBelongsToOrder(session, order)) {
      throw new HttpError(400, "Stripe checkout session does not match the order");
    }
    const payment = await Payment.findOne({
      orderId: order._id,
      transactionId: session.id,
      status: { $in: ["pending", "paid"] },
    }).lean();
    if (!payment || payment.amount !== order.amount) {
      throw new HttpError(409, "The matching pending payment record is unavailable");
    }
    return { order, session };
  };

  const reconcilePaidCheckout = async (orderId, expectedBuyerId) => {
    const { order, session } = await verifyPaidCheckout(orderId, expectedBuyerId);

    const currentOrder = await applyPaidCheckout(
      order,
      session,
      undefined,
      "verified_stripe_reconciliation"
    );
    if (currentOrder?.paymentStatus !== "paid") {
      throw new HttpError(409, "Order is no longer eligible for paid reconciliation");
    }
    return getOrder(order._id, expectedBuyerId, "buyer");
  };

  const cancelBuyerCheckout = async (orderId, buyerId) => {
    const order = await Order.findOne({
      _id: toObjectId(orderId),
      buyerId: toObjectId(buyerId),
    }).lean();
    if (!order) return null;

    if (order.status === "cancelled" && order.paymentStatus === "failed") {
      await markUnpaidOrderFailed(
        order,
        order.checkoutSessionId,
        undefined,
        "buyer_cancelled"
      );
      return await getOrder(order._id, buyerId, "buyer");
    }
    if (order.paymentStatus === "paid") {
      throw new HttpError(409, "A paid order cannot be cancelled");
    }
    if (order.status !== "pending" || order.paymentStatus !== "unpaid") {
      throw new HttpError(409, "Only an unpaid checkout can be cancelled");
    }
    if (!order.checkoutSessionId) {
      throw new HttpError(409, "The Stripe checkout session is not available to cancel");
    }

    const stripeClient = requireStripe();
    const isMissingSession = (error) =>
      error?.statusCode === 404 || error?.code === "resource_missing";
    const finishCancellation = async () => {
      const currentOrder = await markUnpaidOrderFailed(
        order,
        order.checkoutSessionId,
        undefined,
        "buyer_cancelled"
      );
      if (currentOrder?.paymentStatus === "paid") {
        throw new HttpError(409, "A paid order cannot be cancelled");
      }
      return (await getOrder(order._id, buyerId, "buyer")) || null;
    };

    let session;
    try {
      session = await stripeClient.checkout.sessions.retrieve(order.checkoutSessionId);
    } catch (error) {
      if (isMissingSession(error)) return finishCancellation();
      throw new HttpError(503, "Unable to verify the Stripe checkout session");
    }

    if (!session) return finishCancellation();
    if (session.payment_status === "paid" || session.status === "complete") {
      throw new HttpError(409, "This checkout is already complete or being processed");
    }
    if (session.status === "expired" && session.payment_status === "unpaid") {
      return finishCancellation();
    }
    if (session.status !== "open" || session.payment_status !== "unpaid") {
      throw new HttpError(409, "This checkout can no longer be cancelled");
    }

    try {
      const expiredSession = await stripeClient.checkout.sessions.expire(order.checkoutSessionId);
      if (expiredSession?.status !== "expired" || expiredSession.payment_status === "paid") {
        throw new HttpError(409, "Stripe did not confirm checkout cancellation");
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      try {
        const latestSession = await stripeClient.checkout.sessions.retrieve(order.checkoutSessionId);
        if (latestSession?.status === "expired" && latestSession.payment_status === "unpaid") {
          return finishCancellation();
        }
        if (latestSession?.status === "complete" || latestSession?.payment_status === "paid") {
          throw new HttpError(409, "This checkout is already complete or being processed");
        }
      } catch (retrieveError) {
        if (retrieveError instanceof HttpError) throw retrieveError;
        if (isMissingSession(retrieveError)) return finishCancellation();
      }
      throw new HttpError(503, "Stripe could not cancel the checkout. The reservation is still active.");
    }

    return finishCancellation();
  };

  const removeBuyerOrderHistory = async (orderId, buyerId) => {
    const order = await Order.findOne({
      _id: toObjectId(orderId),
      buyerId: toObjectId(buyerId),
    }).lean();
    if (!order) return null;
    if (order.status !== "cancelled" || order.paymentStatus !== "failed") {
      throw new HttpError(409, "Only cancelled checkouts can be removed from history");
    }

    const payment = await Payment.findOne({ orderId: order._id }).lean();
    if (
      payment?.status !== "failed" ||
      payment?.gatewayResponse?.source !== "buyer_cancelled" ||
      !order.checkoutSessionId ||
      payment.transactionId !== order.checkoutSessionId
    ) {
      throw new HttpError(409, "Only checkouts cancelled by the buyer can be removed from history");
    }

    // Delete the cancelled order first. A delayed paid webhook must no longer
    // find an order it can transition to paid; paid orders fail this predicate.
    const removedOrder = await Order.findOneAndDelete(
      {
        _id: order._id,
        buyerId: toObjectId(buyerId),
        status: "cancelled",
        paymentStatus: "failed",
        checkoutSessionId: order.checkoutSessionId,
      },
    ).lean();
    if (!removedOrder) throw new HttpError(409, "This order can no longer be removed from history");

    await Payment.deleteOne({
      _id: payment._id,
      orderId: removedOrder._id,
      transactionId: removedOrder.checkoutSessionId,
      status: "failed",
      "gatewayResponse.source": "buyer_cancelled",
    });
    return { removed: true };
  };

  const continueBuyerCheckout = async (orderId, buyerId) => {
    let order = await Order.findOne({
      _id: toObjectId(orderId),
      buyerId: toObjectId(buyerId),
    }).lean();
    if (!order) return null;
    const legacyAbandonedOrder = order.status === "cancelled" && order.paymentStatus === "failed";
    if (!legacyAbandonedOrder && (order.status !== "pending" || order.paymentStatus !== "unpaid")) {
      throw new HttpError(409, "Only an unpaid order can continue checkout");
    }

    let payment = await Payment.findOne({ orderId: order._id }).lean();
    if (!payment || payment.amount !== order.amount || !["pending", "failed", "paid"].includes(payment.status)) {
      throw new HttpError(409, "The order payment record is unavailable");
    }
    if (legacyAbandonedOrder && payment.gatewayResponse?.source === "buyer_cancelled") {
      throw new HttpError(409, "A cancelled checkout cannot be resumed");
    }

    const stripeClient = requireStripe();
    let session = null;
    if (order.checkoutSessionId) {
      try {
        session = await stripeClient.checkout.sessions.retrieve(order.checkoutSessionId);
      } catch (error) {
        if (!isMissingCheckoutSession(error)) {
          throw new HttpError(503, "Unable to verify the Stripe checkout session");
        }
      }
    }
    if (session && session.id !== payment.transactionId) {
      throw new HttpError(409, "Stripe checkout does not match the payment record");
    }
    if (session) {
      const expectedAmount = amountInMinorUnits(order.amount, currency);
      if (
        !checkoutBelongsToOrder(session, order) ||
        session.amount_total !== expectedAmount ||
        session.currency?.toLowerCase() !== currency
      ) {
        throw new HttpError(409, "Stripe checkout does not match this order");
      }
    }

    if (legacyAbandonedOrder) {
      const restored = await restoreAbandonedOrder(order, payment);
      if (!restored) throw new HttpError(409, "The abandoned order cannot be resumed safely");
      order = restored.order;
      payment = restored.payment;
    }

    if (session?.status === "complete" && session.payment_status === "paid") {
      const paidOrder = await applyPaidCheckout(order, session, undefined, "buyer_checkout_resume");
      if (paidOrder?.paymentStatus !== "paid") {
        throw new HttpError(409, "The order is no longer eligible for checkout");
      }
      return {
        order: (await getOrder(paidOrder._id, buyerId, "buyer")) || null,
        checkoutUrl: null,
        alreadyPaid: true,
      };
    }
    const completedPaymentFailed = session?.status === "complete" &&
      session.payment_status === "unpaid" &&
      (legacyAbandonedOrder ||
        payment.gatewayResponse?.eventType === "checkout.session.async_payment_failed");
    if (session?.status === "complete" && !completedPaymentFailed) {
      throw new HttpError(409, "Payment is still processing for this checkout");
    }

    if (
      session?.status === "open" &&
      session.payment_status === "unpaid" &&
      session.url
    ) {
      if (!checkoutBelongsToOrder(session, order)) {
        throw new HttpError(409, "Stripe checkout does not match this order");
      }
      const expectedAmount = amountInMinorUnits(order.amount, currency);
      if (session.amount_total !== expectedAmount || session.currency?.toLowerCase() !== currency) {
        throw new HttpError(409, "Stripe checkout amount does not match this order");
      }
      if (payment.status === "paid") {
        throw new HttpError(409, "The payment record is already paid");
      }
      const expiration = Number.isFinite(Number(session.expires_at))
        ? new Date(Number(session.expires_at) * 1000)
        : new Date(Date.now() + checkoutReservationMinutes * 60 * 1000);
      await reserveListingForOrder(order, expiration, stripeClient);
      if (payment.status !== "pending") {
        await Payment.updateOne(
          { _id: payment._id, status: payment.status, transactionId: session.id },
          { $set: { status: "pending" } }
        );
      }
      return { order: plainOrder(order), checkoutUrl: session.url };
    }

    if (session &&
      !(session.status === "expired" && session.payment_status === "unpaid") &&
      !completedPaymentFailed) {
      throw new HttpError(409, "This checkout cannot be resumed");
    }
    if (payment.status === "paid") {
      throw new HttpError(409, "The payment record is already paid");
    }

    await releaseUnpaidReservation(order);
    const expiresAt = new Date(Date.now() + checkoutReservationMinutes * 60 * 1000);
    await reserveListingForOrder(order, expiresAt, stripeClient);

    const previousSessionId = order.checkoutSessionId || null;
    const markedForResume = await Payment.updateOne(
      {
        _id: payment._id,
        orderId: order._id,
        amount: order.amount,
        status: { $in: ["pending", "failed"] },
      },
      {
        $set: {
          status: "pending",
          gatewayResponse: {
            checkoutSessionId: previousSessionId,
            checkoutResumeUntil: expiresAt,
          },
        },
      }
    );
    if (!markedForResume.matchedCount) {
      throw new HttpError(409, "The payment changed while checkout was being resumed");
    }
    const replacement = await stripeClient.checkout.sessions.create(
      checkoutSessionInput(order, expiresAt),
      {
        idempotencyKey: `bechedaw-order-${order._id}-retry-${previousSessionId || "initial"}`,
      }
    );
    if (
      !replacement?.id ||
      !replacement?.url ||
      !checkoutBelongsToOrder(replacement, { ...order, checkoutSessionId: replacement.id })
    ) {
      throw new HttpError(503, "Stripe did not return a valid checkout session");
    }

    const paymentUpdate = await Payment.updateOne(
      {
        _id: payment._id,
        orderId: order._id,
        amount: order.amount,
        status: { $in: ["pending", "failed"] },
        transactionId: payment.transactionId,
      },
      {
        $set: {
          status: "pending",
          transactionId: replacement.id,
          gatewayResponse: { checkoutSessionId: replacement.id },
        },
      }
    );
    const latestPayment = paymentUpdate.matchedCount
      ? null
      : await Payment.findOne({ orderId: order._id }).lean();
    if (!paymentUpdate.matchedCount && latestPayment?.transactionId !== replacement.id) {
      throw new HttpError(409, "The payment changed while checkout was being resumed");
    }

    const orderUpdate = await Order.updateOne(
      {
        _id: order._id,
        buyerId: toObjectId(buyerId),
        status: "pending",
        paymentStatus: "unpaid",
        checkoutSessionId: previousSessionId,
      },
      { $set: { checkoutSessionId: replacement.id } }
    );
    const latestOrder = orderUpdate.matchedCount
      ? null
      : await Order.findById(order._id).lean();
    if (!orderUpdate.matchedCount && latestOrder?.checkoutSessionId !== replacement.id) {
      throw new HttpError(409, "The order changed while checkout was being resumed");
    }

    return {
      order: plainOrder((await Order.findById(order._id).lean()) || order),
      checkoutUrl: replacement.url,
    };
  };

  const createCheckoutOrder = async (buyerId, { listingId, shippingAddress }) => {
    const stripeClient = requireStripe();
    const listingRef = toObjectId(listingId);
    const buyerRef = toObjectId(buyerId);

    const buyerPendingOrder = await Order.findOne({
      buyerId: buyerRef,
      listingId: listingRef,
      status: "pending",
      paymentStatus: "unpaid",
    }).sort({ createdAt: -1 }).lean();
    if (buyerPendingOrder) return continueBuyerCheckout(buyerPendingOrder._id, buyerRef);

    const reuseOrReleaseReservation = async () => {
      const reservedListing = await Listing.findOne({
        _id: listingRef,
        status: "approved",
        reservedOrderId: { $ne: null },
      }).select("reservedOrderId").lean();
      if (!reservedListing) return null;

      const reservedOrder = await Order.findById(reservedListing.reservedOrderId).lean();
      if (!reservedOrder) throw new HttpError(409, "This listing is reserved by another buyer");

      if (reservedOrder.status === "cancelled" && reservedOrder.paymentStatus === "failed") {
        await releaseUnpaidReservation(reservedOrder);
        return null;
      }

      if (
        reservedOrder.status !== "pending" ||
        reservedOrder.paymentStatus !== "unpaid" ||
        !reservedOrder.checkoutSessionId
      ) {
        throw new HttpError(409, "This listing is currently being purchased");
      }

      const reservedPayment = await Payment.findOne({ orderId: reservedOrder._id }).lean();
      if (hasActiveCheckoutResumeLease(reservedPayment)) {
        throw new HttpError(409, "This listing is currently being purchased");
      }

      let session;
      try {
        session = await stripeClient.checkout.sessions.retrieve(reservedOrder.checkoutSessionId);
      } catch (error) {
        if (error?.statusCode === 404 || error?.code === "resource_missing") {
          await releaseUnpaidReservation(reservedOrder);
          return null;
        }
        throw new HttpError(409, "This listing is currently being purchased. Try again shortly.");
      }

      if (!session || (session.status === "expired" && session.payment_status === "unpaid")) {
        await releaseUnpaidReservation(reservedOrder);
        return null;
      }

      if (session.status === "complete" && session.payment_status === "paid") {
        await applyPaidCheckout(reservedOrder, session);
        throw new HttpError(409, "This listing has been sold");
      }

      if (
        session?.status === "open" &&
        session.payment_status === "unpaid" &&
        session.url
      ) {
        if (String(reservedOrder.buyerId) !== String(buyerRef)) {
          throw new HttpError(409, "This listing is reserved by another buyer");
        }
        return { order: plainOrder(reservedOrder), checkoutUrl: session.url };
      }

      throw new HttpError(409, "This listing is currently being purchased");
    };

    const existingCheckout = await reuseOrReleaseReservation();
    if (existingCheckout) return existingCheckout;

    const orderId = new mongoose.Types.ObjectId();
    const reservationExpiresAt = new Date(
      (Math.floor(Date.now() / 1000) + checkoutReservationMinutes * 60) * 1000
    );
    const claimListing = () => Listing.findOneAndUpdate(
      {
        _id: listingRef,
        status: "approved",
        reservedOrderId: null,
        soldOrderId: null,
      },
      { $set: { reservedOrderId: orderId, reservationExpiresAt } },
      { returnDocument: "before" }
    ).lean();
    let listing = await claimListing();

    if (!listing) {
      const racedCheckout = await reuseOrReleaseReservation();
      if (racedCheckout) return racedCheckout;
      listing = await claimListing();
    }

    if (!listing) throw new HttpError(409, "Listing is no longer available");
    if (String(listing.sellerId) === String(buyerRef)) {
      await Listing.updateOne(
        { _id: listing._id, reservedOrderId: orderId },
        { $unset: { reservedOrderId: 1, reservationExpiresAt: 1 } }
      );
      throw new HttpError(400, "You cannot purchase your own listing");
    }

    let amount;
    let checkoutSession;
    try {
      const minorUnits = amountInMinorUnits(listing.price, currency);
      amount = minorUnits / (10 ** currencyExponent(currency));
      await Order.create({
        _id: orderId,
        buyerId: buyerRef,
        sellerId: listing.sellerId,
        listingId: listing._id,
        amount,
        status: "pending",
        paymentStatus: "unpaid",
        shippingAddress,
        listingTitle: listing.title,
        listingImage: listing.images?.[0] || "",
      });
      await Payment.create({
        orderId,
        transactionId: `checkout_pending_${orderId}`,
        amount,
        method: "stripe",
        status: "pending",
      });

      const orderForCheckout = await Order.findById(orderId).lean();
      checkoutSession = await stripeClient.checkout.sessions.create(
        checkoutSessionInput(orderForCheckout, reservationExpiresAt),
        { idempotencyKey: `bechedaw-order-${orderId}` }
      );

      if (!checkoutSession?.id || !checkoutSession?.url) {
        throw new Error("Stripe did not return a checkout session URL");
      }

      await Promise.all([
        Order.updateOne({ _id: orderId }, { $set: { checkoutSessionId: checkoutSession.id } }),
        Payment.updateOne(
          { orderId },
          {
            $set: {
              transactionId: checkoutSession.id,
              gatewayResponse: { checkoutSessionId: checkoutSession.id },
            },
          }
        ),
      ]);

      const order = await Order.findById(orderId).lean();
      return { order: plainOrder(order), checkoutUrl: checkoutSession.url };
    } catch (error) {
      if (checkoutSession?.id) {
        try {
          await stripeClient.checkout.sessions.expire(checkoutSession.id);
        } catch {
          // The payment state is still protected by webhook validation and idempotency.
        }
      }
      await Promise.all([
        Payment.deleteOne({ orderId }),
        Order.deleteOne({ _id: orderId }),
        Listing.updateOne(
          { _id: listing._id, reservedOrderId: orderId, status: "approved" },
          { $unset: { reservedOrderId: 1, reservationExpiresAt: 1 } }
        ),
      ]);
      throw error;
    }
  };

  const updateSellerOrderStatus = async (orderId, sellerId, status) => {
    const expectedStatus = status === "shipped" ? "confirmed" : "shipped";
    const order = await Order.findOneAndUpdate(
      {
        _id: toObjectId(orderId),
        sellerId: toObjectId(sellerId),
        status: expectedStatus,
        paymentStatus: "paid",
      },
      { $set: { status } },
      { returnDocument: "after", runValidators: true }
    ).lean();
    if (order) return (await enrichOrders([order]))[0];

    const owned = await Order.exists({ _id: toObjectId(orderId), sellerId: toObjectId(sellerId) });
    if (!owned) return null;
    throw new HttpError(409, `Order must be paid and ${expectedStatus} before it can be marked ${status}`);
  };

  const handleWebhook = async (rawBody, signature) => {
    const stripeClient = requireStripe();
    if (!webhookSecret) throw new HttpError(503, "Stripe webhook is not configured");
    if (!signature) throw new HttpError(400, "Missing Stripe signature");

    let event;
    try {
      event = stripeClient.webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch {
      throw new HttpError(400, "Invalid Stripe webhook signature");
    }

    const session = event.data?.object;
    const orderId = session?.metadata?.orderId || session?.client_reference_id;
    if (!orderId || !mongoose.isValidObjectId(orderId)) return { received: true, ignored: true };

    const order = await Order.findOne({
      _id: toObjectId(orderId),
      checkoutSessionId: session.id,
    });
    if (!order) return { received: true, ignored: true };

    const paidEvent = [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
    ].includes(event.type);
    const failedEvent = [
      "checkout.session.expired",
      "checkout.session.async_payment_failed",
    ].includes(event.type);

    if (paidEvent) {
      if (session.payment_status !== "paid") return { received: true, ignored: true };
      const currentOrder = await applyPaidCheckout(order, session, event.id);
      if (currentOrder?.paymentStatus !== "paid") return { received: true, ignored: true };
    } else if (failedEvent) {
      if (session.payment_status === "paid") {
        await applyPaidCheckout(order, session, event.id);
      } else {
        if (event.type === "checkout.session.async_payment_failed") {
          await Payment.updateOne(
            { orderId: order._id, transactionId: session.id, status: "pending" },
            {
              $set: {
                gatewayResponse: {
                  checkoutSessionId: session.id,
                  eventId: event.id,
                  eventType: event.type,
                },
              },
            }
          );
        }
        await releaseUnpaidReservation(order);
      }
    }

    return { received: true };
  };

  /**
   * Admin refund. A payment is only marked refunded after the payment provider
   * confirms a successful refund for the exact checkout attached to the order.
   */
  const refundAdminOrder = async (orderId, adminId) => {
    const order = await Order.findById(toObjectId(orderId)).lean();
    if (!order) return null;
    if (order.status === "refunded" || order.paymentStatus === "refunded") {
      throw new HttpError(409, "This order has already been refunded");
    }
    if (order.paymentStatus !== "paid") {
      throw new HttpError(409, "Only paid orders can be refunded");
    }

    const payment = await Payment.findOne({ orderId: order._id, status: "paid" }).lean();
    if (!payment || !order.checkoutSessionId || payment.transactionId !== order.checkoutSessionId) {
      throw new HttpError(409, "No verified payment record is available for this order");
    }

    const stripeClient = requireStripe();
    let session;
    try {
      session = await stripeClient.checkout.sessions.retrieve(order.checkoutSessionId);
    } catch {
      throw new HttpError(409, "The payment provider could not verify this checkout");
    }
    if (!checkoutBelongsToOrder(session, order) || session.payment_status !== "paid") {
      throw new HttpError(409, "The payment provider has not confirmed this payment");
    }
    if (session.amount_total !== amountInMinorUnits(order.amount, currency)) {
      throw new HttpError(409, "The payment provider amount does not match this order");
    }
    if (!session.payment_intent && !session.charge) {
      throw new HttpError(409, "No refundable payment intent is attached to this checkout");
    }

    let refund;
    try {
      refund = await stripeClient.refunds.create(
        session.payment_intent
          ? { payment_intent: session.payment_intent }
          : { charge: session.charge },
        { idempotencyKey: `bechedaw-refund-${order._id}` }
      );
    } catch {
      throw new HttpError(502, "The payment provider could not process the refund");
    }
    if (refund?.status !== "succeeded" || !refund?.id) {
      throw new HttpError(409, "The payment provider has not confirmed a completed refund");
    }

    const updated = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: "paid", status: { $ne: "refunded" } },
      { $set: { status: "refunded", paymentStatus: "refunded" } },
      { returnDocument: "after", runValidators: true }
    ).lean();
    if (!updated) throw new HttpError(409, "Order state changed while processing the refund");

    await Payment.updateOne(
      { _id: payment._id, status: "paid" },
      {
        $set: {
          status: "refunded",
          gatewayResponse: {
            ...(payment.gatewayResponse || {}),
            refundId: refund.id,
            refundedBy: String(adminId || ""),
            refundedAt: new Date().toISOString(),
          },
        },
      }
    );
    await Listing.updateOne(
      { _id: order.listingId, status: "sold", soldOrderId: order._id },
      { $set: { status: "approved" }, $unset: { soldOrderId: 1 } }
    );

    return (await enrichOrders([updated]))[0];
  };

  return {
    createCheckoutOrder,
    continueBuyerCheckout,
    cancelBuyerCheckout,
    removeBuyerOrderHistory,
    verifyPaidCheckout,
    reconcilePaidCheckout,
    getOrderList,
    getOrder,
    updateSellerOrderStatus,
    handleWebhook,
    refundAdminOrder,
  };
};

export const orderService = createOrderService();
