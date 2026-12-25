import { Category } from "../models/Category.js";

const DEFAULT_CATEGORIES = [
  { name: "Electronics", description: "Phones, computers and electronics." },
  { name: "Home & Garden", description: "Furniture, home goods and garden items." },
  { name: "Fashion & Accessories", description: "Clothing, shoes and accessories." },
  { name: "Vehicles & Parts", description: "Vehicles, parts and transport accessories." },
  { name: "Books & Media", description: "Books, games, music and media." },
  { name: "Sports & Outdoors", description: "Sports, fitness and outdoor equipment." },
  { name: "Toys & Games", description: "Toys, games and collectibles." },
  { name: "Health & Beauty", description: "Personal care and beauty products." },
  { name: "Other", description: "Items that do not fit another category." },
];

export const seedDefaultCategories = async () => {
  if (await Category.exists({})) return 0;

  try {
    const categories = await Category.insertMany(
      DEFAULT_CATEGORIES.map((category) => ({ ...category, isActive: true }))
    );
    return categories.length;
  } catch (error) {
    if (error?.code === 11000) return 0;
    throw error;
  }
};
