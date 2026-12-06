"use node";

import type { FunctionReference } from "convex/server";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { v, type Infer } from "convex/values";
import { verifySessionToken } from "./authShared";
import { nodeValidator, connectionValidator, contextItemValidator } from "./validators";

const canvasStateValidator = v.object({
  nodes: v.array(nodeValidator),
  connections: v.array(connectionValidator),
  contextBuffer: v.array(contextItemValidator),
});
type CanvasStateResult = Infer<typeof canvasStateValidator>;
const internalApi = internal as unknown as {
  canvasState: {
    getForUserId: FunctionReference<"query", "internal", Record<string, unknown>, CanvasStateResult | null>;
  };
  canvasStateMutations: {
    saveForUserId: FunctionReference<"mutation", "internal", Record<string, unknown>, void>;
  };
};

function requireSessionUser(token: string) {
  const sessionUser = verifySessionToken(token);
  if (!sessionUser) {
    throw new Error("Your session is no longer valid. Please sign in again.");
  }
  return sessionUser;
}

export const load = action({
  args: { token: v.string() },
  returns: v.union(canvasStateValidator, v.null()),
  handler: async (ctx, { token }) => {
    const sessionUser = requireSessionUser(token);
    return await ctx.runQuery(internalApi.canvasState.getForUserId, {
      userId: sessionUser.id,
    });
  },
});

export const save = action({
  args: {
    token: v.string(),
    nodes: v.array(nodeValidator),
    connections: v.array(connectionValidator),
    contextBuffer: v.array(contextItemValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const sessionUser = requireSessionUser(args.token);
    await ctx.runMutation(internalApi.canvasStateMutations.saveForUserId, {
      userId: sessionUser.id,
      nodes: args.nodes,
      connections: args.connections,
      contextBuffer: args.contextBuffer,
    });
    return null;
  },
});
