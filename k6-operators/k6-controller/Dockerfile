FROM node:20-alpine AS js-builder

WORKDIR /app

# Copy package.json and scripts
COPY package*.json ./
COPY scripts/ ./scripts/

# Install dependencies and build k6 scripts
RUN npm install && npm run build:k6

FROM golang:1.22-alpine AS builder

WORKDIR /app

# Install dependencies
RUN apk add --no-cache git

# Copy go mod files
COPY go.mod go.sum* ./
RUN go mod download

# Copy source
COPY . .

# Copy bundled k6 scripts from js-builder
COPY --from=js-builder /app/scripts/dist ./scripts/dist

# Build (no -a flag to leverage cache)
RUN CGO_ENABLED=0 GOOS=linux go build -o k6-controller .

# Final image
FROM alpine:3.19

# Install k6 for local mode execution
ARG TARGETARCH
RUN apk add --no-cache ca-certificates tzdata curl && \
    K6_ARCH=$([ "$TARGETARCH" = "arm64" ] && echo "arm64" || echo "amd64") && \
    curl -L https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-linux-${K6_ARCH}.tar.gz | tar xz && \
    mv k6-v0.54.0-linux-${K6_ARCH}/k6 /usr/local/bin/ && \
    rm -rf k6-v0.54.0-linux-${K6_ARCH} && \
    apk del curl

WORKDIR /app

COPY --from=builder /app/k6-controller .
COPY --from=builder /app/templates ./templates
COPY --from=builder /app/static ./static
COPY --from=builder /app/scripts ./scripts

ENV PORT=8080
ENV TZ=Asia/Seoul

EXPOSE 8080

CMD ["./k6-controller"]
