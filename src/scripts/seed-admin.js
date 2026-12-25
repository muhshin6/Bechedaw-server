import "../config/env.js";
import { createAuth } from "../config/betterAuth.js";
import { connectDB, disconnectDB, getDb } from "../config/db.js";
import { seedAdmin } from "../services/seedAdmin.service.js";

const run = async () => {
  await connectDB();

  try {
    const auth = createAuth(getDb());
    const result = await seedAdmin(auth, {
      name: process.env.ADMIN_NAME,
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
    });

    if (result.created) {
      console.log(`Admin account created for ${result.admin.email}.`);
    } else {
      console.log(
        `Admin account already exists (${result.admin.email}); skipping duplicate creation.`
      );
    }
  } finally {
    await disconnectDB();
  }
};

run().catch((error) => {
  console.error("Admin seeding failed:", error.message);
  process.exit(1);
});
