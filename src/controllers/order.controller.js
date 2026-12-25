export const create = (service) => async (req, res) => {
  const result = await service.createCheckoutOrder(req.user._id, req.validated);
  res.status(201).json(result);
};

export const buyerList = (service) => async (req, res) => {
  res.status(200).json(await service.getOrderList(req.user._id, "buyer", req.validatedQuery));
};

export const buyerGet = (service) => async (req, res) => {
  const order = await service.getOrder(req.validatedParams.id, req.user._id, "buyer");
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.status(200).json({ order });
};

export const buyerCancelCheckout = (service) => async (req, res) => {
  const order = await service.cancelBuyerCheckout(req.validatedParams.id, req.user._id);
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.status(200).json({ order });
};

export const buyerContinueCheckout = (service) => async (req, res) => {
  const result = await service.continueBuyerCheckout(req.validatedParams.id, req.user._id);
  if (!result) return res.status(404).json({ error: "Order not found" });
  res.status(200).json(result);
};

export const buyerRemoveOrderHistory = (service) => async (req, res) => {
  const result = await service.removeBuyerOrderHistory(req.validatedParams.id, req.user._id);
  if (!result) return res.status(404).json({ error: "Order not found" });
  res.status(200).json(result);
};

export const sellerList = (service) => async (req, res) => {
  res.status(200).json(await service.getOrderList(req.user._id, "seller", req.validatedQuery));
};

export const sellerGet = (service) => async (req, res) => {
  const order = await service.getOrder(req.validatedParams.id, req.user._id, "seller");
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.status(200).json({ order });
};

export const updateStatus = (service) => async (req, res) => {
  const order = await service.updateSellerOrderStatus(
    req.validatedParams.id,
    req.user._id,
    req.validated.status
  );
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.status(200).json({ order });
};

export const stripeWebhook = (service) => async (req, res) => {
  const result = await service.handleWebhook(req.body, req.get("stripe-signature"));
  res.status(200).json(result);
};
