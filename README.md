# RabbitHoleAI

RabbitHoleAI is an infinite-canvas AI workspace built with Next.js and Convex. Think spatially with chat, notes, and drawings, branch conversations into new windows, and keep long-running threads organized on one canvas.

<img width="1824" height="899" alt="RabbitHoleAI canvas screenshot" src="https://github.com/user-attachments/assets/1819a614-0dd5-49f2-a4ee-c393f3f358ad" />

## Features

- **Infinite Canvas**: Lay out chats, notes, and drawings in a spatial workspace. Zoom with the toolbar buttons, the mouse wheel, or trackpad pinch.
- **Chat Nodes**: Run LLM conversations in movable windows with editable titles, per-chat system prompts, attachments, and branching.
- **Context Management**: Add chat content to shared context, compress messages, edit raw context, and offload memory into a per-chat memory panel.
- **Deep-Dive Chat Spawning**: The main agent can open new chat windows with prefilled prompts for deeper parallel exploration.
- **Window Visibility Presets**: Solid, Focus, and Ghost control how much window chrome (background, border, title, bubbles, input bar) shows when a window is not hovered. Set one globally, override a single window, or tune each part with Custom.
- **Generated Theme**: Pick three colours (accent, text, background) and the full palette is derived from them. Light and dark modes are supported.
- **Markdown and LaTeX**: Replies render Markdown with KaTeX math. Turn this off in Canvas settings to get plain text.
- **Effects and Animations**: Shadows, blur, and entrance animations can each be turned off in Canvas settings.
- **Multi-modal Nodes**:
  - **Chat Nodes** for conversations and branching research flows.
  - **Note Nodes** for synthesis and documentation.
  - **Drawing Nodes** for sketches and visual context.

## Tech Stack

- **Framework**: [Next.js 16](https://nextjs.org/) (App Router) with React 19
- **LLM**: GitHub Copilot chat completions (GPT-4.1), called through the `/api/llm` route
- **Backend**: [Convex](https://www.convex.dev/) schema and functions
- **Persistence**: Browser `localStorage`
- **Styling**: [Tailwind CSS](https://tailwindcss.com/) and app-specific canvas styling

## Persistence and Status

- The canvas is saved to `localStorage` in the current browser. Unsaved changes are restored on reload, and settings (theme, grid, visibility, and so on) are stored there too.
- Convex has canvas save/load actions (`convex/canvasStateActions.ts`) and email/password auth functions, but the frontend does not call them yet. Nothing syncs to Convex, and the sign-in components in `src/components/auth/` are not mounted.
- The auth guard on `/api/llm` is disabled, so all requests currently run as one shared dev user.

## Getting Started

### Prerequisites

- Node.js 20.9+ (required by Next.js 16)
- A Convex account
- A GitHub account with Copilot access, plus a long-lived GitHub OAuth access token for it

### Environment Setup

Create a `.env.local` file in the root directory (see `.env.example`):

```bash
# Convex (`npx convex dev` writes CONVEX_DEPLOYMENT for you)
CONVEX_DEPLOYMENT=your_deployment_id
NEXT_PUBLIC_CONVEX_URL=your_convex_url

# Chat LLM: server-side only, read by src/app/api/llm/route.ts
GITHUB_COPILOT_ACCESS_TOKEN=your_github_oauth_token

# Convex auth: read by the Convex functions, so also set them on the deployment
# (npx convex env set AUTH_JWT_SECRET ...)
AUTH_JWT_SECRET=replace_with_a_long_random_secret
AUTH_JWT_ISSUER=canvas-atlas
```

### Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/your-repo/canvas-llm.git
   cd canvas-llm
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Start the development environment. This runs Next.js and `convex dev` together:
   ```bash
   npm run dev
   ```

## Project Structure

- `convex/`: Convex schema, auth functions, canvas state functions, and `validators.ts` (the canvas validators shared by the schema and those functions).
- `src/app/`: Next.js routes, global styles, and the `/api/llm` route.
- `src/components/canvas/`: Infinite canvas, chat, note, and drawing nodes, and Markdown rendering.
- `src/components/auth/`: Sign-in dialog and save prompt (not mounted yet).
- `src/lib/`: LLM client (`llm.ts`), theme generator (`theme.ts`), and window visibility presets (`visibility.ts`).
- `src/types/`: TypeScript definitions for canvas state, nodes, messages, and memory entries.

## LLM Architecture

Chat requests go from the browser to `POST /api/llm` (`src/app/api/llm/route.ts`), which:

1. Exchanges `GITHUB_COPILOT_ACCESS_TOKEN` for a short-lived Copilot session token on each request. The token never reaches the browser.
2. Adds the prompt-mode instructions (memory subagent, spawn-chat protocol) and the formatting rule (Markdown or plain text) to the system message on the server.
3. Rate-limits requests to 30 per minute per user. The limiter is in memory, and with the auth guard disabled every request shares one bucket.
4. Forwards the request to Copilot's chat completions API and streams the reply back.

The model id is `CHAT_MODEL` in `src/lib/llm.ts`.

## License

MIT
