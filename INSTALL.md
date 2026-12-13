# Vritthi Installation Guide (`INSTALL.md`)

This guide walks you through running Vritthi on your own computer in a few minutes—no coding background needed.

---

## Step 1: What You Need First

1. **Docker Desktop** (Windows or macOS) or Docker Engine (Linux): https://www.docker.com/products/docker-desktop/
2. **Google Chrome** browser.
3. An **API key** from any supported AI provider (for example: NVIDIA NIM, OpenAI, Groq, OpenRouter, or a local Ollama server).

---

## Step 2: Set Your Two Security Keys

1. Open the unzipped `vritthi` folder.
2. Make a copy of `.env.example` and name the copy `.env`.
3. Open `.env` in Notepad / TextEdit and fill in two values:
   - **`VRITTHI_TOKEN`**: invent a long random password (example: `my-long-random-vritthi-passphrase-2026`). Remember this—you will paste it into Chrome once.
   - **`ENCRYPTION_KEY`**: run this command (or ask Docker/Python to print one):
     ```bash
     docker run --rm python:3.12-slim python -c "import os, base64; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
     ```
     Paste the printed string right after `ENCRYPTION_KEY=`.
4. *(Optional)* If you want email warnings at 80% and 95% token usage, sign up at https://resend.com and paste your key after `RESEND_API_KEY=`.

---

## Step 3: Start the Vritthi Server

Open a terminal inside the `vritthi` folder and run:

```bash
docker compose up -d --build
```

Wait ~30 seconds the first time while it downloads and builds. To confirm it is running, open http://localhost:8000/v1/health in Chrome—you should see `{"ok": true, ...}`.

---

## Step 4: Install the Chrome Extension

1. In Chrome, go to `chrome://extensions`.
2. Turn ON **Developer mode** (toggle at the top-right corner).
3. Click **Load unpacked**.
4. Choose the `extension` folder inside your `vritthi` folder.
5. Pin the **Vritthi** icon in Chrome's toolbar so it is easy to click.

---

## Step 5: Connect Your AI Provider

1. Click the **Vritthi** toolbar icon.
2. Click **Settings** at the bottom of the popup to expand it.
3. Fill in:
   - **Server URL:** `http://localhost:8000` (or your Fly.io server URL if hosted remotely)
   - **Access token:** the `VRITTHI_TOKEN` you put in `.env`
   - **Provider preset / Base URL:** pick your provider (e.g., Groq, OpenRouter, NVIDIA NIM, OpenAI, Ollama)
   - **Chat model ID:** copy the exact model name from your provider's website
   - **API key:** paste your provider API key (sent once to your server, encrypted, and never saved in Chrome)
   - **Monthly token cap:** e.g. `500000` (or `0` for no cap)
4. Click **Save & test**. When the status dot turns green and says **Connected**, visit any job posting page and click **Capture this page**!
