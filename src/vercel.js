
import { connectDB, getDb } from "./config/db.js";
import { createAuth } from "./config/betterAuth.js";
import { createApp } from "./app.js";

let appPromise;

const getApp = async () => {
    if (!appPromise) {
        appPromise = (async () => {
            await connectDB();

            const auth = createAuth(getDb());

            return createApp(auth);
        })().catch((error) => {
            appPromise = null;
            throw error;
        });
    }

    return appPromise;
};

export default async function handler(req, res) {
    try {
        const app = await getApp();

        return app(req, res);
    } catch (error) {
        console.error("Vercel initialization error:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error",
        });
    }
}
