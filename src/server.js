// // cSpell:words Bechedaw
// import { env } from "./config/env.js";
// import { connectDB, getDb, disconnectDB } from "./config/db.js";
// import { createAuth } from "./config/betterAuth.js";
// import { createApp } from "./app.js";
// import { backfillPendingSellerApplications } from "./services/buyer.service.js";
// import { seedDefaultCategories } from "./services/seedCategories.service.js";

// const start = async () => {
//   await connectDB();
//   const reconciledApplications = await backfillPendingSellerApplications();
//   if (reconciledApplications) {
//     console.log(`Created ${reconciledApplications} application record(s) for legacy pending sellers.`);
//   }
//   const seededCategories = await seedDefaultCategories();
//   if (seededCategories) {
//     console.log(`Added ${seededCategories} default listing categories.`);
//   }

//   const auth = createAuth(getDb());
//   const app = createApp(auth);

//   const server = app.listen(env.port, () => {
//     console.log(`Bechedaw API listening on ${env.port}`);
//   });

//   let shuttingDown = false;

//   const shutdown = async (signal) => {
//     if (shuttingDown) return;
//     shuttingDown = true;

//     console.log(`Received ${signal}, shutting down...`);

//     const closed = new Promise((resolve) => server.close(() => resolve()));
//     server.closeIdleConnections?.();

//     try {
//       await closed;
//       await disconnectDB();
//     } catch (error) {
//       console.error("Error during shutdown:", error);
//     } finally {
//       process.exit(0);
//     }
//   };

//   server.on("error", (error) => {
//     console.error("Failed to start server:", error);
//     void disconnectDB().finally(() => process.exit(1));
//   });

//   process.on("SIGINT", () => void shutdown("SIGINT"));
//   process.on("SIGTERM", () => void shutdown("SIGTERM"));

//   return server;
// };

// start().catch((error) => {
//   console.error("Failed to start server:", error);
//   process.exit(1);
// });



import { env } from "./config/env.js";
import { connectDB, getDb, disconnectDB } from "./config/db.js";
import { createAuth } from "./config/betterAuth.js";
import { createApp } from "./app.js";
import { backfillPendingSellerApplications } from "./services/buyer.service.js";
import { seedDefaultCategories } from "./services/seedCategories.service.js";

const start = async () => {
  await connectDB();

  const reconciledApplications =
    await backfillPendingSellerApplications();

  if (reconciledApplications) {
    console.log(
      `Created ${reconciledApplications} application record(s).`
    );
  }

  const seededCategories = await seedDefaultCategories();

  if (seededCategories) {
    console.log(
      `Added ${seededCategories} default listing categories.`
    );
  }

  const auth = createAuth(getDb());
  const app = createApp(auth);

  const server = app.listen(env.port, () => {
    console.log(`Bechedaw API listening on ${env.port}`);
  });

  let shuttingDown = false;

  const shutdown = async (signal) => {
    if (shuttingDown) return;

    shuttingDown = true;

    console.log(`Received ${signal}, shutting down...`);

    const closed = new Promise((resolve) => {
      server.close(resolve);
    });

    server.closeIdleConnections?.();

    try {
      await closed;
      await disconnectDB();
    } catch (error) {
      console.error("Shutdown error:", error);
    } finally {
      process.exit(0);
    }
  };

  server.on("error", async (error) => {
    console.error("Failed to start server:", error);

    await disconnectDB();
    process.exit(1);
  });

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  return server;
};

start().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
