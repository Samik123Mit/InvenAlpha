# Live now
Terminal: https://samik123mit.github.io/InvenAlpha/ (GitHub Pages, branch `gh-pages` = contents of `app/`). To redeploy: copy `app/` to the `gh-pages` branch and push.

# Deploy

## 1. Website (static, 2 min)
Folder `site/` is a static site (index.html, data.js, 2 PNGs).
- **Netlify Drop**: open app.netlify.com/drop, drag the `site` folder. Live URL instantly.
- **GitHub Pages**: push repo, Settings > Pages > branch `main`, folder `/site` (or copy site/ to `docs/` root).
- **Vercel**: `npx vercel site --prod`.

## 2. Cockpit app (Streamlit Community Cloud, free)
1. Push this repo to GitHub (public or private).
2. share.streamlit.io > Create app > pick repo, branch `main`, main file `ui/app.py`, Python 3.11.
3. Deploy. `runs/` is committed, so it boots from cached results; first what-if builds the engine (~15 s).

## 3. Hugging Face Space (Docker, app + API)
New Space > SDK Docker > push repo. Space uses `Dockerfile` (port 8501 for cockpit). Set `app_port: 8501` in the Space README header.

## 4. API (Render free tier)
New Web Service > repo > build `pip install -r requirements.txt` > start `uvicorn api.main:app --host 0.0.0.0 --port $PORT`.
