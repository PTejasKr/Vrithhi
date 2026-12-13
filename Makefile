.PHONY: start stop test package reset openapi fly-deploy

PYTHON ?= python

start:
	docker compose up -d --build

stop:
	docker compose down

test:
	$(PYTHON) scripts/vritthi.py test

package:
	$(PYTHON) scripts/vritthi.py package

reset:
	$(PYTHON) scripts/vritthi.py reset

openapi:
	$(PYTHON) scripts/vritthi.py openapi

fly-deploy:
	fly deploy --remote-only --ha=false
