export const query = (service) => async (req, res) => {
  res.status(200).json(await service.answerQuestion(req.validated.message));
};
