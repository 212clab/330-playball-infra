.PHONY: build run test clean docker-build docker-push arm-docker-push local local-down local-logs local-rebuild build-k6-scripts local-native local-native-fg local-native-down

APP_NAME := k6-controller
VERSION := $(shell git describe --tags --always --dirty 2>/dev/null || echo "dev")
REGISTRY := ghcr.io/my-org
IMAGE := $(REGISTRY)/$(APP_NAME)

# Go
build:
	go build -o bin/$(APP_NAME) .

run:
	go run .

test:
	go test -v ./...

clean:
	rm -rf bin/

# Docker
docker-build:
	docker build -t $(APP_NAME):$(VERSION) .
	docker tag $(APP_NAME):$(VERSION) $(APP_NAME):latest

docker-push:
	docker buildx build --builder multiplatform --platform linux/amd64,linux/arm64 \
		-t $(IMAGE):$(VERSION) \
		-t $(IMAGE):latest \
		--push .

# ARM64 only (for EKS Graviton nodes)
arm-docker-push:
	docker buildx build --builder multiplatform --platform linux/arm64 \
		-t $(IMAGE):$(VERSION) \
		-t $(IMAGE):latest \
		--push .

# Local development
dev:
	PORT=8080 go run .

# Local mode with Docker (recommended)
# docker-compose mounts ./scripts -> /app/scripts (ro), so local dist/ must be
# pre-built; otherwise the k6 runtime sees an empty dist/ and scripts fail.
local: build-k6-scripts
	@echo "Starting k6-controller with Docker..."
	docker-compose up --build -d
	@echo ""
	@echo "✓ Running on http://localhost:6060"
	@echo "  Logs: make local-logs"
	@echo "  Stop: make local-down"

local-down:
	docker-compose down

local-logs:
	docker-compose logs -f

local-rebuild: build-k6-scripts
	docker-compose build --no-cache
	docker-compose up -d --force-recreate
	@echo "✓ Rebuilt and restarted"

# Native mode (without Docker, requires Go and Node.js installed)
LOCAL_PID_FILE := .local.pid
LOCAL_LOG_FILE := .local.log

# Build k6 scripts (required for native mode)
build-k6-scripts:
	@echo "Building k6 scripts..."
	@npm install --silent
	@npm run build:k6

local-native: local-native-down build-k6-scripts build
	@echo "Starting k6-controller in native mode..."
	@LOCAL_MODE=true PORT=6060 TARGET_URL=https://api.staging.example.com ./bin/$(APP_NAME) > $(LOCAL_LOG_FILE) 2>&1 & echo $$! > $(LOCAL_PID_FILE)
	@sleep 1
	@echo "✓ Running on http://localhost:6060 (PID: $$(cat $(LOCAL_PID_FILE)))"
	@echo "  Logs: tail -f $(LOCAL_LOG_FILE)"
	@echo "  Stop: make local-native-down"

local-native-fg: build-k6-scripts
	LOCAL_MODE=true PORT=6060 TARGET_URL=https://api.staging.example.com go run .

local-native-down:
	@if [ -f $(LOCAL_PID_FILE) ]; then \
		PID=$$(cat $(LOCAL_PID_FILE)); \
		if kill -0 $$PID 2>/dev/null; then \
			kill $$PID && echo "✓ Stopped (PID: $$PID)"; \
		fi; \
		rm -f $(LOCAL_PID_FILE); \
	fi

# Dependencies
deps:
	go mod tidy
	go mod download

# Format
fmt:
	go fmt ./...

# Lint
lint:
	golangci-lint run

# All
all: deps fmt build test
