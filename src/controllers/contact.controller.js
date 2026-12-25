export const send = (service) => async (req, res) => {
  const result = await service.sendMessage(req.validated);
  res.status(200).json({
    success: true,
    message: "Your message has been sent. We will get back to you soon.",
    ...result,
  });
};
