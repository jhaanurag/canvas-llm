import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { nodeValidator, connectionValidator, contextItemValidator } from "./validators";

export default defineSchema({
  users: defineTable({
    username: v.string(),
    usernameLower: v.string(),
    email: v.string(),
    emailLower: v.string(),
    passwordHash: v.string(),
    passwordSalt: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_username_lower", ["usernameLower"])
    .index("by_email_lower", ["emailLower"]),
  canvasStates: defineTable({
    userId: v.optional(v.string()),
    // Legacy owner id from the retired Clerk auth setup. Kept only so existing rows can be
    // found and migrated to userId (see canvasState.getForUserId / canvasStateMutations.saveForUserId).
    clerkUserId: v.optional(v.string()),
    nodes: v.array(nodeValidator),
    connections: v.array(connectionValidator),
    contextBuffer: v.array(contextItemValidator),
    updatedAt: v.number(),
  }).index("by_user_id", ["userId"]),
});
