import sys, asyncio
from playwright.async_api import async_playwright
PAGES = ["Overview", "Playbook", "Budget & risk", "Alpha signals", "SKU drill-down", "Stress & stop-loss", "Contract desk", "Backtest", "Data & models"]
async def main(pages):
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        pg = await b.new_page(viewport={"width": 1600, "height": 1000})
        await pg.goto("http://localhost:8501", timeout=300000)
        await pg.wait_for_selector("text=Desk call", timeout=400000)
        for i, name in enumerate(pages):
            await pg.get_by_text(name, exact=True).first.click()
            await pg.wait_for_timeout(9000)
            await pg.screenshot(path=f"docs/img/ui_{i:02d}_{name.split()[0].lower()}.png", full_page=True)
            print("shot", name, flush=True)
        await b.close()
asyncio.run(main([a for a in PAGES if not sys.argv[1:] or a in sys.argv[1:]]))
