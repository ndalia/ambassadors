.PHONY: setup dev backend frontend build start test reset

setup:
	cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
	cd frontend && npm ci

backend:
	cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000

frontend:
	cd frontend && npm run dev

build:
	cd frontend && npm run build

start: build
	cd backend && .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000

test:
	cd backend && .venv/bin/python -m pytest -q
	cd frontend && npm test
	cd frontend && npm run typecheck

reset:
	curl -s -X POST localhost:8000/api/demo/reset -H "Authorization: Bearer $$(curl -s localhost:8000/api/demo/session | python3 -c 'import json,sys;print(json.load(sys.stdin)["verticals"][0]["organizations"][0]["users"][0]["token"])')"
