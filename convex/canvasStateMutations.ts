import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { nodeValidator, connectionValidator, contextItemValidator } from "./validators";

/** Maximum nodes per canvas to prevent unbounded growth. */
const MAX_NODES = 200;
/** Maximum connections per canvas. */
const MAX_CONNECTIONS = 500;
/** Maximum context buffer items. */
const MAX_CONTEXT_ITEMS = 50;

export const saveForUserId = internalMutation({
  args: {
    userId: v.string(),
    nodes: v.array(nodeValidator),
    connections: v.array(connectionValidator),
    contextBuffer: v.array(contextItemValidator),
  },
  handler: async (ctx, args) => {
    const nodes = args.nodes.slice(0, MAX_NODES);
    const connections = args.connections.slice(0, MAX_CONNECTIONS);
    const contextBuffer = args.contextBuffer.slice(0, MAX_CONTEXT_ITEMS);

    const existing = await ctx.db
      .query("canvasStates")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .unique();

    // Rows written before userId existed are keyed by the legacy clerkUserId; adopt them on save.
    const legacyExisting = existing
      ? null
      : await ctx.db
          .query("canvasStates")
          .filter((q) => q.eq(q.field("clerkUserId"), args.userId))
          .unique();

    const resolvedExisting = existing ?? legacyExisting;

    if (resolvedExisting) {
      await ctx.db.patch(resolvedExisting._id, {
        userId: args.userId,
        clerkUserId: undefined, // migrates the legacy row to userId
        nodes,
        connections,
        contextBuffer,
        updatedAt: Date.now(),
      });
      return;
    }

    await ctx.db.insert("canvasStates", {
      userId: args.userId,
      nodes,
      connections,
      contextBuffer,
      updatedAt: Date.now(),
    });
  },
});

export const clearForUserId = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const existing = await ctx.db
      .query("canvasStates")
      .withIndex("by_user_id", (q) => q.eq("userId", userId))
      .unique();

    if (existing) {
      await ctx.db.delete(existing._id);
    }
  },
});
