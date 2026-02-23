# Drop & Give Me 10 - Workout Tracker

A lightweight, front-end heavy hourly micro-workout tracking application built with standard HTML, Vanilla JS, and Tailwind CSS. It uses Cloudflare Pages Functions to sync progress directly to Cloudflare KV.

## Features

*   **Hourly Tracking (9 AM - 5 PM)**: Breaks your day into manageable workout blocks.
*   **Pre-defined Exercises**: Track Pushups, Squats, and Situps interactively.
*   **Custom Inputs**: Add specific single-use workouts to any hour.
*   **Instant UI Updates**: `localStorage` ensures changes are reflected instantly without delay.
*   **Background Sync**: Saves your state to the cloud completely behind the scenes without blocking the main thread.
*   **Premium Aesthetics**: Modern dark mode UI leveraging Tailwind utilities.

---

## Project Structure

This project uses Cloudflare Pages Advanced mode relying on `functions/api` for serverless compute and `public/` for static assets.

```
workout-tracker/
│
├── public/                 # The static frontend assets (deployed to Pages root)
│   ├── index.html          # Main HTML, Tailwind CSS, Layout
│   └── app.js              # State management, UI generation, Sync logic
│
├── functions/
│   └── api/
│       └── sync.js         # Cloudflare Pages Function (GET/POST endpoints)
│
└── README.md
```

---

## Deployment Guide (Cloudflare Pages)

Follow these steps to deploy both the frontend and the serverless functions.

### 1. Create a KV Namespace

Before deploying, you need a KV namespace to store the daily workout data.

**Via Wrangler (CLI):**
```bash
wrangler kv:namespace create "WORKOUT_KV"
```
*(Copy the resulting `id` shown in the terminal. You will need it.)*

**Via Cloudflare Dashboard:**
1. Go to **Workers & Pages** -> **KV**.
2. Click **Create a namespace**.
3. Name it e.g., `WORKOUT_KV` and click **Add**.

### 2. Configure Your Project (Optional but Recommended)

Create a `wrangler.toml` file in the root directory to define your bindings for local development and direct deployments:

```toml
name = "workout-tracker"
pages_build_output_dir = "public"
compatibility_date = "2024-03-01"

[[kv_namespaces]]
binding = "WORKOUT_KV"
id = "YOUR_KV_NAMESPACE_ID"
```

### 3. Deploy to Cloudflare Pages

You can deploy directly using Wrangler from your terminal.

1. Ensure you are logged into Wrangler:
   ```bash
   wrangler login
   ```
2. Navigate to your project folder:
   ```bash
   cd workout-tracker
   ```
3. Deploy the project:
   ```bash
   wrangler pages deploy public
   ```
4. Follow the prompts to create a new project. 

### 4. Bind the KV Namespace to the Pages Project

If you deployed via Wrangler and set up the `wrangler.toml`, it might be bound automatically. However, to ensure the Function can access the KV in production:

1. Go to your Cloudflare Dashboard.
2. Navigate to **Workers & Pages** -> Select your new Pages project (e.g., `workout-tracker`).
3. Go to **Settings** -> **Functions**.
4. Scroll down to **KV namespace bindings**.
5. Click **Add binding**.
6. **Variable name:** `WORKOUT_KV` (This must match exactly what is in `functions/api/sync.js`, e.g., `env.WORKOUT_KV`).
7. **KV namespace:** Select the namespace you created in Step 1.
8. Click **Save**.

**Important:** Re-deploy the project one more time to ensure the new bindings take effect.

```bash
wrangler pages deploy public
```

---

## Local Development

To run and test the full application locally (including the Cloudflare Functions and KV):

1. Install Wrangler if you haven't: `npm install -g wrangler`
2. Run the Pages dev server from the root of the project:
```bash
wrangler pages dev public
```
3. Open the provided `localhost` link in your browser. The local development server will emulate the KV namespace and the `/api/sync` endpoints automatically.
