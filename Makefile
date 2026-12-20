install:
	pip install -r requirements.txt
nightly:
	python scripts/nightly.py
backtest:
	python scripts/multiworld.py 1 2 3 4 5 6
api:
	uvicorn api.main:app --port 8000
ui:
	streamlit run ui/app.py
test:
	pytest -q
run: nightly
	uvicorn api.main:app --port 8000 & streamlit run ui/app.py
