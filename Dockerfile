FROM rust:1.100-slim-bookworm AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*
COPY src-tauri/Cargo.toml src-tauri/Cargo.lock ./src-tauri/
COPY src-tauri/src ./src-tauri/src
COPY src-tauri/build.rs ./src-tauri/build.rs
WORKDIR /app/src-tauri
RUN cargo build --release --no-default-features --features server --bin lgo-sidian-server

FROM debian:bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tesseract-ocr tesseract-ocr-fra \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/src-tauri/target/release/lgo-sidian-server /usr/local/bin/lgo-sidian-server
ENV LGO_SIDIAN_VAULT=/app/vault
ENV LGO_SIDIAN_BIND=0.0.0.0:8000
RUN mkdir -p /app/vault
EXPOSE 8000
CMD ["lgo-sidian-server"]
