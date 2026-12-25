// 


import { MongoClient } from "mongodb";
import mongoose from "mongoose";
import { env } from "./env.js";

let authClient = null;
let authDb = null;

let connectionPromise = null;

export const connectDB = async () => {
  if (mongoose.connection.readyState === 1 && authDb) {
    return mongoose.connection;
  }

  if (connectionPromise) {
    return connectionPromise;
  }

  connectionPromise = (async () => {
    // Connect Mongoose only when needed.
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(env.mongoUri);
    }

    // Ensure Mongoose indexes are initialized.
    await Promise.all(
      Object.values(mongoose.models).map(async (model) => {
        try {
          await model.init();
        } catch (error) {
          if (error?.code !== 85) {
            throw error;
          }
        }
      })
    );

    // Reuse the native MongoDB client.
    if (!authClient) {
      authClient = new MongoClient(env.mongoUri);

      await authClient.connect();

      authDb = authClient.db(
        mongoose.connection.db.databaseName
      );
    }

    return mongoose.connection;
  })();

  try {
    return await connectionPromise;
  } catch (error) {
    authClient = null;
    authDb = null;

    throw error;
  } finally {
    connectionPromise = null;
  }
};

export const getDb = () => {
  if (!authDb) {
    throw new Error(
      "Database is not connected. Call connectDB() first."
    );
  }

  return authDb;
};

export const disconnectDB = async () => {
  const client = authClient;

  authClient = null;
  authDb = null;
  connectionPromise = null;

  await Promise.allSettled([
    mongoose.disconnect(),
    client ? client.close() : Promise.resolve(),
  ]);
};
