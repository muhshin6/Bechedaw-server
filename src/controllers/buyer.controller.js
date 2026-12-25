import * as service from "../services/buyer.service.js";

export const submitApplication = async (req, res) => {
  const application = await service.createApplication(req.user._id, req.validated);
  res.status(201).json({ application });
};

export const currentApplication = async (req, res) => {
  res.status(200).json({
    application: await service.getLatestApplication(req.user._id),
  });
};

export const cancelCurrentApplication = async (req, res) => {
  res.status(200).json(await service.cancelCurrentApplication(req.user._id));
};
